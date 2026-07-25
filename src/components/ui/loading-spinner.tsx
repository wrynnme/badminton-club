"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

export function LoadingSpinner({
  className,
  fullscreen = false,
}: {
  className?: string;
  fullscreen?: boolean;
}) {
  const t = useTranslations("common");
  return (
    <div
      className={cn(
        "flex items-center justify-center text-muted-foreground",
        fullscreen ? "min-h-screen" : "min-h-[60vh]",
        className,
      )}
    >
      <span className="loader" role="status" aria-label={t("loading")} />
    </div>
  );
}
