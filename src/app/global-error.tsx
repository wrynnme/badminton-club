"use client";

import { useSyncExternalStore, type CSSProperties } from "react";
import { ErrorScreen } from "@/components/error-screen";
import { Button, buttonVariants } from "@/components/ui/button";
import { LOCALE_COOKIE, defaultLocale, isLocale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import en from "../../messages/en/errors.json";
import th from "../../messages/th/errors.json";
import "./globals.css";

const messages = { th, en };

function readCookie(name: string): string | undefined {
  const pair = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  return pair?.slice(name.length + 1);
}
const noSubscription = () => () => {};

/** globals.css takes its typeface from this variable, which the root layout normally sets. */
const fallbackFont = { "--font-sans": "system-ui, sans-serif" } as CSSProperties;

/**
 * Last resort: the root layout itself failed, so this replaces the whole
 * document. No next-intl provider, theme class or web font exists here; the
 * locale and theme are read from their cookies in the browser instead.
 */
export default function GlobalError(_props: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useSyncExternalStore(
    noSubscription,
    () => {
      const value = readCookie(LOCALE_COOKIE);
      return isLocale(value) ? value : defaultLocale;
    },
    () => defaultLocale,
  );
  const isDark = useSyncExternalStore(
    noSubscription,
    () => readCookie("theme") === "dark",
    () => false,
  );
  const t = messages[locale];

  return (
    <html lang={locale} className={cn("h-full font-sans", isDark && "dark")} style={fallbackFont}>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        <title>{t.title}</title>
        <ErrorScreen
          title={t.title}
          description={t.description}
          actions={
            <>
              {/* A reload re-runs the root layout on the server; reset() would not. */}
              <Button onClick={() => window.location.reload()}>{t.retry}</Button>
              <a href="/" className={cn(buttonVariants({ variant: "outline" }))}>
                {t.home}
              </a>
            </>
          }
        />
      </body>
    </html>
  );
}
