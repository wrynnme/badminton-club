"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ThemeToggle } from "@/components/theme-toggle";
import { LocaleSwitcher } from "@/components/locale-switcher";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * Mobile (<sm) condensed nav. The full inline nav in SiteHeader is hidden
 * below `sm`; this hamburger Popover holds the same links + create + logout so
 * the header never overflows on a 360–390px phone. Logout stays a native
 * `<form>` POST (no JS needed). Session data is passed as plain props so the
 * parent SiteHeader can remain a server component.
 */
export function MobileNav({
  loggedIn,
  isGuest,
  displayName,
}: {
  loggedIn: boolean;
  isGuest: boolean;
  displayName?: string;
}) {
  const t = useTranslations("nav");
  const item =
    "flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-accent transition-colors";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon" aria-label={t("menu")}>
            <Menu className="h-5 w-5" />
          </Button>
        }
      />
      <PopoverContent align="end" className="w-52 gap-1 p-2">
        <Link href="/clubs" className={item}>
          {t("clubs")}
        </Link>
        <Link href="/tournaments" className={item}>
          {t("tournaments")}
        </Link>
        {loggedIn && !isGuest && (
          <Link href="/clubs/new" className={item}>
            {t("createClub")}
          </Link>
        )}
        <div className="my-1 border-t" />
        {loggedIn ? (
          <>
            {displayName && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground">
                <span className="truncate">{displayName}</span>
                {isGuest && <Badge variant="secondary">{t("guest")}</Badge>}
              </div>
            )}
            <Link href="/profile" className={item}>
              {t("profile")}
            </Link>
            <Link href="/settings" className={item}>
              {t("settings")}
            </Link>
            <form action="/api/auth/logout" method="post">
              <Button
                variant="ghost"
                type="submit"
                className="min-h-11 w-full justify-start text-destructive hover:text-destructive"
              >
                {t("logout")}
              </Button>
            </form>
          </>
        ) : (
          <Link href="/" className={item}>
            {t("login")}
          </Link>
        )}
        <div className="my-1 border-t" />
        {/* whats-new stays outside the loggedIn branch — anonymous visitors
            only have this menu (the desktop UserMenu never renders for them). */}
        <Link href="/whats-new" className={item}>
          {t("whatsNew")}
        </Link>
        {/* Theme + language moved here from the mobile header (Step 5) — same
            placement as the desktop UserMenu so both menus end on them. */}
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-md px-3">
          <span className="text-sm text-muted-foreground">{t("theme")}</span>
          <ThemeToggle />
        </div>
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-md px-3">
          <span className="text-sm text-muted-foreground">{t("language")}</span>
          <LocaleSwitcher />
        </div>
      </PopoverContent>
    </Popover>
  );
}
