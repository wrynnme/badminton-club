import { createAdminClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/session";
import { getTranslations } from "next-intl/server";
import { MySessionGroups } from "@/components/club/my-session-groups";
import { buildMySessionGroups } from "@/lib/club/my-sessions";
import { fetchMySessionRows } from "@/lib/club/my-sessions.server";
import { isSessionDone, todayBangkok } from "@/lib/club/session-done";

export const dynamic = "force-dynamic";

/**
 * `/clubs/mine` — "ประวัติรอบตี" (nav restructure Step 5, 2026-07-26): ONLY
 * done rounds (closed or past play_date) the user manages or plays in, grouped
 * per ก๊วน via the shared builder. Live rounds live on /clubs — the two pages
 * split by time, no overlapping list anymore. Entry point is the "รอบที่จบแล้ว"
 * link at the bottom of /clubs (removed from user menu + hamburger).
 */
export default async function MyClubsPage() {
  const sb = await createAdminClient();
  const session = await getSession();
  const todayBkk = todayBangkok();

  const rows = session && !session.isGuest ? await fetchMySessionRows(sb, session.profileId) : [];
  const doneRows = rows.filter((r) => isSessionDone(r, todayBkk));
  const groups = buildMySessionGroups(doneRows, todayBkk);

  const t = await getTranslations("club");

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">{t("page.historyHeading")}</h1>

      {!groups.length ? (
        <p className="text-muted-foreground">{t("page.historyEmpty")}</p>
      ) : (
        <MySessionGroups groups={groups} />
      )}
    </div>
  );
}
