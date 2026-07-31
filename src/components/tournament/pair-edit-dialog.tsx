"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { updatePairAction, deletePairAction } from "@/lib/actions/pairs";
import { blockedPairEditFields } from "@/lib/tournament/pair-edit-guards";
import type { PairWithPlayers, TeamWithPlayers, TournamentClass } from "@/lib/types";

export function PairEditDialog({
  pair,
  teamPlayers,
  classes,
  matchCount,
  pairedPlayerIds,
  open,
  onOpenChange,
}: {
  pair: PairWithPlayers;
  teamPlayers: TeamWithPlayers["players"];
  classes: TournamentClass[];
  matchCount: number;
  /** Ids of players already in some pair on this team (including this pair's own two). */
  pairedPlayerIds: Set<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("tournament");
  const [name, setName] = useState(pair.display_pair_name ?? "");
  const [classId, setClassId] = useState(pair.class_id ?? "");
  const [members, setMembers] = useState<string[]>(
    [pair.player_id_1, pair.player_id_2].filter((id): id is string => !!id),
  );
  const [isPending, startTransition] = useTransition();

  // Tracks the pair id we last seeded fields from during the current "open"
  // session (null once the dialog is closed).
  const seededPairIdRef = useRef<string | null>(null);

  // Re-seed whenever the dialog opens (discards any stale unsaved edits left
  // over from a previous open/cancel of the same pair), and also whenever a
  // different pair is swapped in while the dialog stays mounted+open.
  //
  // Keyed on `pair.id`, not the `pair` object reference: the tournament page
  // sits inside TournamentLiveWrapper, which fires a debounced
  // router.refresh() on ANY match/tournament change in the whole tournament —
  // not just the pair being edited. That refresh re-runs the page's Supabase
  // queries and hands every pair a brand-new (but same-id) object. If this
  // effect fired on object identity alone, that unrelated refresh would
  // reseed mid-edit and silently wipe whatever the owner is typing/selecting.
  // The ref is cleared on close so reopening — even on the same pair — still
  // always reseeds from the latest saved values (the Task 3 behaviour).
  useEffect(() => {
    if (!open) {
      seededPairIdRef.current = null;
      return;
    }
    if (seededPairIdRef.current === pair.id) return;
    setName(pair.display_pair_name ?? "");
    setClassId(pair.class_id ?? "");
    setMembers([pair.player_id_1, pair.player_id_2].filter((id): id is string => !!id));
    seededPairIdRef.current = pair.id;
  }, [pair, open]);

  const blocked = blockedPairEditFields(matchCount);
  const locked = blocked.length > 0;

  // Deleting stays enabled even when the pair is locked (deliberate — see
  // pair-edit-guards.ts), but the confirmation copy must say what actually
  // happens: a locked pair has scheduled matches that will lose their players.
  const deleteConfirmMsg = matchCount > 0
    ? t("pairEditDialog.confirmDeleteLocked", { count: matchCount })
    : t("pairEditDialog.confirmDelete");

  const toggleMember = (pid: string) => {
    setMembers((s) => {
      if (s.includes(pid)) return s.filter((id) => id !== pid);
      if (s.length >= 2) return [s[1], pid];
      return [...s, pid];
    });
  };

  const save = () => startTransition(async () => {
    if (!locked && members.length !== 2) {
      toast.error(t("pairEditDialog.hintSelectTwo"));
      return;
    }
    const res = await updatePairAction({
      pairId: pair.id,
      name: name.trim() || null,
      ...(locked ? {} : { classId: classId || null, playerIds: [members[0], members[1]] as [string, string] }),
    });
    if (res && "error" in res) { toast.error(res.error); return; }
    toast.success(t("pairEditDialog.toastSaved"));
    onOpenChange(false);
  });

  const remove = () => {
    if (!confirm(deleteConfirmMsg)) return;
    startTransition(async () => {
      const res = await deletePairAction(pair.id);
      if (res && "error" in res) { toast.error(res.error); return; }
      toast.success(t("pairEditDialog.toastDeleted"));
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("pairEditDialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {locked && (
            <p className="text-xs rounded border border-warning/40 bg-warning/10 text-warning px-2 py-1.5">
              {t("pairEditDialog.lockedNotice", { count: matchCount })}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pair-name">{t("pairEditDialog.fieldName")}</Label>
            <Input id="pair-name" value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t("pairEditDialog.placeholderName")} />
          </div>

          {classes.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="pair-class">{t("pairEditDialog.fieldClass")}</Label>
              <Select value={classId} onValueChange={(v) => setClassId(v ?? "")} disabled={locked}>
                <SelectTrigger id="pair-class" className="w-full">
                  <SelectValue placeholder={t("pairEditDialog.fieldClass")}>
                    {(value) => {
                      const c = classes.find((x) => x.id === value);
                      return c ? `${c.code} — ${c.name}` : t("pairEditDialog.fieldClass");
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

          <div className="space-y-1.5">
            <Label>{t("pairEditDialog.fieldMembers")}</Label>
            <p className="text-xs text-muted-foreground">{t("pairEditDialog.hintSelectTwo")}</p>
            <div className="flex flex-wrap gap-1.5">
              {teamPlayers.map((p) => {
                // A player already paired elsewhere on this team can't be picked —
                // except this pair's own two original members, who show up in
                // `pairedPlayerIds` simply because they belong to this pair.
                const isOwnMember = p.id === pair.player_id_1 || p.id === pair.player_id_2;
                const disabledByPairing = pairedPlayerIds.has(p.id) && !isOwnMember;
                const selected = members.includes(p.id);
                return (
                  <Button key={p.id} type="button" size="sm" disabled={locked || disabledByPairing}
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    className="h-7 text-xs px-2"
                    onClick={() => toggleMember(p.id)}>
                    {p.role === "captain" && "★ "}{p.display_name}
                  </Button>
                );
              })}
            </div>
          </div>

          {pair.pair_level && (
            <Badge variant="outline" className="text-[10px]">{pair.pair_level}</Badge>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button type="button" variant="ghost" size="sm" disabled={isPending}
                  className="text-destructive hover:text-destructive" onClick={remove}>
                  <Trash2 className="h-4 w-4" />
                  {t("pairEditDialog.btnDelete")}
                </Button>
              }
            />
            <TooltipContent>{deleteConfirmMsg}</TooltipContent>
          </Tooltip>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={isPending}
              onClick={() => onOpenChange(false)}>
              {t("pairEditDialog.btnCancel")}
            </Button>
            <Button type="button" size="sm" disabled={isPending} onClick={save}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("pairEditDialog.btnSave")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
