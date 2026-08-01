"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Plus, X, Pencil, Loader2, ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { createPairAction, deletePairAction } from "@/lib/actions/pairs";
import { EntityLink } from "@/components/tournament/stats/entity-link";
import { PairScheduleLink } from "@/components/tournament/pair-schedule-link";
import { PairEditDialog } from "@/components/tournament/pair-edit-dialog";
import { classToneById, type ClassTone } from "@/lib/tournament/class-color";
import { sortPlayersByLevel } from "@/lib/tournament/player-sort";
import type { Level, Match, TeamWithPlayers, PairWithPlayers, TournamentClass } from "@/lib/types";

function CreatePairForm({ teamId, availablePlayers, classes = [], levelById, defaultClassId, onDone }: {
  teamId: string;
  availablePlayers: TeamWithPlayers["players"];
  classes?: TournamentClass[];
  levelById: Map<string, string>;
  /** Pre-selects the class Select (e.g. the active class filter). */
  defaultClassId?: string | null;
  onDone: () => void;
}) {
  const t = useTranslations("tournament");
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  // When the tournament has classes, a class is required for the new pair.
  // Pre-select the active class filter, or the only class, for convenience.
  const [classId, setClassId] = useState<string>(
    defaultClassId ?? (classes.length === 1 ? classes[0].id : ""),
  );
  const [pending, setPending] = useState(false);

  const classRequired = classes.length > 0;

  const toggle = (pid: string) => {
    setSelected((s) => {
      if (s.includes(pid)) return s.filter((id) => id !== pid);
      if (s.length >= 2) return [s[1], pid];
      return [...s, pid];
    });
  };

  const submit = async () => {
    if (selected.length !== 2) { toast.error(t("pairManager.errorSelectTwo")); return; }
    if (classRequired && !classId) { toast.error(t("pairManager.errorSelectClass")); return; }
    setPending(true);
    const res = await createPairAction({
      teamId,
      playerIds: [selected[0], selected[1]],
      name: name || undefined,
      classId: classId || undefined,
    });
    setPending(false);
    if (res?.error) toast.error(res.error);
    else { toast.success(t("pairManager.toastPairCreated")); setSelected([]); setName(""); onDone(); }
  };

  return (
    <div className="space-y-3 pt-3 border-t">
      <div className="flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)}
          placeholder={t("pairManager.placeholderPairName")} className="text-sm flex-1" />
      </div>
      {classRequired && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Class:</p>
          <Select value={classId} onValueChange={(v) => setClassId(v ?? "")}>
            <SelectTrigger className="w-full h-8 text-xs">
              <SelectValue placeholder={t("pairManager.placeholderSelectClass")}>
                {(value) => {
                  const c = classes.find((x) => x.id === value);
                  return c ? `${c.code} — ${c.name}` : t("pairManager.placeholderSelectClass");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {classes.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.code} — {c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t("pairManager.selectTwo")}</p>
        {availablePlayers.length === 0 ? (
          <p className="text-xs text-muted-foreground italic">{t("pairManager.allPaired")}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {availablePlayers.map((p) => (
              <Button key={p.id} type="button" size="sm"
                variant={selected.includes(p.id) ? "default" : "outline"}
                className="h-7 text-xs px-2"
                onClick={() => toggle(p.id)}>
                {p.role === "captain" && "★ "}{p.display_name}
                {p.level_id && levelById.get(p.level_id) && (
                  <Badge variant="secondary" className="ml-1 text-[10px] px-1 py-0">{levelById.get(p.level_id)}</Badge>
                )}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-2 justify-end">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>{t("pairManager.btnCancel")}</Button>
        <Button type="button" size="sm" onClick={submit} disabled={selected.length !== 2 || pending}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" />}
          {pending ? t("pairManager.btnCreating") : t("pairManager.btnCreatePair")}
        </Button>
      </div>
    </div>
  );
}

function PairItem({ pair, isOwner, color, classCode, classTone, levelById, onEdit }: {
  pair: PairWithPlayers;
  isOwner: boolean;
  color?: string | null;
  classCode?: string;
  classTone?: ClassTone;
  levelById: Map<string, string>;
  onEdit: () => void;
}) {
  const t = useTranslations("tournament");
  const [delPending, startDel] = useTransition();
  const p1 = pair.player1;
  const p2 = pair.player2;
  const playerLevelLabels = [
    p1?.level_id ? levelById.get(p1.level_id) : undefined,
    p2?.level_id ? levelById.get(p2.level_id) : undefined,
  ].filter((v): v is string => !!v);
  // Gives the edit button a distinct accessible name per pair instead of the
  // same generic "Edit pair" on every row: pair name → member names → short id.
  const pairDisplayName =
    pair.display_pair_name
    || [p1?.display_name, p2?.display_name].filter(Boolean).join(" / ")
    || pair.id.slice(0, 6);

  return (
    <div className="flex items-center gap-2 text-sm py-1 px-2 border rounded">
      {color && <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          {classCode && (
            <Badge variant="outline" className={`text-[10px] px-1.5 py-0 shrink-0 ${classTone ? `${classTone.border} ${classTone.bg} ${classTone.text}` : "border-primary/40 bg-primary/10 text-primary"}`}>{classCode}</Badge>
          )}
          <span className="text-xs text-muted-foreground font-mono shrink-0">{pair.id.slice(0, 6)}</span>
          {pair.display_pair_name && <span className="font-medium truncate">{pair.display_pair_name}</span>}
          {pair.pair_level && <Badge className="text-[10px] px-1.5 py-0 shrink-0">{pair.pair_level}</Badge>}
        </div>
        <div className="text-xs text-muted-foreground truncate">
          {p1?.display_name || p2?.display_name ? (
            <>
              {p1?.display_name && (
                <EntityLink entityType="player" entityId={p1.id}>{p1.display_name}</EntityLink>
              )}
              {p1?.display_name && p2?.display_name && " / "}
              {p2?.display_name && (
                <EntityLink entityType="player" entityId={p2.id}>{p2.display_name}</EntityLink>
              )}
            </>
          ) : (
            "—"
          )}
        </div>
        {playerLevelLabels.length > 0 && (
          <div className="flex gap-1 mt-0.5">
            {playerLevelLabels.map((lv, i) => (
              <Badge key={i} variant="outline" className="text-[10px] px-1 py-0">{lv}</Badge>
            ))}
          </div>
        )}
      </div>
      {/* my-matches-link: ดูแมตช์ entry point — ลบ block นี้เพื่อถอด entry point */}
      <PairScheduleLink pairId={pair.id} label={t("pairManager.labelViewMatches")} className="inline-flex items-center justify-center h-6 w-6 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors">
        <ListChecks className="h-3 w-3" />
      </PairScheduleLink>
      {/* end my-matches-link */}
      {isOwner && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="ghost" size="icon" className="h-6 w-6"
                aria-label={t("pairEditDialog.ariaEdit", { name: pairDisplayName })}
                onClick={onEdit}>
                <Pencil className="h-3 w-3" />
              </Button>
            }
          />
          <TooltipContent>{t("pairEditDialog.tooltipEdit", { name: pairDisplayName })}</TooltipContent>
        </Tooltip>
      )}
      {isOwner && (
        <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive hover:text-destructive"
          aria-label={t("pairManager.ariaDeletePair")}
          disabled={delPending}
          onClick={() => startDel(async () => {
            const res = await deletePairAction(pair.id);
            if (res?.error) toast.error(res.error);
            else toast.success(t("pairManager.toastPairDeleted"));
          })}>
          {delPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
        </Button>
      )}
    </div>
  );
}

export function PairManager({ team, pairs, matches, isOwner, classes = [], levels = [], filterClassId = null }: {
  team: TeamWithPlayers;
  pairs: PairWithPlayers[];
  matches: Match[];
  isOwner: boolean;
  classes?: TournamentClass[];
  levels?: Level[];
  /** When set, only pairs of this class render in the list. `pairs` must stay
   *  the team's FULL pair set — pairedIds/available derive from it, and
   *  filtering those would re-offer players already paired in other classes. */
  filterClassId?: string | null;
}) {
  const t = useTranslations("tournament");
  const [adding, setAdding] = useState(false);
  const [editingPairId, setEditingPairId] = useState<string | null>(null);
  const visiblePairs = filterClassId ? pairs.filter((p) => p.class_id === filterClassId) : pairs;
  const pairedIds = new Set(pairs.flatMap((p) => [p.player_id_1, p.player_id_2].filter(Boolean) as string[]));
  // Both pickers list the roster weakest-band-first so an owner can scan by skill
  // instead of by the order players happened to be added.
  const rosterByLevel = sortPlayersByLevel(team.players, levels);
  const available = rosterByLevel.filter((p) => !pairedIds.has(p.id));
  const classCodeById = new Map(classes.map((c) => [c.id, c.code]));
  const levelById = new Map(levels.map((l) => [l.id, l.label]));
  // Derive tone per pair so the badge colour matches the class position in the palette.
  const toneForPair = (classId: string | null | undefined) => classToneById(classes, classId);

  // Same reference as the objects rendered in pairs.map(...) below — .find()
  // returns the actual array element, not a copy, so PairEditDialog's re-seed
  // effect (keyed on `pair` reference + `open`) doesn't fire on unrelated
  // local re-renders (e.g. toggling `adding`).
  const editingPair = pairs.find((p) => p.id === editingPairId) ?? null;

  const matchCountByPair = useMemo(() => {
    const m = new Map<string, number>();
    for (const match of matches) {
      for (const id of [match.pair_a_id, match.pair_b_id]) {
        if (id) m.set(id, (m.get(id) ?? 0) + 1);
      }
    }
    return m;
  }, [matches]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {team.color && <span className="w-3 h-3 rounded-full" style={{ backgroundColor: team.color }} />}
            <CardTitle className="text-sm">{team.name}</CardTitle>
            <Badge variant="outline" className="text-xs">{t("pairManager.pairsCount", { pairs: visiblePairs.length, available: available.length })}</Badge>
          </div>
          {isOwner && !adding && available.length >= 2 && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setAdding(true)}>
              <Plus className="h-3 w-3 mr-1" />{t("pairManager.btnAddPair")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {visiblePairs.length === 0 ? (
          <p className="text-xs text-muted-foreground italic">{t("pairManager.noPairs")}</p>
        ) : (
          <div className="space-y-1">
            {visiblePairs.map((p) => (
              <PairItem key={p.id} pair={p} isOwner={isOwner} color={team.color} classCode={p.class_id ? classCodeById.get(p.class_id) : undefined} classTone={classes.length > 0 ? toneForPair(p.class_id) : undefined} levelById={levelById} onEdit={() => setEditingPairId(p.id)} />
            ))}
          </div>
        )}
        {adding && (
          <CreatePairForm teamId={team.id} availablePlayers={available} classes={classes} levelById={levelById} defaultClassId={filterClassId} onDone={() => setAdding(false)} />
        )}
        {editingPair && (
          <PairEditDialog
            pair={editingPair}
            teamPlayers={rosterByLevel}
            classes={classes}
            matchCount={matchCountByPair.get(editingPair.id) ?? 0}
            pairedPlayerIds={pairedIds}
            open={!!editingPairId}
            onOpenChange={(o) => setEditingPairId(o ? editingPairId : null)}
          />
        )}
      </CardContent>
    </Card>
  );
}
