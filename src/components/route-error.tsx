"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Home, Loader2, RotateCw } from "lucide-react";
import { ErrorScreen } from "@/components/error-screen";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Shared body of `app/error.tsx` and `app/(app)/error.tsx`. */
export function RouteError({ reset }: { reset: () => void }) {
  const t = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // reset() alone re-renders the failed server payload the browser already has,
  // so it fails again even after the database is back. refresh() asks the server
  // for a new one; one transition keeps this screen up until that answer lands.
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });

  return (
    <ErrorScreen
      title={t("title")}
      description={t("description")}
      actions={
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button onClick={retry} disabled={pending}>
                  {pending ? <Loader2 className="animate-spin" /> : <RotateCw />}
                  {pending ? t("retrying") : t("retry")}
                </Button>
              }
            />
            <TooltipContent>{t("retryTip")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                // A full page load on purpose: "/" can redirect a signed-in user
                // straight back to the page that failed, and a client-side
                // navigation to the same path would leave this screen up.
                <a href="/" className={cn(buttonVariants({ variant: "outline" }))}>
                  <Home />
                  {t("home")}
                </a>
              }
            />
            <TooltipContent>{t("homeTip")}</TooltipContent>
          </Tooltip>
        </>
      }
    />
  );
}
