"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { updateTeamPlayerAction } from "@/lib/actions/tournaments";
import type { Level, TeamPlayer } from "@/lib/types";

const NONE_SENTINEL = "__none__";

export function PlayerEditDialog({
  player,
  tournamentId,
  levels,
  open,
  onOpenChange,
}: {
  player: TeamPlayer;
  tournamentId: string;
  levels: Level[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("tournament");
  const [name, setName] = useState(player.display_name);
  const [levelId, setLevelId] = useState(player.level_id ?? NONE_SENTINEL);
  const [isPending, startTransition] = useTransition();

  // Tracks the player id we last seeded fields from during the current "open"
  // session (null once the dialog is closed).
  const seededPlayerIdRef = useRef<string | null>(null);

  // Re-seed whenever the dialog opens (discards any stale unsaved edits left
  // over from a previous open/cancel of the same player), and also whenever a
  // different player is swapped in while the dialog stays mounted+open.
  //
  // Keyed on `player.id`, not the `player` object reference: the tournament
  // page sits inside TournamentLiveWrapper, which fires a debounced
  // router.refresh() on ANY match/tournament change in the whole tournament —
  // not just the player being edited. That refresh re-runs the page's
  // Supabase queries and hands every player a brand-new (but same-id) object.
  // If this effect fired on object identity alone, that unrelated refresh
  // would reseed mid-edit and silently wipe whatever the owner is typing/
  // selecting. The ref is cleared on close so reopening — even on the same
  // player — still always reseeds from the latest saved values.
  useEffect(() => {
    if (!open) {
      seededPlayerIdRef.current = null;
      return;
    }
    if (seededPlayerIdRef.current === player.id) return;
    setName(player.display_name);
    setLevelId(player.level_id ?? NONE_SENTINEL);
    seededPlayerIdRef.current = player.id;
  }, [player, open]);

  const save = () => startTransition(async () => {
    const res = await updateTeamPlayerAction(
      player.id,
      { display_name: name, level_id: levelId === NONE_SENTINEL ? null : levelId },
      tournamentId,
    );
    if (res && "error" in res) { toast.error(res.error); return; }
    toast.success(t("playerEditDialog.toastSaved"));
    onOpenChange(false);
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("playerEditDialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="player-name">{t("playerEditDialog.fieldName")}</Label>
            <Input id="player-name" value={name} onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="player-level">{t("playerEditDialog.fieldLevel")}</Label>
            <Select value={levelId} onValueChange={(v) => setLevelId(v ?? NONE_SENTINEL)}>
              <SelectTrigger id="player-level" className="w-full">
                <SelectValue placeholder={t("teamManager.levelPlaceholder")}>
                  {(value) => {
                    if (!value || value === NONE_SENTINEL) return t("teamManager.levelNone");
                    return levels.find((l) => l.id === value)?.label ?? t("teamManager.levelPlaceholder");
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE_SENTINEL}>{t("teamManager.levelNone")}</SelectItem>
                {levels.map((l) => (
                  <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" disabled={isPending}
            onClick={() => onOpenChange(false)}>
            {t("playerEditDialog.btnCancel")}
          </Button>
          <Button type="button" size="sm" disabled={isPending || !name.trim()} onClick={save}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("playerEditDialog.btnSave")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
