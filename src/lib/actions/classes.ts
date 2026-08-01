"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { createAdminClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/session";
import { assertIsOwner, assertCanEdit } from "@/lib/tournament/permissions";
import { writeAuditLog } from "@/lib/tournament/audit";
import { generateAllPairMatches } from "@/lib/tournament/scheduling";
import { computeStandings } from "@/lib/tournament/scoring";
import { buildBracket, buildDoubleBracket, nextPowerOf2, selectBracketFillers, standingsToFillers } from "@/lib/tournament/bracket";
import type { BracketEntry, BracketMatchDef, BracketFiller } from "@/lib/tournament/bracket";
import type { Match, ClassFormat } from "@/lib/types";
import { balancedTeamGroupAssignment } from "@/lib/tournament/class-grouping";
import { planCrossTeamClass } from "@/lib/tournament/cross-team-grouping";
import { getTournamentSettings } from "@/lib/tournament/settings.server";

// ============ ASSUMPTIONS ============
// 1. Group membership (which pairs are in which group) is NOT stored in a junction
//    table — it is implicit in `matches.group_id`. generateGroupsForClassAction
//    re-runs the deterministic balancedTeamGroupAssignment and zips by position
//    against the existing group rows (delete old groups first, insert fresh ones).
// 2. `division` is set to null on all class matches — classes replace divisions;
//    applyDivisionPriorityOrdering is NOT called (it is tournament-wide + division-based).
// 3. match_number continues from the tournament-global max (across all classes and
//    round_types) to avoid collisions in the shared matches table.
// 4. revalidateTournamentPaths is private in matches.ts — replicated here (~15 lines).
// 5. replace_tournament_matches / regenerate_tournament_groups RPCs are NOT used
//    because they operate tournament-wide and would delete sibling classes' data.
//    All DML is scoped by class_id.

// ============ TYPES ============

export type ClassInput = {
  code: string;
  name: string;
  pair_capacity?: number | null;
  pairs_per_group: number;
  format: ClassFormat;
  advance_count: number;
  has_lower_bracket: boolean;
  allow_drop_to_lower: boolean;
  match_format: "fixed_2" | "best_of_3" | "best_of_5";
};

// ============ INTERNALS ============

async function loginRedirect(): Promise<never> {
  const h = await headers();
  const referer = h.get("referer");
  let redirectTo = "/tournaments";
  if (referer) {
    try {
      const url = new URL(referer);
      if (url.pathname !== "/") redirectTo = url.pathname + url.search;
    } catch {}
  }
  redirect(`/?auth_error=login_required&redirectTo=${encodeURIComponent(redirectTo)}`);
}

// Replicated from matches.ts (private there) — same logic.
async function revalidateTournamentPaths(
  sb: Awaited<ReturnType<typeof createAdminClient>>,
  tournamentId: string,
): Promise<void> {
  revalidatePath(`/tournaments/${tournamentId}`);
  const { data, error } = await sb
    .from("tournaments")
    .select("share_token")
    .eq("id", tournamentId)
    .maybeSingle();
  if (error) {
    console.error("[classes] revalidateTournamentPaths share_token lookup:", error);
    return;
  }
  if (data?.share_token) {
    revalidatePath(`/t/${data.share_token}`, "layout");
  }
}

/**
 * Atomically reserve a contiguous block of `count` tournament-global match_numbers
 * and return the base (assign match_number = base+1 .. base+count). Two concurrent
 * class generations in the same tournament can no longer collide: the RPC bumps a
 * per-tournament counter (tournaments.match_number_hwm) in a single UPDATE under a
 * row lock, GREATEST-ed with the live max(match_number) so it also stays correct
 * after a sports_day→competition upgrade. Replaces the old read-then-insert
 * getNextGlobalMatchNumber (core-review P2 race).
 */
async function reserveMatchNumbers(
  sb: Awaited<ReturnType<typeof createAdminClient>>,
  tournamentId: string,
  count: number,
): Promise<number> {
  const { data, error } = await sb.rpc("reserve_match_numbers", {
    p_tournament_id: tournamentId,
    p_count: count,
  });
  if (error) throw new Error(`reserve_match_numbers: ${error.message}`);
  return (data as number | null) ?? 0;
}

/** Resolve the tournament_id for a class row (used in permission checks). */
async function getClassTournamentId(
  sb: Awaited<ReturnType<typeof createAdminClient>>,
  classId: string,
): Promise<string | null> {
  const { data } = await sb
    .from("tournament_classes")
    .select("tournament_id")
    .eq("id", classId)
    .maybeSingle();
  return data?.tournament_id ?? null;
}

// BYE walkover score convention — mirrors matches.ts exactly.
function byeWalkoverGames(winnerIs: "a" | "b"): {
  games: { a: number; b: number }[];
  teamAScore: number;
  teamBScore: number;
} {
  return winnerIs === "a"
    ? { games: [{ a: 21, b: 15 }, { a: 21, b: 15 }], teamAScore: 2, teamBScore: 0 }
    : { games: [{ a: 15, b: 21 }, { a: 15, b: 21 }], teamAScore: 0, teamBScore: 2 };
}

// Group formats: every pair in the group meets every other, so each pair is its own
// "team". Cross-team formats: pairs are bucketed by their real team, so
// generateAllPairMatches produces only inter-team matchups and never a teammate.
// Shared by generateGroupsForClassAction and generatePairMatchesForClassAction so
// the two call sites cannot drift.
function teamPairsForGroup(
  groupPairIds: string[],
  pairTeamMap: Map<string, string>,
  isCrossTeam: boolean,
): Array<{ teamId: string; pairIds: string[] }> {
  if (!isCrossTeam) {
    return groupPairIds.map((pairId) => ({
      teamId: pairTeamMap.get(pairId) ?? pairId, // fallback: use pairId itself (should not happen)
      pairIds: [pairId],
    }));
  }
  const buckets = new Map<string, string[]>();
  for (const pairId of groupPairIds) {
    const teamId = pairTeamMap.get(pairId) ?? pairId;
    const bucket = buckets.get(teamId);
    if (bucket) bucket.push(pairId);
    else buckets.set(teamId, [pairId]);
  }
  return [...buckets.entries()].map(([teamId, pairIds]) => ({ teamId, pairIds }));
}

// planCrossTeamClass (Task 2) returns Thai literals so its own tests stay
// independent of the i18n layer. Translate them to the actions catalog here —
// the action layer is where translation belongs — by matching on the exact
// literal the helper returns.
function translateCrossTeamPlanError(
  t: Awaited<ReturnType<typeof getTranslations>>,
  error: string,
): string {
  if (error === "ต้องมีอย่างน้อย 2 คู่ในรุ่นนี้") return t("class.crossTeamMinTwoPairs");
  if (error === "รุ่นนี้มีคู่จากทีมเดียว — รูปแบบเจอทุกคู่ต่างทีมต้องมีอย่างน้อย 2 ทีม") {
    return t("class.crossTeamNeedsTwoTeams");
  }
  // Defensive fallback — unreachable given planCrossTeamClass's two failure
  // branches today; surfaces the raw (Thai) message rather than hiding it.
  return error;
}

// ============ CRUD (owner-only) ============

export async function createClassAction(
  tournamentId: string,
  input: ClassInput,
): Promise<{ ok: true; classId: string } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");
  if (!(await assertIsOwner(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  const sb = await createAdminClient();

  // Compute next position = current max + 1 for this tournament.
  const { data: maxRow } = await sb
    .from("tournament_classes")
    .select("position")
    .eq("tournament_id", tournamentId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  const position = (maxRow?.position ?? -1) + 1;

  const { data, error } = await sb
    .from("tournament_classes")
    .insert({
      tournament_id: tournamentId,
      code: input.code.trim(),
      name: input.name.trim(),
      pair_capacity: input.pair_capacity ?? null,
      pairs_per_group: input.pairs_per_group,
      format: input.format,
      advance_count: input.advance_count,
      has_lower_bracket: input.has_lower_bracket,
      allow_drop_to_lower: input.allow_drop_to_lower,
      match_format: input.match_format,
      position,
    })
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505") return { error: t("class.codeDuplicate", { code: input.code }) };
    console.error("[createClassAction]", error);
    return { error: t("class.createFailed") };
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "class_created",
    entity_type: "class",
    entity_id: data.id,
    description: `สร้าง class "${input.code}" — ${input.name}`,
  });

  revalidatePath(`/tournaments/${tournamentId}`);
  return { ok: true, classId: data.id };
}

export async function updateClassAction(
  classId: string,
  patch: Partial<ClassInput>,
): Promise<{ ok: true } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const sb = await createAdminClient();

  const tournamentId = await getClassTournamentId(sb, classId);
  if (!tournamentId) return { error: t("class.notFound") };

  if (!(await assertIsOwner(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  // Only include fields present in the patch to avoid overwriting with undefined.
  const update: Record<string, unknown> = {};
  if (patch.code !== undefined) update.code = patch.code.trim();
  if (patch.name !== undefined) update.name = patch.name.trim();
  if ("pair_capacity" in patch) update.pair_capacity = patch.pair_capacity ?? null;
  if (patch.pairs_per_group !== undefined) update.pairs_per_group = patch.pairs_per_group;
  if (patch.format !== undefined) update.format = patch.format;
  if (patch.advance_count !== undefined) update.advance_count = patch.advance_count;
  if (patch.has_lower_bracket !== undefined) update.has_lower_bracket = patch.has_lower_bracket;
  if (patch.allow_drop_to_lower !== undefined) update.allow_drop_to_lower = patch.allow_drop_to_lower;
  if (patch.match_format !== undefined) update.match_format = patch.match_format;

  if (Object.keys(update).length === 0) return { ok: true };

  const { error } = await sb
    .from("tournament_classes")
    .update(update)
    .eq("id", classId);

  if (error) {
    if (error.code === "23505") return { error: t("class.codeDuplicateGeneric") };
    console.error("[updateClassAction]", error);
    return { error: t("class.updateFailed") };
  }

  const changedKeys = Object.keys(update).join(", ");
  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "class_updated",
    entity_type: "class",
    entity_id: classId,
    description: `อัปเดต class: ${changedKeys}`,
  });

  revalidatePath(`/tournaments/${tournamentId}`);
  return { ok: true };
}

export async function deleteClassAction(
  classId: string,
): Promise<{ ok: true } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const sb = await createAdminClient();

  const { data: classRow } = await sb
    .from("tournament_classes")
    .select("id, tournament_id, code, name")
    .eq("id", classId)
    .maybeSingle();
  if (!classRow) return { error: t("class.notFound") };

  const { tournament_id: tournamentId } = classRow;
  if (!(await assertIsOwner(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  // Guard: refuse if any completed OR in-progress match exists for this class.
  // matches.class_id is ON DELETE CASCADE, so deleting a class with a live game on
  // a court would silently wipe that match mid-play; in_progress was not counted.
  // (Residual TOCTOU between count and delete is acceptable for this rare admin op.)
  const { count: liveCount, error: countErr } = await sb
    .from("matches")
    .select("id", { count: "exact", head: true })
    .eq("class_id", classId)
    .in("status", ["completed", "in_progress"]);

  if (countErr) {
    console.error("[deleteClassAction] count check:", countErr);
    return { error: t("class.matchCheckFailed") };
  }

  if ((liveCount ?? 0) > 0) {
    return { error: t("class.deleteBlockedLiveMatches") };
  }

  // FK CASCADE on groups + matches; SET NULL on pairs — all handled by DB.
  const { error: deleteErr } = await sb
    .from("tournament_classes")
    .delete()
    .eq("id", classId);

  if (deleteErr) {
    console.error("[deleteClassAction]", deleteErr);
    return { error: t("class.deleteFailed") };
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "class_deleted",
    entity_type: "class",
    entity_id: classId,
    description: `ลบ class "${classRow.code}" — ${classRow.name}`,
  });

  revalidatePath(`/tournaments/${tournamentId}`);
  return { ok: true };
}

export async function reorderClassesAction(
  tournamentId: string,
  orderedIds: string[],
): Promise<{ ok: true } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");
  if (!(await assertIsOwner(tournamentId, session.profileId))) return { error: t("class.noPermission") };
  if (orderedIds.length === 0) return { ok: true };

  const sb = await createAdminClient();

  // Bulk-update position. No unique constraint on (tournament_id, position) so
  // we can write in a single pass without a two-phase offset technique.
  const updates = orderedIds.map((id, idx) =>
    sb
      .from("tournament_classes")
      .update({ position: idx })
      .eq("id", id)
      .eq("tournament_id", tournamentId),
  );

  const results = await Promise.all(updates);
  for (const { error } of results) {
    if (error) {
      console.error("[reorderClassesAction]", error);
      return { error: t("class.reorderFailed") };
    }
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "classes_reordered",
    entity_type: "tournament",
    entity_id: tournamentId,
    description: `จัดลำดับ class ${orderedIds.length} รายการ`,
  });

  revalidatePath(`/tournaments/${tournamentId}`);
  return { ok: true };
}

/**
 * One-way upgrade: convert a sports_day tournament to competition mode.
 * Creates a single default class "MAIN" mirroring the tournament's current
 * format/advance/bracket settings, then assigns every existing pair, group, and
 * match to it. Mode is flipped LAST so a partial-migration failure leaves the
 * tournament in its original (sports_day) state. Owner-only; no downgrade path.
 */
export async function upgradeToCompetitionAction(
  tournamentId: string,
): Promise<{ ok: true; classId: string } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");
  if (!(await assertIsOwner(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  const sb = await createAdminClient();

  const { data: tournament } = await sb
    .from("tournaments")
    .select("mode, match_unit, format, advance_count, has_lower_bracket, allow_drop_to_lower, settings")
    .eq("id", tournamentId)
    .maybeSingle();
  if (!tournament) return { error: t("class.tournamentNotFound") };
  if (tournament.mode === "competition") return { error: t("class.alreadyCompetition") };
  // Competition mode is pair-based — class generation seeds from `pairs`. A
  // team-mode tournament has no pairs, so upgrading would create an empty MAIN
  // class + orphan its team matches with no downgrade path. Block it.
  if (tournament.match_unit !== "pair") {
    return { error: t("class.upgradePairOnly") };
  }

  const VALID_MF = ["fixed_2", "best_of_3", "best_of_5"];
  const dmf = (tournament.settings as { default_match_format?: string } | null)?.default_match_format;
  const matchFormat = dmf && VALID_MF.includes(dmf) ? dmf : "best_of_3";

  // Find-or-create the default class. A prior partial upgrade may have already
  // created "MAIN" (UNIQUE on tournament_id+code), so reuse it — otherwise a retry
  // would hit the unique constraint and could never complete.
  let classId: string;
  const { data: existingMain } = await sb
    .from("tournament_classes").select("id")
    .eq("tournament_id", tournamentId).eq("code", "MAIN").maybeSingle();
  if (existingMain) {
    classId = existingMain.id;
  } else {
    const { data: cls, error: clsErr } = await sb
      .from("tournament_classes")
      .insert({
        tournament_id: tournamentId,
        code: "MAIN",
        name: "ทั่วไป",
        pairs_per_group: 4,
        format: tournament.format,
        advance_count: tournament.advance_count ?? 2,
        has_lower_bracket: tournament.has_lower_bracket ?? false,
        allow_drop_to_lower: tournament.allow_drop_to_lower ?? false,
        match_format: matchFormat,
        position: 0,
      })
      .select("id")
      .single();
    if (clsErr || !cls) {
      console.error("[upgradeToCompetitionAction] class", clsErr);
      return { error: t("class.createDefaultFailed") };
    }
    classId = cls.id;
  }

  // Assign existing groups + matches (tournament-scoped) + pairs (team-scoped) to MAIN.
  // The `.is("class_id", null)` filters make every update idempotent across retries.
  const { error: gErr } = await sb.from("groups").update({ class_id: classId }).eq("tournament_id", tournamentId).is("class_id", null);
  const { error: mErr } = await sb.from("matches").update({ class_id: classId }).eq("tournament_id", tournamentId).is("class_id", null);
  const { data: teamRows } = await sb.from("teams").select("id").eq("tournament_id", tournamentId);
  const teamIds = (teamRows ?? []).map((r) => r.id);
  let pErr = null;
  if (teamIds.length > 0) {
    pErr = (await sb.from("pairs").update({ class_id: classId }).in("team_id", teamIds).is("class_id", null)).error;
  }

  // If ANY child migration failed, DO NOT flip mode — the partial state (some
  // children assigned, MAIN class present) is recoverable: a retry reuses the
  // class and the null-filtered updates finish the rest. Flipping mode here would
  // orphan the unassigned children out of every class with no way back.
  if (gErr || mErr || pErr) {
    console.error("[upgradeToCompetitionAction] migrate", gErr ?? mErr ?? pErr);
    return { error: t("class.migrateFailed") };
  }

  // Flip mode last — only switch the UI once the data migration succeeded.
  const { error: modeErr } = await sb.from("tournaments").update({ mode: "competition" }).eq("id", tournamentId);
  if (modeErr) {
    console.error("[upgradeToCompetitionAction] mode", modeErr);
    return { error: t("class.modeChangeFailed") };
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "tournament_upgraded_to_competition",
    entity_type: "tournament",
    entity_id: tournamentId,
    description: `อัปเกรดเป็น competition mode — สร้าง class "MAIN" + ย้ายข้อมูลเดิมเข้า class`,
  });

  revalidatePath(`/tournaments/${tournamentId}`);
  return { ok: true, classId };
}

// ============ GENERATE — GROUP STAGE (owner OR co-admin) ============

/**
 * Generate groups + round-robin group matches for one class.
 *
 * Flow:
 *  1. Load class config + pairs assigned to this class.
 *  2. Determine grouping:
 *     - group_only / group_knockout: run balancedTeamGroupAssignment (no two
 *       pairs from the same team share a group, group sizes kept even).
 *     - cross_team_only / cross_team_knockout: validate via planCrossTeamClass
 *       (needs ≥2 teams), then collapse to ONE group holding every pair in the
 *       class — see the ASSUMPTIONS block (group membership lives in
 *       matches.group_id, so one group keeps every downstream consumer working).
 *  3. Delete this class's existing groups + matches (scoped — siblings untouched).
 *  4. Insert fresh groups rows with class_id + tournament_id.
 *  5. Build round-robin within each group via generateAllPairMatches, using
 *     teamPairsForGroup to pick the "team" bucketing: singleton-per-pair for
 *     group formats (honours the cross-team rule within the group), real teams
 *     for cross-team formats (produces only inter-team matchups, never a teammate).
 *  6. Insert match rows with class_id + group_id; match_number continues from
 *     tournament-global max to avoid collisions.
 *  7. Audit + revalidate.
 */
export async function generateGroupsForClassAction(
  classId: string,
): Promise<{ ok: true; groupCount: number; matchCount: number } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();

  const sb = await createAdminClient();

  const t = await getTranslations("actions");
  const { data: classRow } = await sb
    .from("tournament_classes")
    .select("id, tournament_id, code, name, pairs_per_group, format")
    .eq("id", classId)
    .maybeSingle();
  if (!classRow) return { error: t("class.notFound") };

  const { tournament_id: tournamentId } = classRow;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  if (classRow.format === "knockout_only") {
    return { error: t("class.knockoutOnlyNoGroup") };
  }

  // Load pairs assigned to this class.
  type RawPair = { id: string; team_id: string };
  const { data: pairsRaw } = await sb
    .from("pairs")
    .select("id, team_id")
    .eq("class_id", classId);

  const pairs = (pairsRaw ?? []) as RawPair[];
  if (pairs.length < 2) return { error: t("class.minTwoPairs") };

  const isCrossTeam =
    classRow.format === "cross_team_only" || classRow.format === "cross_team_knockout";

  let groupPairArrays: string[][];
  let groupNames: string[];

  if (isCrossTeam) {
    const plan = planCrossTeamClass(pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })));
    if (!plan.ok) return { error: translateCrossTeamPlanError(t, plan.error) };
    // One group holds the whole class: every consumer (standings, knockout seeding,
    // the class tab, the queue) reads membership through matches.group_id, so a
    // single group keeps them all working while the pairing inside it changes.
    groupPairArrays = [pairs.map((p) => p.id)];
    groupNames = [classRow.name];
  } else {
    // Run the balanced grouping algorithm.
    const groupingResult = balancedTeamGroupAssignment(
      pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })),
      classRow.pairs_per_group,
    );
    if (!groupingResult.ok) return { error: groupingResult.error };
    groupPairArrays = groupingResult.groups;
    groupNames = groupPairArrays.map((_, idx) => `กลุ่ม ${String.fromCharCode(65 + idx)}`);
  }

  if (groupPairArrays.length === 0) return { error: t("class.groupingFailed") };

  // Scoped delete: remove existing groups + their matches for this class only.
  // matches.class_id CASCADE handles match deletion when the group is deleted,
  // but we also delete class-level matches that may lack a group_id (none expected
  // in this flow, but defensive cleanup).
  const { data: existingGroups } = await sb
    .from("groups")
    .select("id")
    .eq("class_id", classId)
    .eq("tournament_id", tournamentId);

  if (existingGroups && existingGroups.length > 0) {
    // Delete all matches for this class first (covers group + any stray rows).
    await sb.from("matches").delete().eq("class_id", classId).eq("tournament_id", tournamentId);
    // Then delete the group rows themselves.
    await sb.from("groups").delete().eq("class_id", classId).eq("tournament_id", tournamentId);
  }

  // Insert fresh group rows.
  const groupInserts = groupPairArrays.map((_, idx) => ({
    tournament_id: tournamentId,
    class_id: classId,
    name: groupNames[idx],
  }));

  const { data: insertedGroups, error: groupInsertErr } = await sb
    .from("groups")
    .insert(groupInserts)
    .select("id");

  if (groupInsertErr || !insertedGroups) {
    console.error("[generateGroupsForClassAction] group insert:", groupInsertErr);
    return { error: t("class.groupInsertFailed") };
  }

  // insertedGroups order matches groupInserts order (same-batch insert preserves order).
  // Build a lookup: pairId → teamId for round-robin construction.
  const pairTeamMap = new Map(pairs.map((p) => [p.id, p.team_id]));

  const matchInserts: Record<string, unknown>[] = [];

  for (let gi = 0; gi < groupPairArrays.length; gi++) {
    const groupId = insertedGroups[gi].id;
    const groupPairIds = groupPairArrays[gi];

    // Group formats: each pair is its own singleton "team", so
    // generateAllPairMatches produces every i<j pair — exactly round-robin
    // within the group. Cross-team formats: pairs are bucketed by their real
    // team, so it produces only inter-team matchups and never a teammate.
    const rrTeamPairs = teamPairsForGroup(groupPairIds, pairTeamMap, isCrossTeam);
    const rrMatches = generateAllPairMatches(rrTeamPairs);

    for (const m of rrMatches) {
      matchInserts.push({
        tournament_id: tournamentId,
        class_id: classId,
        group_id: groupId,
        round_type: "group",
        round_number: 1,
        pair_a_id: m.pairAId,
        pair_b_id: m.pairBId,
        // team_a_id / team_b_id intentionally omitted — pair mode (null)
        division: null, // classes replace divisions; see ASSUMPTIONS
        status: "pending",
        games: [],
      });
    }
  }

  if (matchInserts.length === 0) {
    // Clean up the groups we just created — no matches to play.
    await sb.from("groups").delete().eq("class_id", classId).eq("tournament_id", tournamentId);
    return { error: t("class.matchGenerateFailed") };
  }

  // Reserve a contiguous match_number block atomically (per-tournament counter).
  const base = await reserveMatchNumbers(sb, tournamentId, matchInserts.length);
  matchInserts.forEach((mi, i) => { mi.match_number = base + i + 1; });

  const { error: matchInsertErr } = await sb.from("matches").insert(matchInserts);
  if (matchInsertErr) {
    console.error("[generateGroupsForClassAction] match insert:", matchInsertErr);
    // Rollback groups
    await sb.from("groups").delete().eq("class_id", classId).eq("tournament_id", tournamentId);
    return { error: t("class.groupMatchInsertFailed") };
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "class_groups_generated",
    entity_type: "class",
    entity_id: classId,
    description: `class "${classRow.code}" — สร้าง ${groupPairArrays.length} กลุ่ม, ${matchInserts.length} แมตช์`,
  });

  await revalidateTournamentPaths(sb, tournamentId);
  return { ok: true, groupCount: groupPairArrays.length, matchCount: matchInserts.length };
}

/**
 * Re-generate round-robin matches for a class's existing groups.
 * Deletes only this class's group-round matches (scoped by class_id + round_type).
 * Groups themselves are preserved so any manual edits to group membership
 * (future feature) are not lost. If no groups exist yet, delegates to
 * generateGroupsForClassAction.
 */
export async function generatePairMatchesForClassAction(
  classId: string,
): Promise<{ ok: true; matchCount: number } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();

  const sb = await createAdminClient();

  const t = await getTranslations("actions");
  const { data: classRow } = await sb
    .from("tournament_classes")
    .select("id, tournament_id, code, pairs_per_group, format")
    .eq("id", classId)
    .maybeSingle();
  if (!classRow) return { error: t("class.notFound") };

  const { tournament_id: tournamentId } = classRow;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  if (classRow.format === "knockout_only") {
    return { error: t("class.knockoutOnlyNoGroup") };
  }

  const isCrossTeam =
    classRow.format === "cross_team_only" || classRow.format === "cross_team_knockout";

  // Check existing groups for this class.
  const { data: existingGroups } = await sb
    .from("groups")
    .select("id")
    .eq("class_id", classId)
    .eq("tournament_id", tournamentId)
    .order("created_at", { ascending: true });

  if (!existingGroups || existingGroups.length === 0) {
    // No groups yet — delegate to full generation.
    return generateGroupsForClassAction(classId);
  }

  // Load pairs for this class.
  type RawPair = { id: string; team_id: string };
  const { data: pairsRaw } = await sb
    .from("pairs")
    .select("id, team_id")
    .eq("class_id", classId);
  const pairs = (pairsRaw ?? []) as RawPair[];
  if (pairs.length < 2) return { error: t("class.minTwoPairs") };

  // Re-derive group assignment deterministically (same input → same groups).
  // Cross-team classes always collapse to exactly one group holding every pair
  // (see generateGroupsForClassAction's isCrossTeam branch) — there is no
  // per-group algorithm to re-run, unlike balancedTeamGroupAssignment below.
  let groupPairArrays: string[][];
  if (isCrossTeam) {
    // Validate BEFORE the destructive match delete below. A cross-team class
    // whose pairs all ended up on one team (e.g. the other team's pairs were
    // deleted) still yields one group here, so without this check we would wipe
    // the played matches and only then discover generateAllPairMatches returns
    // nothing — with no way back. Mirrors generateGroupsForClassAction's guard.
    const plan = planCrossTeamClass(pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })));
    if (!plan.ok) return { error: translateCrossTeamPlanError(t, plan.error) };
    groupPairArrays = [pairs.map((p) => p.id)];
  } else {
    const groupingResult = balancedTeamGroupAssignment(
      pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })),
      classRow.pairs_per_group,
    );
    if (!groupingResult.ok) return { error: groupingResult.error };
    groupPairArrays = groupingResult.groups;
  }

  if (groupPairArrays.length !== existingGroups.length) {
    // Group count changed — full regeneration needed.
    return generateGroupsForClassAction(classId);
  }

  // Delete existing group-round matches for this class only.
  await sb
    .from("matches")
    .delete()
    .eq("class_id", classId)
    .eq("tournament_id", tournamentId)
    .eq("round_type", "group");

  const pairTeamMap = new Map(pairs.map((p) => [p.id, p.team_id]));
  const matchInserts: Record<string, unknown>[] = [];

  for (let gi = 0; gi < groupPairArrays.length; gi++) {
    const groupId = existingGroups[gi].id;
    const groupPairIds = groupPairArrays[gi];

    const rrTeamPairs = teamPairsForGroup(groupPairIds, pairTeamMap, isCrossTeam);
    const rrMatches = generateAllPairMatches(rrTeamPairs);

    for (const m of rrMatches) {
      matchInserts.push({
        tournament_id: tournamentId,
        class_id: classId,
        group_id: groupId,
        round_type: "group",
        round_number: 1,
        pair_a_id: m.pairAId,
        pair_b_id: m.pairBId,
        division: null,
        status: "pending",
        games: [],
      });
    }
  }

  if (matchInserts.length === 0) {
    return { error: t("class.matchGenerateFailed") };
  }

  // Reserve a contiguous match_number block atomically (per-tournament counter).
  const base = await reserveMatchNumbers(sb, tournamentId, matchInserts.length);
  matchInserts.forEach((mi, i) => { mi.match_number = base + i + 1; });

  const { error: matchInsertErr } = await sb.from("matches").insert(matchInserts);
  if (matchInsertErr) {
    console.error("[generatePairMatchesForClassAction] match insert:", matchInsertErr);
    return { error: t("class.pairMatchInsertFailed") };
  }

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "class_groups_generated",
    entity_type: "class",
    entity_id: classId,
    description: `class "${classRow.code}" — สร้างแมตช์กลุ่มใหม่ ${matchInserts.length} นัด`,
  });

  await revalidateTournamentPaths(sb, tournamentId);
  return { ok: true, matchCount: matchInserts.length };
}

// ============ GENERATE — KNOCKOUT (owner OR co-admin) ============

type Seed = { teamId: string; name: string };

function toEntries(seeds: Seed[], bracketSize: number): BracketEntry[] {
  return [
    ...seeds.map((s) => ({ teamId: s.teamId, label: s.name })),
    ...Array(bracketSize - seeds.length).fill({ teamId: null, label: "BYE" }),
  ];
}

/**
 * Generate knockout bracket for one class from its group-stage standings.
 *
 * - Scoped to this class only (delete + insert by class_id).
 * - division: null on all rows (classes replace divisions — see ASSUMPTIONS).
 * - match_number continues from tournament-global max (no collisions).
 * - BYE cascade loop copied verbatim from generateKnockoutAction pair branch.
 * - applyDivisionPriorityOrdering NOT called (division-based, not class-based).
 * - allow_drop_to_lower: this flag controls the independent-lower-bracket path
 *   in TEAM mode (buildIndependentDoubleBracket). That path is team-mode-only
 *   and private to matches.ts. For pair-mode classes, has_lower_bracket=true
 *   always uses buildDoubleBracket regardless of allow_drop_to_lower — same
 *   behavior as the existing pair-mode generateKnockoutAction.
 * - KNOWN LIMITATION: startMatchAction gates KO-R1 on all group matches with
 *   division=null being completed — with class matches all having division=null,
 *   Class B's knockout is blocked until ALL classes' group matches finish.
 *   Fixing this requires class_id-awareness in startMatchAction (out-of-scope here).
 */
export async function generateKnockoutForClassAction(
  classId: string,
): Promise<{ ok: true; count: number } | { error: string }> {
  const session = await getSession();
  if (!session) return await loginRedirect();

  const sb = await createAdminClient();

  const t = await getTranslations("actions");
  const { data: classRow } = await sb
    .from("tournament_classes")
    .select("id, tournament_id, code, name, format, advance_count, has_lower_bracket, allow_drop_to_lower")
    .eq("id", classId)
    .maybeSingle();
  if (!classRow) return { error: t("class.notFound") };

  const { tournament_id: tournamentId } = classRow;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("class.noPermission") };

  const format = classRow.format as ClassFormat;

  // Refuse formats with no knockout stage. group_only was previously guarded only
  // by the UI (class-knockout-stage.tsx filters it out of the tab list) — a direct
  // call to this action bypassed that and fell into the "seed all pairs directly"
  // branch below, which has no team-awareness. cross_team_only has the same gap,
  // except for it the consequence is worse: the format's entire purpose is that
  // teammates never meet, and that branch would seed a bracket with zero team
  // filtering, guaranteeing teammate-vs-teammate matches. Guard both server-side
  // here rather than relying on a UI filter, which is not a guarantee.
  if (format === "group_only" || format === "cross_team_only") {
    return { error: t("class.noKnockoutStage") };
  }

  // Load this class's pairs with display names.
  type RawPair = {
    id: string;
    player1: { display_name: string } | null;
    player2: { display_name: string } | null;
  };
  const { data: pairsRaw } = await sb
    .from("pairs")
    .select("id, player1:team_players!player_id_1(display_name), player2:team_players!player_id_2(display_name)")
    .eq("class_id", classId);
  const pairs = (pairsRaw as unknown as RawPair[]) ?? [];
  if (pairs.length < 2) return { error: t("class.minTwoPairs") };

  function pairSeed(p: RawPair): Seed {
    const label =
      [p.player1?.display_name, p.player2?.display_name].filter(Boolean).join(" / ") ||
      p.id.slice(0, 6);
    return { teamId: p.id, name: label };
  }

  let allMatches: BracketMatchDef[] = [];

  // cross_team_knockout is the cross-team round robin (one group holding the whole
  // class — see generateGroupsForClassAction) followed by a knockout, so it takes
  // the same group-seeded "top N per group" path as group_knockout: with exactly
  // one group, "top N per group" already means "top N of the class". No seeding
  // change needed for the cross-team case beyond accepting the format here.
  if (format === "group_knockout" || format === "cross_team_knockout") {
    // Load all group matches for this class.
    const { data: groupMatchesRaw } = await sb
      .from("matches")
      .select("id, group_id, pair_a_id, pair_b_id, games, winner_id, status, team_a_score, team_b_score, round_type, round_number, match_number, tournament_id, class_id, team_a_id, team_b_id, division, bracket, court, scheduled_at, next_match_id, next_match_slot, loser_next_match_id, loser_next_match_slot, queue_position, started_at, created_at")
      .eq("tournament_id", tournamentId)
      .eq("class_id", classId)
      .eq("round_type", "group");
    const groupMatches = (groupMatchesRaw ?? []) as Match[];

    const advanceCount = classRow.advance_count ?? 2;
    const pairById = new Map(pairs.map((p) => [p.id, p]));

    // CORRECT: advance top-N per group, not top-N overall.
    // Pairs in different groups never played each other, so cross-group ranking
    // is meaningless. Mirror the team-mode generateKnockoutAction approach.

    // Build group_id → pairId[] map by scanning match rows.
    const groupPairMap = new Map<string, Set<string>>();
    for (const m of groupMatches) {
      if (!m.group_id) continue;
      if (!groupPairMap.has(m.group_id)) groupPairMap.set(m.group_id, new Set());
      const grp = groupPairMap.get(m.group_id)!;
      if (m.pair_a_id) grp.add(m.pair_a_id);
      if (m.pair_b_id) grp.add(m.pair_b_id);
    }

    if (groupPairMap.size === 0) {
      return { error: t("class.noGroupMatches") };
    }

    const seeds: Seed[] = [];
    // T2 (class mode): collect non-advancing pairs cross-group for best-Nth-place fill.
    // No independent-lower path exists for class group_knockout — has_lower_bracket
    // always uses buildDoubleBracket (not buildIndependentDoubleBracket, which is
    // team-mode-only and private to matches.ts). So no independentLower guard is needed.
    const restFillers: BracketFiller[] = [];

    function nameOf(id: string): string {
      const p = pairById.get(id);
      return p ? pairSeed(p).name : id.slice(0, 6);
    }

    for (const [groupId, pairIdSet] of groupPairMap) {
      const gMatches = groupMatches.filter((m) => m.group_id === groupId);
      const standings = computeStandings(gMatches, "pair", [...pairIdSet]);
      const topN = standings.slice(0, advanceCount);
      for (const row of topN) {
        const p = pairById.get(row.competitorId);
        if (p) seeds.push(pairSeed(p));
      }
      // Collect rest rows for potential bye-fill.
      const restRows = standings.slice(advanceCount);
      restFillers.push(...standingsToFillers(restRows, advanceCount + 1, nameOf));
    }

    if (seeds.length < 2) return { error: t("class.insufficientAdvancingPairs") };

    // T2 — knockout_fill_byes (class mode): same flag, same helper as team mode.
    // When flag is OFF or need is 0 this block is a no-op → byte-identical to before.
    const classSettings = await getTournamentSettings(tournamentId);
    if (classSettings.knockout_fill_byes) {
      const need = nextPowerOf2(seeds.length) - seeds.length;
      for (const f of selectBracketFillers(restFillers, need)) {
        seeds.push({ teamId: f.teamId, name: f.name });
      }
    }

    const bracketSize = nextPowerOf2(seeds.length);
    allMatches = classRow.has_lower_bracket
      ? buildDoubleBracket(toEntries(seeds, bracketSize))
      : buildBracket(toEntries(seeds, bracketSize));
  } else {
    // knockout_only — the only format that reaches this branch. group_only and
    // cross_team_only are both refused above (no knockout stage for either); the
    // cross_team_only refusal specifically prevents this branch from seeding every
    // pair against every other pair with no team filtering, which would have
    // guaranteed teammate-vs-teammate matches.
    const seeds: Seed[] = pairs.map(pairSeed);
    const bracketSize = nextPowerOf2(seeds.length);
    allMatches = classRow.has_lower_bracket
      ? buildDoubleBracket(toEntries(seeds, bracketSize))
      : buildBracket(toEntries(seeds, bracketSize));
  }

  // Delete this class's existing knockout matches (scoped — siblings untouched).
  await sb
    .from("matches")
    .delete()
    .eq("class_id", classId)
    .eq("tournament_id", tournamentId)
    .eq("round_type", "knockout");

  // Reserve a contiguous match_number block atomically (per-tournament counter).
  const base = await reserveMatchNumbers(sb, tournamentId, allMatches.length);

  const colA = "pair_a_id";
  const colB = "pair_b_id";

  const inserts = allMatches.map((m, i) => ({
    id: m.id,
    tournament_id: tournamentId,
    class_id: classId,
    round_type: "knockout",
    round_number: m.roundNumber,
    match_number: base + i + 1,
    [colA]: m.teamAId,
    [colB]: m.teamBId,
    next_match_id: m.nextMatchId,
    next_match_slot: m.nextMatchSlot,
    loser_next_match_id: m.loserNextMatchId,
    loser_next_match_slot: m.loserNextMatchSlot,
    bracket: m.bracket,
    division: null, // classes replace divisions — see ASSUMPTIONS
    status: "pending",
    games: [],
  }));

  const { error: insertErr } = await sb.from("matches").insert(inserts);
  if (insertErr) {
    console.error("[generateKnockoutForClassAction] insert:", insertErr);
    return { error: t("class.knockoutInsertFailed") };
  }

  // BYE cascade loop — verbatim from generateKnockoutAction (pair branch).
  const byeMatches = allMatches.filter((m) => m.isBye);
  const lowerByeCandidates = allMatches.filter(
    (m) => m.bracket === "lower" || m.bracket === "grand_final",
  );
  const maxIter = Math.max(2, Math.ceil(Math.log2(Math.max(2, allMatches.length))) + 2);
  let iter = 0;
  let resolvedThisIter = 0;

  while (iter < maxIter) {
    resolvedThisIter = 0;

    if (iter === 0) {
      const completePromises = byeMatches.map((m) => {
        const winnerIs: "a" | "b" = m.teamAId ? "a" : "b";
        const winner = m.teamAId ?? m.teamBId;
        const walkover = byeWalkoverGames(winnerIs);
        return sb
          .from("matches")
          .update({
            status: "completed",
            winner_id: winner,
            games: walkover.games,
            team_a_score: walkover.teamAScore,
            team_b_score: walkover.teamBScore,
          })
          .eq("id", m.id);
      });
      if (completePromises.length) await Promise.all(completePromises);

      const slotPromises = byeMatches.flatMap((m) => {
        const winner = m.teamAId ?? m.teamBId;
        const writes = [];
        if (m.nextMatchId && m.nextMatchSlot && winner) {
          const slot = m.nextMatchSlot === "a" ? colA : colB;
          writes.push(sb.from("matches").update({ [slot]: winner }).eq("id", m.nextMatchId));
        }
        if (m.loserNextMatchId && m.loserNextMatchSlot) {
          const loserSlotCol = m.loserNextMatchSlot === "a" ? colA : colB;
          writes.push(
            sb.from("matches").update({ [loserSlotCol]: null }).eq("id", m.loserNextMatchId),
          );
        }
        return writes;
      });
      if (slotPromises.length) await Promise.all(slotPromises);
      resolvedThisIter += byeMatches.length;
    }

    if (lowerByeCandidates.length > 0) {
      const { data: lowerCurrent } = await sb
        .from("matches")
        .select(
          "id, pair_a_id, pair_b_id, next_match_id, next_match_slot, loser_next_match_id, loser_next_match_slot, status",
        )
        .eq("tournament_id", tournamentId)
        .eq("round_type", "knockout")
        .in(
          "id",
          lowerByeCandidates.map((m) => m.id),
        )
        .eq("status", "pending");

      type LowerRow = {
        id: string;
        pair_a_id: string | null;
        pair_b_id: string | null;
        next_match_id: string | null;
        next_match_slot: "a" | "b" | null;
        loser_next_match_id: string | null;
        loser_next_match_slot: "a" | "b" | null;
      };

      const walkoverable = ((lowerCurrent ?? []) as LowerRow[]).filter((m) => {
        const aId = m.pair_a_id;
        const bId = m.pair_b_id;
        return (aId === null) !== (bId === null);
      });

      const completePromises = walkoverable.map((m) => {
        const aId = m.pair_a_id;
        const bId = m.pair_b_id;
        const winnerIs: "a" | "b" = aId ? "a" : "b";
        const winner = (aId ?? bId)!;
        const walkover = byeWalkoverGames(winnerIs);
        return sb
          .from("matches")
          .update({
            status: "completed",
            winner_id: winner,
            games: walkover.games,
            team_a_score: walkover.teamAScore,
            team_b_score: walkover.teamBScore,
          })
          .eq("id", m.id);
      });
      if (completePromises.length) await Promise.all(completePromises);

      const slotPromises = walkoverable.flatMap((m) => {
        const winner = m.pair_a_id ?? m.pair_b_id;
        const writes = [];
        if (m.next_match_id && m.next_match_slot && winner) {
          const slot = m.next_match_slot === "a" ? colA : colB;
          writes.push(sb.from("matches").update({ [slot]: winner }).eq("id", m.next_match_id));
        }
        if (m.loser_next_match_id && m.loser_next_match_slot) {
          const loserSlotCol = m.loser_next_match_slot === "a" ? colA : colB;
          writes.push(
            sb
              .from("matches")
              .update({ [loserSlotCol]: null })
              .eq("id", m.loser_next_match_id),
          );
        }
        return writes;
      });
      if (slotPromises.length) await Promise.all(slotPromises);
      resolvedThisIter += walkoverable.length;
    }

    iter += 1;
    if (resolvedThisIter === 0) break;
  }

  if (iter >= maxIter && resolvedThisIter > 0) {
    console.warn(
      `[generateKnockoutForClassAction] BYE cascade hit max iterations (${maxIter}) — possible bracket anomaly`,
    );
  }

  const realMatchCount = allMatches.filter((m) => !m.isBye && m.bracket !== "grand_final").length;

  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "bracket_generated",
    entity_type: "class",
    entity_id: classId,
    description: `class "${classRow.code}" — สร้างสายน็อกเอาต์ ${realMatchCount} นัด`,
  });

  await revalidateTournamentPaths(sb, tournamentId);
  return { ok: true, count: realMatchCount };
}
