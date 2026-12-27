"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deletePairAction } from "@/lib/actions/pairs";
import { pairDisplayName } from "@/lib/tournament/pair-display-name";
import type { PairWithPlayers } from "@/lib/types";

/**
 * The only way to delete a pair from the UI. A pair that is in any match gets an
 * explanation and no delete button. `matchCount` is what this tab last loaded;
 * the server counts again and has the final say.
 */
export function PairDeleteDialog({
  pair,
  matchCount,
  renderTrigger,
  onDeleted,
}: {
  pair: PairWithPlayers;
  matchCount: number;
  renderTrigger: (open: () => void) => ReactNode;
  onDeleted?: () => void;
}) {
  const t = useTranslations("tournament.pairDeleteDialog");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const name = pairDisplayName(pair);
  const blocked = matchCount > 0;

  // When the server refuses, the refreshed count removes the delete button that
  // still holds focus. Hand focus to the close button instead of losing it.
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open && blocked) closeRef.current?.focus();
  }, [open, blocked]);

  const confirmDelete = () =>
    start(async () => {
      try {
        const res = await deletePairAction(pair.id);
        if ("error" in res) {
          toast.error(res.error);
          // This tab was out of date: reload so the dialog shows the real count.
          router.refresh();
          return;
        }
      } catch (err) {
        unstable_rethrow(err); // the login redirect travels as a thrown value
        toast.error(t("errorUnknown"));
        router.refresh();
        return;
      }
      toast.success(t("toastDeleted"));
      setOpen(false);
      onDeleted?.();
    });

  return (
    <>
      {renderTrigger(() => setOpen(true))}
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-start gap-2 pr-8 leading-snug">
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 shrink-0 ${blocked ? "text-warning" : "text-destructive"}`}
              />
              <span className="min-w-0 break-words">{t(blocked ? "blockedTitle" : "title", { name })}</span>
            </DialogTitle>
            <DialogDescription>
              {blocked ? t("blockedReason", { count: matchCount }) : t("description")}
            </DialogDescription>
          </DialogHeader>
          {blocked && <p className="text-sm">{t("blockedWithdraw")}</p>}
          <DialogFooter>
            <DialogClose
              render={
                <Button ref={closeRef} variant="outline" disabled={pending}>
                  {t(blocked ? "close" : "cancel")}
                </Button>
              }
            />
            {!blocked && (
              <Button
                variant="destructive"
                onClick={confirmDelete}
                disabled={pending}
                // A natively disabled button drops focus to <body>, outside the dialog.
                focusableWhenDisabled
                className="data-disabled:pointer-events-none data-disabled:opacity-50"
              >
                {pending && <Loader2 className="animate-spin" />}
                {t(pending ? "deleting" : "confirm")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
