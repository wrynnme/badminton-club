"use client";

import { CalendarClock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScheduleMatchCard } from "@/components/tournament/schedule-match-card";
import { MatchHistoryList } from "@/components/tournament/stats/shared/match-history-list";
import { partitionPairMatches } from "@/lib/tournament/pair-schedule";
import { parseDivision, divisionTone } from "@/lib/tournament/divisions";
import type { Match, PairWithPlayers } from "@/lib/types";
import type { Competitor } from "@/lib/tournament/competitor";

/**
 * Per-pair schedule ("my matches") view — full lifecycle timeline for one pair:
 * กำลังแข่ง (in-progress, court + elapsed) · ถัดไป (pending, court + queue + opponent) ·
 * จบแล้ว (completed score, via the shared MatchHistoryList).
 *
 * Client component; ScheduleMatchCard is a client component too — an async
 * server component imported from a client module compiles as an (illegal)
 * async client component, which is why both it and StandingsTable are sync
 * client components using useTranslations.
 */
export function PairScheduleView({
  pair,
  matches,
  competitorById,
  unit,
}: {
  pair: PairWithPlayers;
  matches: Match[];
  competitorById: Map<string, Competitor>;
  unit: "team" | "pair";
}) {
  const t = useTranslations("tournament");
  const { inProgress, pending, completed } = partitionPairMatches(matches, pair.id);

  const pairName =
    pair.display_pair_name ||
    [pair.player1?.display_name, pair.player2?.display_name].filter(Boolean).join(" / ") ||
    t("pairScheduleView.unnamedPair");

  const playerNames = [pair.player1?.display_name, pair.player2?.display_name]
    .filter(Boolean)
    .join(" & ");

  const color = competitorById.get(pair.id)?.color;

  // Infer division from the first of this pair's matches that carries one.
  const firstDivMatch = [...inProgress, ...pending, ...completed].find((m) => m.division != null);
  const divNum = parseDivision(firstDivMatch?.division ?? null);
  const tone = divNum ? divisionTone(divNum) : null;

  const hasAny = inProgress.length > 0 || pending.length > 0 || completed.length > 0;

  return (
    <div className="space-y-5">
      {/* Header card */}
      <Card>
        <CardContent className="space-y-1.5">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {color && (
                  <span
                    className="inline-block w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                )}
                <h1 className="text-xl font-bold truncate">{pairName}</h1>
              </div>
              {pair.display_pair_name && playerNames && (
                <p className="text-sm text-muted-foreground mt-0.5">{playerNames}</p>
              )}
            </div>
            {divNum && tone && (
              <Badge variant="outline" className={`${tone.border} ${tone.bg} ${tone.text} shrink-0`}>
                {t("division", { n: divNum })}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground inline-flex items-center gap-1.5">
            <CalendarClock className="size-3.5" />
            {t("pairScheduleView.scheduleTitle")}
          </p>
        </CardContent>
      </Card>

      {/* Empty state */}
      {!hasAny && (
        <div className="rounded-xl border bg-muted/30 py-16 flex flex-col items-center justify-center gap-2 text-center">
          <p className="text-lg font-semibold text-muted-foreground">{t("pairScheduleView.emptyPair")}</p>
          <p className="text-sm text-muted-foreground">{t("pairScheduleView.waitingDraw")}</p>
        </div>
      )}

      {/* กำลังแข่ง */}
      {inProgress.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pairScheduleView.sectionInProgress")}
          </h2>
          {inProgress.map((m) => (
            <ScheduleMatchCard
              key={m.id}
              match={m}
              competitorById={competitorById}
              unit={unit}
              size="large"
              coloredDivision
              court={m.court}
            />
          ))}
        </section>
      )}

      {/* ถัดไป */}
      {pending.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pairScheduleView.sectionNext")}
          </h2>
          {pending.map((m) => (
            <ScheduleMatchCard
              key={m.id}
              match={m}
              competitorById={competitorById}
              unit={unit}
              coloredDivision
              court={m.court}
              queuePosition={m.queue_position}
              scheduledAt={m.scheduled_at}
            />
          ))}
        </section>
      )}

      {/* จบแล้ว — reuse the shared completed-match table (BYE already excluded by partitionPairMatches) */}
      <MatchHistoryList
        matches={completed}
        isSideA={(m) => m.pair_a_id === pair.id}
        competitorById={competitorById}
        title={t("pairScheduleView.sectionCompleted")}
        emptyText={t("pairScheduleView.emptyCompleted")}
      />
    </div>
  );
}
