/**
 * A failed read must never look like "you have no data". Each page is first run
 * healthy to record every read it makes, then once per read with only that read
 * failing: the page has to throw (→ error.tsx) for every single one of them.
 */
import { renderToReadableStream } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DB_DOWN, fakeSupabase, type DbHandler, type DbRequest } from "./helpers/fake-supabase";
import club from "../../../messages/th/club.json";
import tournament from "../../../messages/th/tournament.json";

const mocks = vi.hoisted(() => ({ createAdminClient: vi.fn(), getSession: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession }));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "th",
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "th", messages, namespace: namespace as never }),
}));

import TournamentsPage from "@/app/(app)/tournaments/page";
import MyTournamentsPage from "@/app/(app)/tournaments/mine/page";
import ClubsPage from "@/app/(app)/clubs/page";
import MyClubsPage from "@/app/(app)/clubs/mine/page";
import ClubsArchivePage from "@/app/(app)/clubs/archive/page";

const messages = { club, tournament };
const ME = "11111111-1111-4111-8111-111111111111";
const member = { profileId: ME, displayName: "ทดสอบ", isGuest: false };

const session = (id: string) => ({
  id,
  owner_id: ME,
  name: "รอบทดสอบ",
  venue: "สนามทดสอบ",
  play_date: "2099-01-01",
  start_time: "18:00:00",
  end_time: "20:00:00",
  max_players: 12,
  series_id: "series-1",
  closed_at: null,
  series: { id: "series-1", name: "ก๊วนทดสอบ", is_adhoc: false, active_session_id: id },
  club_players: [{ count: 4 }],
});

/** Enough data for every page to reach every one of its conditional reads. */
const populated: DbHandler = ({ table }) => {
  switch (table) {
    case "tournaments":
      return { rows: [{ id: "t-1", name: "ทัวร์ทดสอบ" }] };
    case "tournament_admins":
      return { rows: [{ tournament_id: "t-2" }] };
    case "club_admins":
      return { rows: [{ club_id: "club-1" }] };
    case "series_admins":
      return { rows: [{ series_id: "series-1" }] };
    case "club_players":
      return { rows: [{ club_id: "club-1" }] };
    case "series_members":
      return { rows: [{ series_id: "series-1" }] };
    case "club_series":
      return {
        rows: [
          {
            id: "series-1",
            name: "ก๊วนทดสอบ",
            is_adhoc: false,
            active_session_id: "club-1",
            archived_at: "2026-01-01T00:00:00Z",
          },
        ],
      };
    case "clubs":
      return { rows: [session("club-1")] };
    default:
      throw new Error(`unexpected table ${table}`);
  }
};
const empty: DbHandler = () => ({ rows: [] });

function useDb(handler: DbHandler) {
  const db = fakeSupabase(handler);
  mocks.createAdminClient.mockResolvedValue(db.client);
  return db;
}

/** Streams, because some of the page's children are async server components. */
async function html(tree: ReactElement) {
  const stream = await renderToReadableStream(
    createElement(NextIntlClientProvider, { locale: "th", timeZone: "Asia/Bangkok", messages, children: tree }),
  );
  await stream.allReady;
  return new Response(stream).text();
}

const readName = (r: DbRequest) => `${r.method} ${r.table}?select=${r.params.get("select")}`;

type Page = () => Promise<ReactElement>;
const pages: { path: string; Page: Page; reads: string[]; emptyText: string }[] = [
  {
    path: "/tournaments",
    Page: TournamentsPage,
    reads: ["tournaments"],
    emptyText: tournament.page.listEmpty,
  },
  {
    path: "/tournaments/mine",
    Page: MyTournamentsPage,
    reads: ["tournament_admins", "tournaments"],
    emptyText: tournament.page.myListEmpty,
  },
  {
    path: "/clubs",
    Page: ClubsPage,
    reads: [
      "club_admins",
      "club_players",
      "club_series", // visible series
      "club_series", // archived count
      "clubs", // series of co-admined sessions
      "clubs", // my sessions
      "clubs", // sessions of the visible series
      "series_admins",
      "series_members",
    ],
    emptyText: club.firstRun.createTitle,
  },
  {
    path: "/clubs/mine",
    Page: MyClubsPage,
    reads: ["club_admins", "club_players", "clubs", "series_admins"],
    emptyText: club.page.historyEmpty,
  },
  {
    path: "/clubs/archive",
    Page: ClubsArchivePage,
    reads: ["club_series"],
    emptyText: club.series.archivedEmpty,
  },
];

beforeEach(() => {
  mocks.getSession.mockResolvedValue(member);
});

describe.each(pages)("$path", ({ Page, reads, emptyText }) => {
  it("throws when any single one of its reads fails", async () => {
    const healthy = useDb(populated);
    await Page();
    expect(healthy.requests.map((r) => r.table).sort()).toEqual(reads);

    const silent: string[] = [];
    for (const target of healthy.requests) {
      useDb((req) => (req.key === target.key ? DB_DOWN : populated(req)));
      const outcome = await Page().then(
        () => "rendered",
        () => "threw",
      );
      if (outcome === "rendered") silent.push(readName(target));
    }
    expect(silent).toEqual([]);
  });

  it("still shows its empty message when there really is nothing", async () => {
    useDb(empty);
    expect(await html(await Page())).toContain(emptyText);
  });
});

describe("signed-out visitors", () => {
  beforeEach(() => {
    mocks.getSession.mockResolvedValue(null);
  });

  it("/clubs makes no read, so an outage does not change what they see", async () => {
    const db = useDb(() => DB_DOWN);
    expect(await html(await ClubsPage())).toContain(club.page.emptyNoCreate);
    expect(db.requests).toHaveLength(0);
  });

  it("/tournaments is public, so an outage throws for them too", async () => {
    useDb(() => DB_DOWN);
    await expect(TournamentsPage()).rejects.toThrow();
  });
});

describe("/clubs archived count", () => {
  // PostgREST answers a HEAD with no body; supabase-js turns an empty 404 into
  // `{ count: null, error: null }`, which is not the same thing as zero.
  it("throws when the count comes back unknown without an error", async () => {
    useDb((req) => (req.method === "HEAD" ? { status: 404 } : populated(req)));
    await expect(ClubsPage()).rejects.toThrow();
  });
});
