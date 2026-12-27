import { notFound } from "next/navigation";
import Link from "next/link";
import { format } from "date-fns";
import { dateFnsLocaleOf } from "@/i18n/date-fns-locale";
import { Trophy, MapPin, CalendarDays, Users, Swords, GitBranch, Medal } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/session";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { TeamManager } from "@/components/tournament/team-manager";
import { GroupStage } from "@/components/tournament/group-stage";
import { ClassGroupStage } from "@/components/tournament/class-group-stage";
import { PairStage } from "@/components/tournament/pair-stage";
import { KnockoutStage } from "@/components/tournament/knockout-stage";
import { ClassKnockoutStage } from "@/components/tournament/class-knockout-stage";
import { TournamentStatusControl } from "@/components/tournament/tournament-status-control";
import { ExportButtons } from "@/components/tournament/export-buttons";
import { ShareControls } from "@/components/tournament/share-controls";
import { CoAdminControls } from "@/components/tournament/co-admin-controls";
import { AuditLogPanel } from "@/components/tournament/audit-log-panel";
import { TournamentLiveWrapper } from "@/components/tournament/tournament-live-wrapper";
import { TournamentTabs } from "@/components/tournament/tournament-tabs";
import { TournamentDashboardLazy } from "@/components/tournament/tournament-dashboard-lazy";
import { MatchQueue } from "@/components/tournament/match-queue";
import { CourtManager } from "@/components/tournament/court-manager";
import { ClassManager } from "@/components/tournament/class-manager";
import { buildCompetitorMap } from "@/lib/tournament/competitor";
import { EditTournamentForm } from "@/components/tournament/edit-tournament-form";
import { SettingsManager } from "@/components/tournament/settings-manager";
import { DeleteTournamentButton } from "@/components/tournament/delete-tournament-button";
import { getTranslations, getLocale } from "next-intl/server";
import type { Tournament, TeamWithPlayers, GroupWithTeams, Team, PairWithPlayers, Match, TournamentClass, MatchFormat, Level } from "@/lib/types";
import type { TournamentAdmin } from "@/lib/actions/admins";
import { getGlobalLevelsAction } from "@/lib/actions/levels";
import { parseSettings } from "@/lib/tournament/settings";
import { parseTournamentThresholds } from "@/lib/tournament/divisions";
import { countMatchesByPair } from "@/lib/tournament/pair-match-count";
import { TOURNAMENT_STATUS_BADGE } from "@/lib/tournament/status";

export const dynamic = "force-dynamic";

export default async function TournamentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const sb = await createAdminClient();

  // Fetch session + tournament in parallel — neither depends on the other
  const [session, { data: tournament }] = await Promise.all([
    getSession(),
    sb.from("tournaments").select("*").eq("id", id).single(),
  ]);

  if (!tournament) notFound();
  const t = tournament as Tournament;

  // teams, groups, matches, and pairs are all independent — fetch in a single wave.
  // Pairs uses an inner join on teams to scope by tournament_id without first
  // awaiting the teams list (cast required because the join column shape isn't
  // part of the generated PairWithPlayers type).
  const [teamsRes, groupsRes, matchesRes, pairsRes, classesRes, levels] = await Promise.all([
    sb.from("teams").select("*, players:team_players(*, levels:level_id(real))").eq("tournament_id", id).order("created_at"),
    sb.from("groups").select("*, group_teams(*, team:teams(*)), matches(*)").eq("tournament_id", id).order("name"),
    sb.from("matches").select("*").eq("tournament_id", id).order("round_type", { ascending: true }).order("match_number"),
    sb
      .from("pairs")
      .select("*, player1:team_players!player_id_1(*), player2:team_players!player_id_2(*), team:teams!inner(tournament_id)")
      .eq("team.tournament_id", id)
      .order("created_at"),
    sb.from("tournament_classes").select("*").eq("tournament_id", id).order("position"),
    getGlobalLevelsAction(),
  ]);

  const teams: TeamWithPlayers[] = (teamsRes.data ?? []) as TeamWithPlayers[];
  const groups: GroupWithTeams[] = (groupsRes.data ?? []) as GroupWithTeams[];
  const allMatches: Match[] = (matchesRes.data ?? []) as Match[];
  const pairs: PairWithPlayers[] = (pairsRes.data ?? []) as unknown as PairWithPlayers[];
  const classes: TournamentClass[] = (classesRes.data ?? []) as TournamentClass[];
  const levelsList: Level[] = levels;
  const flatTeams: Team[] = teams.map(({ players: _p, ...x }) => x as Team);

  const isOwner = session?.profileId === t.owner_id;

  // co-admin check + coAdmins list: run in parallel when owner (both needed),
  // or run just the check when not owner.
  type CoAdminRow = {
    tournament_id: string;
    user_id: string;
    added_by: string | null;
    added_at: string;
    profile: { line_user_id: string | null; display_name: string | null } | null;
  };

  let isCoAdmin = false;
  let coAdmins: TournamentAdmin[] = [];

  if (isOwner) {
    const { data: rows } = await sb
      .from("tournament_admins")
      .select("tournament_id, user_id, added_by, added_at, profile:profiles!user_id(line_user_id, display_name)")
      .eq("tournament_id", id)
      .order("added_at");
    coAdmins = ((rows ?? []) as unknown as CoAdminRow[]).map((r) => ({
      tournament_id: r.tournament_id,
      user_id: r.user_id,
      line_user_id: r.profile?.line_user_id ?? null,
      display_name: r.profile?.display_name ?? null,
      added_by: r.added_by ?? "",
      added_at: r.added_at,
    }));
  } else if (session?.profileId) {
    const { data: adminRow } = await sb
      .from("tournament_admins")
      .select("user_id")
      .eq("tournament_id", id)
      .eq("user_id", session.profileId)
      .maybeSingle();
    isCoAdmin = !!adminRow;
  }

  const canEdit = isOwner || isCoAdmin;

  const settings = parseSettings(t.settings);
  // Competition mode (match_unit=pair) gates group/knockout tabs on whether ANY
  // class uses that stage — pairs are grouped per-class, not by division. Both
  // lists are positive (formats that qualify), the same way Step 2b's koClasses
  // filter in ClassKnockoutStage reads — a future ClassFormat value defaults to
  // "no tab" instead of silently inheriting one by not being excluded.
  // Cross-team classes collapse to one group holding the whole class (see
  // generateGroupsForClassAction), so cross_team_only/cross_team_knockout both
  // have a group stage; only cross_team_knockout also has a knockout stage.
  const isCompetition = t.mode === "competition";
  const anyClassHasGroup = classes.some(
    (c) =>
      c.format === "group_only" ||
      c.format === "group_knockout" ||
      c.format === "cross_team_only" ||
      c.format === "cross_team_knockout",
  );
  const anyClassHasKnockout = classes.some(
    (c) => c.format === "group_knockout" || c.format === "knockout_only" || c.format === "cross_team_knockout",
  );
  const showGroups = isCompetition
    ? anyClassHasGroup
    : t.match_unit === "team" && (t.format === "group_only" || t.format === "group_knockout");
  const showPairs = t.match_unit === "pair";
  const showKnockout = isCompetition
    ? anyClassHasKnockout
    : t.format === "group_knockout" || t.format === "knockout_only";
  const showQueue = allMatches.length > 0;
  const competitorById = buildCompetitorMap(t.match_unit, flatTeams, pairs);
  const classById = new Map<string, TournamentClass>(classes.map((c) => [c.id, c]));
  const matchFormatById = new Map<string, MatchFormat>(classes.map((c) => [c.id, c.match_format]));
  const knockoutMatches = allMatches.filter((m) => m.round_type === "knockout");
  const groupMatches = allMatches.filter((m) => m.round_type === "group");
  const groupMatchCompleted = groupMatches.filter((m) => m.status === "completed").length;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";

  const tl = await getTranslations("tournament");
  const locale = await getLocale();

  const formatLabel: Record<string, string> = {
    group_only: tl("page.formatGroupOnly"),
    group_knockout: tl("page.formatGroupKnockout"),
    knockout_only: tl("page.formatKnockoutOnly"),
  };

  return (
    <TournamentLiveWrapper tournamentId={t.id} realtimeEnabled={settings.realtime_enabled}>
      <div className="space-y-6 max-w-3xl mx-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <Trophy className="h-6 w-6 shrink-0" />
            <h1 className="text-2xl font-bold">{t.name}</h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <Badge variant={TOURNAMENT_STATUS_BADGE[t.status]}>{tl(`tournamentStatus.${t.status}`)}</Badge>
            <Link
              href={`/tournaments/${t.id}/prizes`}
              className="inline-flex items-center gap-1.5 text-sm px-2.5 py-1 rounded-md border border-border hover:bg-accent transition-colors"
              title={tl("prizes.tooltipLink")}
            >
              <Medal className="h-3.5 w-3.5" />
              {tl("prizes.linkLabel")}
            </Link>
          </div>
        </div>

        {/* Info card */}
        <Card>
          <CardContent className="grid sm:grid-cols-2 gap-3 text-sm">
            {t.venue && (
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-muted-foreground" />
                <span>{t.venue}</span>
              </div>
            )}
            {t.start_date && (
              <div className="flex items-center gap-2">
                <CalendarDays className="h-4 w-4 text-muted-foreground" />
                <span>
                  {format(new Date(t.start_date), "d MMM yyyy", { locale: dateFnsLocaleOf(locale) })}
                  {t.end_date && t.end_date !== t.start_date &&
                    ` – ${format(new Date(t.end_date), "d MMM yyyy", { locale: dateFnsLocaleOf(locale) })}`}
                </span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-muted-foreground" />
              <span>{tl("page.listTeamCount", { count: t.team_count })}</span>
            </div>
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-muted-foreground" />
              <span>{formatLabel[t.format]}</span>
              {t.has_lower_bracket && <Badge variant="outline" className="text-xs">{tl("page.lowerBracketBadge")}</Badge>}
            </div>
            <div className="flex items-center gap-2">
              <Swords className="h-4 w-4 text-muted-foreground" />
              <span>{t.match_unit === "pair" ? tl("page.unitPairVsPair") : tl("page.unitTeamVsTeam")}</span>
            </div>
            {t.format === "group_knockout" && (
              <div className="flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-muted-foreground" />
                <span>{tl("page.advanceCount", { count: t.advance_count ?? 2 })}</span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Tabs */}
        <TournamentTabs
          showGroups={showGroups}
          showPairs={showPairs}
          showKnockout={showKnockout}
          showQueue={showQueue}
          showSettings={canEdit}
          dashboardTab={
            <TournamentDashboardLazy
              tournament={t}
              teams={teams}
              pairs={pairs}
              matches={allMatches}
            />
          }
          teamsTab={
            <TeamManager
              tournamentId={t.id}
              teams={teams}
              isOwner={canEdit}
              teamCount={t.team_count}
              levels={levelsList}
            />
          }
          groupsTab={
            isCompetition ? (
              <ClassGroupStage
                tournamentId={t.id}
                classes={classes}
                groups={groups}
                pairs={pairs}
                teams={flatTeams}
                isOwner={canEdit}
                matchFormatById={matchFormatById}
              />
            ) : (
              <GroupStage tournamentId={t.id} groups={groups} teams={flatTeams} isOwner={canEdit} showColorSummary={settings.color_summary} />
            )
          }
          pairsTab={
            <PairStage
              tournamentId={t.id}
              teams={teams}
              pairs={pairs}
              matches={allMatches.filter((m) => m.pair_a_id)}
              matchCountByPair={countMatchesByPair(allMatches)}
              isOwner={canEdit}
              pairDivisionThresholds={parseTournamentThresholds(t.pair_division_thresholds)}
              classes={isCompetition ? classes : []}
              levels={levelsList}
            />
          }
          knockoutTab={
            isCompetition ? (
              <ClassKnockoutStage
                tournamentId={t.id}
                classes={classes}
                knockoutMatches={knockoutMatches}
                groupMatches={groupMatches}
                pairs={pairs}
                teams={flatTeams}
                isOwner={canEdit}
              />
            ) : (
              <KnockoutStage
                tournamentId={t.id}
                matches={knockoutMatches}
                teams={flatTeams}
                pairs={t.match_unit === "pair" ? pairs : undefined}
                matchUnit={t.match_unit}
                advanceCount={t.advance_count ?? 2}
                isOwner={canEdit}
                format={t.format}
                groupCount={groups.length}
                groupMatchTotal={groupMatches.length}
                groupMatchCompleted={groupMatchCompleted}
              />
            )
          }
          queueTab={
            <MatchQueue
              matches={allMatches}
              competitorById={competitorById}
              tournamentId={t.id}
              unit={t.match_unit}
              canEdit={canEdit}
              courts={t.courts ?? []}
              requireCourtToStart={settings.require_court_to_start}
              courtStrict={settings.court_strict}
              classById={classById}
              realtimeSync={settings.realtime_enabled && settings.queue_payload_sync}
            />
          }
          settingsTab={
            <div className="space-y-6">
              {canEdit && <TournamentStatusControl tournamentId={t.id} currentStatus={t.status} />}
              {t.notes && (
                <Card>
                  <CardContent className="pt-4 text-sm whitespace-pre-wrap">{t.notes}</CardContent>
                </Card>
              )}
              {settings.export_visible && (
                <ExportButtons
                  tournamentName={t.name}
                  tournamentId={t.id}
                  matches={allMatches}
                  teams={teams}
                  pairs={pairs}
                  matchUnit={t.match_unit}
                  isOwner={canEdit}
                  classCodes={isCompetition ? classes.map((c) => c.code) : []}
                />
              )}
              {canEdit && (
                <>
                  <CourtManager tournamentId={t.id} initialCourts={t.courts ?? []} />
                  <SettingsManager tournamentId={t.id} initialSettings={t.settings} pairDivisionThresholds={parseTournamentThresholds(t.pair_division_thresholds)} />
                  <EditTournamentForm tournament={t} existingTeamCount={teams.length} isOwner={isOwner} />
                </>
              )}
              {t.mode === "competition" && (
                <ClassManager
                  tournamentId={t.id}
                  classes={classes}
                  isOwner={isOwner}
                />
              )}
              {canEdit && (
                <ShareControls tournamentId={t.id} shareToken={t.share_token} appUrl={appUrl} isOwner={isOwner} />
              )}
              {isOwner && (
                <CoAdminControls tournamentId={t.id} initialAdmins={coAdmins} />
              )}
              {canEdit && <AuditLogPanel tournamentId={t.id} />}
              {isOwner && (
                <div className="border-t border-destructive/30 pt-4 mt-2 space-y-3">
                  <h2 className="font-semibold text-destructive">{tl("page.dangerZoneHeading")}</h2>
                  <p className="text-sm text-muted-foreground">{tl("page.dangerZoneDesc")}</p>
                  <DeleteTournamentButton tournamentId={t.id} tournamentName={t.name} />
                </div>
              )}
            </div>
          }
        />
      </div>
    </TournamentLiveWrapper>
  );
}
