"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { createAdminClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/session";
import { assertCanEdit } from "@/lib/tournament/permissions";
import { writeAuditLog } from "@/lib/tournament/audit";
import { pairLevelString, embeddedReal } from "@/lib/tournament/levels";
import { isPairRestructurable } from "@/lib/tournament/pair-edit-guards";

async function loginRedirect(): Promise<never> {
  const h = await headers();
  const referer = h.get("referer");
  const redirectTo = referer ? new URL(referer).pathname : "/tournaments";
  redirect(`/?auth_error=login_required&redirectTo=${encodeURIComponent(redirectTo)}`);
}

async function tournamentIdOfTeam(teamId: string): Promise<string | null> {
  const sb = await createAdminClient();
  const { data } = await sb.from("teams").select("tournament_id").eq("id", teamId).single();
  return data?.tournament_id ?? null;
}

export async function createPairAction(input: {
  teamId: string;
  playerIds: [string, string];
  name?: string;
  classId?: string;
}) {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const tournamentId = await tournamentIdOfTeam(input.teamId);
  if (!tournamentId) return { error: t("tournament.teamNotFound") };
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("tournament.noPermission") };

  const sb = await createAdminClient();

  // Validate class belongs to this tournament (if provided)
  if (input.classId) {
    const { data: cls } = await sb
      .from("tournament_classes")
      .select("id")
      .eq("id", input.classId)
      .eq("tournament_id", tournamentId)
      .maybeSingle();
    if (!cls) return { error: t("tournament.classNotFound") };
  }

  // Verify both players belong to this team + get level embeds for auto-compute
  const { data: players } = await sb
    .from("team_players").select("id, team_id, level_id, levels:level_id(real)").in("id", input.playerIds);
  if (!players || players.length !== 2 || players.some((p) => p.team_id !== input.teamId)) {
    return { error: t("tournament.playersNotInTeam") };
  }

  // Check neither player is already in a pair in this team
  const { data: existing } = await sb
    .from("pairs")
    .select("id")
    .eq("team_id", input.teamId)
    .or(`player_id_1.eq.${input.playerIds[0]},player_id_2.eq.${input.playerIds[0]},player_id_1.eq.${input.playerIds[1]},player_id_2.eq.${input.playerIds[1]}`);
  if (existing?.length) return { error: t("tournament.playerAlreadyPaired") };

  const p1data = players.find((p) => p.id === input.playerIds[0]);
  const p2data = players.find((p) => p.id === input.playerIds[1]);

  const { error } = await sb.from("pairs").insert({
    team_id: input.teamId,
    player_id_1: input.playerIds[0],
    player_id_2: input.playerIds[1],
    display_pair_name: input.name || null,
    pair_level: pairLevelString(
      embeddedReal((p1data as unknown as { levels: unknown })?.levels),
      embeddedReal((p2data as unknown as { levels: unknown })?.levels),
    ),
    class_id: input.classId || null,
  });
  if (error) return { error: t("tournament.createPairFailed") };

  revalidatePath(`/tournaments/${tournamentId}`);
  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "pair_created",
    entity_type: "pair",
    description: `สร้างคู่ใหม่`,
  });
  return { ok: true };
}

export async function updatePairAction(input: {
  pairId: string;
  name?: string | null;
  classId?: string | null;
  playerIds?: [string, string];
}) {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const sb = await createAdminClient();
  const { data: pair } = await sb
    .from("pairs")
    .select("id, team_id, class_id, player_id_1, player_id_2, display_pair_name, teams!inner(tournament_id)")
    .eq("id", input.pairId)
    .single();
  if (!pair) return { error: t("tournament.pairNotFound") };

  const tournamentId = (pair.teams as unknown as { tournament_id: string }).tournament_id;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("tournament.noPermission") };

  const wantsRestructure =
    (input.classId !== undefined && (input.classId || null) !== pair.class_id) ||
    input.playerIds !== undefined;

  if (wantsRestructure) {
    const { count, error: countErr } = await sb
      .from("matches")
      .select("id", { count: "exact", head: true })
      .eq("tournament_id", tournamentId)
      .or(`pair_a_id.eq.${input.pairId},pair_b_id.eq.${input.pairId}`);
    if (countErr) {
      console.error("[updatePairAction]", countErr);
      return { error: t("tournament.savePairFailed") };
    }
    if (!isPairRestructurable(count ?? 0)) return { error: t("tournament.pairAlreadyPlayed") };
  }

  // Only fields whose value actually differs from the already-fetched `pair`
  // row get staged into `update`. `audit_logs` is append-only, and its
  // description is built from `Object.keys(update)` below — staging a
  // submitted-but-unchanged field would permanently record a false "changed
  // X" entry (e.g. a pure rename resubmits the same classId/playerIds and
  // must not look like a member change in history).
  const update: Record<string, string | null> = {};
  if (input.name !== undefined) {
    const nextName = input.name?.trim() || null;
    if (nextName !== pair.display_pair_name) update.display_pair_name = nextName;
  }

  if (input.classId !== undefined) {
    if (input.classId) {
      const { data: cls } = await sb
        .from("tournament_classes")
        .select("id")
        .eq("id", input.classId)
        .eq("tournament_id", tournamentId)
        .maybeSingle();
      if (!cls) return { error: t("tournament.classNotFound") };
    }
    const nextClassId = input.classId || null;
    if (nextClassId !== pair.class_id) update.class_id = nextClassId;
  }

  if (input.playerIds) {
    if (input.playerIds[0] === input.playerIds[1]) return { error: t("tournament.playersNotInTeam") };

    const { data: players } = await sb
      .from("team_players")
      .select("id, team_id, level_id, levels:level_id(real)")
      .in("id", input.playerIds);
    if (!players || players.length !== 2 || players.some((p) => p.team_id !== pair.team_id)) {
      return { error: t("tournament.playersNotInTeam") };
    }

    // 1-person-1-pair still holds: reject a player already paired elsewhere in this team.
    const { data: clash } = await sb
      .from("pairs")
      .select("id")
      .eq("team_id", pair.team_id)
      .neq("id", input.pairId)
      .or(
        `player_id_1.eq.${input.playerIds[0]},player_id_2.eq.${input.playerIds[0]},` +
        `player_id_1.eq.${input.playerIds[1]},player_id_2.eq.${input.playerIds[1]}`,
      );
    if (clash?.length) return { error: t("tournament.playerAlreadyPaired") };

    const membersChanged =
      input.playerIds[0] !== pair.player_id_1 || input.playerIds[1] !== pair.player_id_2;
    if (membersChanged) {
      const p1 = players.find((p) => p.id === input.playerIds![0]);
      const p2 = players.find((p) => p.id === input.playerIds![1]);
      update.player_id_1 = input.playerIds[0];
      update.player_id_2 = input.playerIds[1];
      update.pair_level = pairLevelString(
        embeddedReal((p1 as unknown as { levels: unknown })?.levels),
        embeddedReal((p2 as unknown as { levels: unknown })?.levels),
      );
    }
  }

  if (Object.keys(update).length === 0) return { ok: true };

  const { error } = await sb.from("pairs").update(update).eq("id", input.pairId);
  if (error) {
    console.error("[updatePairAction]", error);
    return { error: t("tournament.savePairFailed") };
  }

  revalidatePath(`/tournaments/${tournamentId}`);
  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "pair_updated",
    entity_type: "pair",
    entity_id: input.pairId,
    description: `แก้ไขคู่ (${Object.keys(update).join(", ")})`,
  });
  return { ok: true };
}

export async function deletePairAction(pairId: string) {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const sb = await createAdminClient();
  const { data: pair } = await sb
    .from("pairs")
    .select("id, teams!inner(tournament_id)")
    .eq("id", pairId)
    .single();

  if (!pair) return { error: t("tournament.pairNotFound") };
  const tournamentId = (pair.teams as unknown as { tournament_id: string }).tournament_id;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("tournament.noPermission") };

  // Deleting a pair nulls it out of its matches (FK SET NULL), which leaves
  // recorded results without an owner — so any match, in any status, blocks it.
  // An unknown count blocks too: never `count ?? 0` here.
  const { count, error: countErr } = await sb
    .from("matches")
    .select("id", { count: "exact", head: true })
    .or(`pair_a_id.eq.${pair.id},pair_b_id.eq.${pair.id}`);
  if (countErr || count === null) {
    console.error("[deletePairAction] match count:", countErr);
    return { error: t("tournament.pairDeleteCheckFailed") };
  }
  if (count > 0) return { error: t("tournament.pairDeleteHasMatches", { count }) };

  // .select() returns the rows actually removed: zero means another tab got here
  // first, and the audit log must not claim this call did it.
  const { data: deleted, error: deleteError } = await sb
    .from("pairs")
    .delete()
    .eq("id", pair.id)
    .select("id");
  if (deleteError) {
    console.error("[deletePairAction]", deleteError);
    return { error: t("tournament.deletePairFailed") };
  }
  if (deleted.length === 0) return { error: t("tournament.pairNotFound") };
  revalidatePath(`/tournaments/${tournamentId}`);
  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "pair_deleted",
    entity_type: "pair",
    entity_id: pairId,
    description: `ลบคู่`,
  });
  return { ok: true };
}
