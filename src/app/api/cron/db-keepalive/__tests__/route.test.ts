import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DB_DOWN, fakeSupabase, type DbHandler } from "@/lib/__tests__/helpers/fake-supabase";

const { createAdminClient } = vi.hoisted(() => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient }));

import { GET } from "../route";

const SECRET = "test-cron-secret-0123456789";

function useDb(handler: DbHandler) {
  const db = fakeSupabase(handler);
  createAdminClient.mockResolvedValue(db.client);
  return db;
}

function call(authorization?: string) {
  return GET(
    new Request("http://localhost/api/cron/db-keepalive", {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  createAdminClient.mockReset();
});

describe("GET /api/cron/db-keepalive — refuses without touching the database", () => {
  const refused: [string, string | undefined, string | undefined][] = [
    ["no Authorization header", SECRET, undefined],
    ["a wrong secret", SECRET, "Bearer wrong-secret-0123456789"],
    ["a wrong secret of the same length", SECRET, `Bearer ${SECRET.slice(0, -1)}X`],
    ["the secret without the Bearer scheme", SECRET, SECRET],
    ["a longer header that starts with the secret", SECRET, `Bearer ${SECRET}0`],
    ["CRON_SECRET unset", undefined, `Bearer ${SECRET}`],
    ["CRON_SECRET unset and the header spelling 'undefined'", undefined, "Bearer undefined"],
    ["CRON_SECRET empty and an empty bearer", "", "Bearer "],
  ];

  it.each(refused)("401 for %s", async (_name, secret, header) => {
    vi.stubEnv("CRON_SECRET", secret);
    const db = useDb(() => ({ rows: [{ id: "1" }] }));

    const res = await call(header);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(db.requests).toHaveLength(0);
  });
});

describe("GET /api/cron/db-keepalive — authorized", () => {
  it("reads one id from each of the three tables and answers 200", async () => {
    const db = useDb(() => ({ rows: [{ id: "1" }] }));

    const res = await call(`Bearer ${SECRET}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(db.requests.map((r) => r.table).sort()).toEqual(["club_series", "clubs", "tournaments"]);
    for (const r of db.requests) {
      expect(r.method).toBe("GET");
      expect(r.params.get("select")).toBe("id");
      expect(r.params.get("limit")).toBe("1");
    }
  });

  it("answers 200 when the tables are empty (the database still answered)", async () => {
    useDb(() => ({ rows: [] }));
    expect((await call(`Bearer ${SECRET}`)).status).toBe(200);
  });

  it.each(["clubs", "club_series", "tournaments"])("503 when only the %s read fails", async (table) => {
    useDb((req) => (req.table === table ? DB_DOWN : { rows: [{ id: "1" }] }));

    const res = await call(`Bearer ${SECRET}`);

    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ ok: false });
    expect(body).not.toContain("secret_table");
  });

  it("503 when the client cannot even be created", async () => {
    createAdminClient.mockRejectedValue(new Error("supabaseUrl is required."));

    const res = await call(`Bearer ${SECRET}`);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });

  it("503 before the function limit, and cancels the reads, when the database hangs", async () => {
    vi.useFakeTimers();
    const { maxDuration } = await import("../route");
    const db = useDb(() => new Promise(() => {}));

    let res: Response | undefined;
    void call(`Bearer ${SECRET}`).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync((maxDuration - 5) * 1000);

    expect(res?.status).toBe(503);
    expect(db.signals).toHaveLength(3);
    expect(db.signals.every((s) => s?.aborted)).toBe(true);
  });
});
