/**
 * GET /api/cron/db-keepalive — called once a day by Vercel (`crons` in
 * vercel.json) so the Supabase project sees traffic and is not paused for
 * inactivity.
 *
 * The caller must send `Authorization: Bearer <CRON_SECRET>` (Vercel does this
 * on its own once that env var exists). Everything else gets a 401 before any
 * database client is created. The answer never carries rows or error text:
 * details go to the server log only.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
/** Seconds. DEADLINE_MS must stay well below it so the 503 is ours, not a platform timeout. */
export const maxDuration = 30;
const DEADLINE_MS = 15_000;

const TABLES = ["clubs", "club_series", "tournaments"] as const;

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization");
  if (!secret || !header) return false;
  // Hash both sides: timingSafeEqual needs equal lengths, and an early return on
  // a length mismatch would leak how long the secret is.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

async function readEveryTable(signal: AbortSignal): Promise<boolean> {
  try {
    const sb = await createAdminClient();
    const results = await Promise.all(
      TABLES.map((table) => sb.from(table).select("id").limit(1).abortSignal(signal)),
    );
    const failed = TABLES.filter((_, i) => results[i].error);
    if (failed.length > 0) console.error("[db-keepalive] read failed:", failed.join(", "));
    return failed.length === 0;
  } catch (err) {
    console.error("[db-keepalive]", err);
    return false;
  }
}

function reply(ok: boolean, status: number) {
  return Response.json({ ok }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) return reply(false, 401);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, DEADLINE_MS);
  });

  const ok = await Promise.race([readEveryTable(controller.signal), deadline]);
  clearTimeout(timer);
  return reply(ok, ok ? 200 : 503);
}
