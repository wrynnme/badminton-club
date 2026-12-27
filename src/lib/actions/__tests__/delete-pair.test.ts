/**
 * deletePairAction against a tiny in-memory PostgREST behind the real
 * supabase-js client, so permission checks, the match count and the audit row
 * all run through the same code paths as production.
 */
import { createClient } from "@supabase/supabase-js";
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import actions from "../../../../messages/th/actions.json";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  getSession: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "th", messages: { actions }, namespace: namespace as never }),
}));

import { deletePairAction } from "../pairs";

const text = actions.tournament;
const PAIR = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const T = "bbbbbbbb-0000-4000-8000-000000000001";
const OWNER = "owner-1";

type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;
type Fault = { status: number; body?: string };

const side = (a: string | null, b: string | null, status = "pending"): Row => ({
  id: crypto.randomUUID(),
  tournament_id: T,
  pair_a_id: a,
  pair_b_id: b,
  status,
});

/** Supports exactly the filters the action uses: `col=eq.x`, `embed.col=eq.x`, `or=(…)`. */
function matchesFilters(row: Row, params: URLSearchParams): boolean {
  const eq = (col: string, op: string, value: string) => {
    if (op !== "eq") throw new Error(`unsupported operator ${op}`);
    return String(row[col]) === value;
  };
  for (const [key, raw] of params) {
    if (["select", "limit", "order", "columns"].includes(key) || key.includes(".")) continue;
    if (key === "or") {
      const any = raw
        .slice(1, -1)
        .split(",")
        .some((part) => {
          const [col, op, ...rest] = part.split(".");
          return eq(col, op, rest.join("."));
        });
      if (!any) return false;
    } else {
      const [op, ...rest] = raw.split(".");
      if (!eq(key, op, rest.join("."))) return false;
    }
  }
  return true;
}

function filterEmbeds(row: Row, params: URLSearchParams): Row {
  const out = { ...row };
  for (const [key, raw] of params) {
    const [embed, col] = key.split(".");
    if (col && Array.isArray(out[embed])) {
      out[embed] = (out[embed] as Row[]).filter((r) => `eq.${r[col]}` === raw);
    }
  }
  return out;
}

function useDb(matches: Row[], faults: Record<string, Fault> = {}, onCount?: (db: Db) => void) {
  const db: Db = {
    pairs: [PAIR, OTHER].map((id) => ({ id, team_id: "team-1", teams: { tournament_id: T } })),
    matches,
    tournaments: [{ id: T, owner_id: OWNER, settings: {}, tournament_admins: [{ user_id: "co-admin-1" }] }],
    audit_logs: [],
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const table = url.pathname.split("/").pop()!;
    const fault = faults[`${method} ${table}`];
    if (fault) return new Response(fault.body ?? null, { status: fault.status });
    if (!db[table]) throw new Error(`unexpected table ${table}`);

    if (method === "POST") {
      db[table].push(JSON.parse(String(init?.body)) as Row);
      return new Response(null, { status: 201 });
    }
    const hit = db[table].filter((r) => matchesFilters(r, url.searchParams));
    if (method === "HEAD") {
      onCount?.(db);
      return new Response(null, { status: 200, headers: { "content-range": `*/${hit.length}` } });
    }
    if (method === "DELETE") db[table] = db[table].filter((r) => !hit.includes(r));

    const rows = hit.map((r) => filterEmbeds(r, url.searchParams));
    const headers = new Headers(init?.headers);
    if (method === "DELETE" && !headers.get("Prefer")?.includes("return=representation")) {
      return new Response(null, { status: 204 });
    }
    if (headers.get("Accept")?.startsWith("application/vnd.pgrst.object")) {
      return rows.length === 1
        ? Response.json(rows[0])
        : Response.json({ code: "PGRST116", message: "no rows" }, { status: 406 });
    }
    return Response.json(rows);
  };
  mocks.createAdminClient.mockImplementation(async () =>
    createClient("http://db.test", "test-key", {
      auth: { persistSession: false },
      global: { fetch: fetchImpl as typeof fetch },
    }),
  );
  return db;
}

const stillThere = (db: Db) => db.pairs.some((p) => p.id === PAIR);
const DOWN: Fault = { status: 500, body: JSON.stringify({ code: "XX000", message: "db down" }) };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.revalidatePath.mockClear();
  mocks.getSession.mockResolvedValue({ profileId: OWNER, displayName: "เจ้าของ", isGuest: false });
});

describe("deletePairAction", () => {
  it("deletes a pair that is in no match, and logs it", async () => {
    const db = useDb([side(OTHER, null)]);

    expect(await deletePairAction(PAIR)).toEqual({ ok: true });

    expect(stillThere(db)).toBe(false);
    expect(db.pairs).toHaveLength(1);
    expect(db.audit_logs).toMatchObject([{ event_type: "pair_deleted", entity_id: PAIR }]);
  });

  it.each<[string, Row[], number]>([
    ["1 pending match", [side(PAIR, OTHER)], 1],
    [
      "3 matches that are already over",
      [side(PAIR, OTHER, "completed"), side(OTHER, PAIR, "completed"), side(PAIR, null, "cancelled")],
      3,
    ],
    ["a match where it is only on side B", [side(null, PAIR)], 1],
  ])("refuses with %s", async (_name, matches, count) => {
    const db = useDb(matches);

    const res = await deletePairAction(PAIR);

    expect(res).toEqual({ error: text.pairDeleteHasMatches.replace("{count}", String(count)) });
    expect(stillThere(db)).toBe(true);
    expect(db.audit_logs).toEqual([]);
  });

  it.each<[string, Fault]>([
    ["fails", DOWN],
    // An empty 404 on HEAD reaches the action as `{ count: null, error: null }`.
    ["comes back without a count", { status: 404 }],
  ])("refuses when the match check %s, and says so differently", async (_name, fault) => {
    const db = useDb([], { "HEAD matches": fault });

    const res = await deletePairAction(PAIR);

    expect(res).toEqual({ error: text.pairDeleteCheckFailed });
    expect(text.pairDeleteCheckFailed).not.toBe(text.pairDeleteHasMatches);
    expect(stillThere(db)).toBe(true);
    expect(db.audit_logs).toEqual([]);
  });

  it("does not claim a delete that another tab already did", async () => {
    const db = useDb([], {}, (d) => {
      d.pairs = d.pairs.filter((p) => p.id !== PAIR);
    });

    expect(await deletePairAction(PAIR)).toEqual({ error: text.pairNotFound });
    expect(db.audit_logs).toEqual([]);
  });

  it("writes no audit row when the delete itself fails", async () => {
    const db = useDb([], { "DELETE pairs": DOWN });

    expect(await deletePairAction(PAIR)).toEqual({ error: text.deletePairFailed });
    expect(stillThere(db)).toBe(true);
    expect(db.audit_logs).toEqual([]);
  });

  it("still lets a co-admin delete", async () => {
    mocks.getSession.mockResolvedValue({ profileId: "co-admin-1", displayName: "ผู้ช่วย", isGuest: false });
    const db = useDb([]);
    expect(await deletePairAction(PAIR)).toEqual({ ok: true });
    expect(stillThere(db)).toBe(false);
  });

  it("still refuses someone who is neither owner nor co-admin, before looking at matches", async () => {
    mocks.getSession.mockResolvedValue({ profileId: "stranger", displayName: "คนนอก", isGuest: false });
    const db = useDb([side(PAIR, OTHER)]);
    expect(await deletePairAction(PAIR)).toEqual({ error: text.noPermission });
    expect(stillThere(db)).toBe(true);
  });
});
