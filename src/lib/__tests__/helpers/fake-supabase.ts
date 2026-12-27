/**
 * A real supabase-js client wired to an in-memory fetch, so tests exercise the
 * client's true failure shapes (`{ data: null, error }`, a HEAD count that comes
 * back `null` with no error, …) instead of a hand-written mock's idea of them.
 */
import { createClient } from "@supabase/supabase-js";

export type DbRequest = {
  method: string;
  table: string;
  params: URLSearchParams;
  /** Method + full path + query: identifies one specific read. */
  key: string;
};

export type DbReply = { rows: unknown[] } | { status: number; body?: string };
export type DbHandler = (req: DbRequest) => DbReply | Promise<DbReply>;

export function fakeSupabase(handler: DbHandler) {
  const requests: DbRequest[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const req: DbRequest = {
      method,
      table: url.pathname.split("/").pop() ?? "",
      params: url.searchParams,
      key: `${method} ${url.pathname}${url.search}`,
    };
    requests.push(req);
    signals.push(init?.signal);

    const reply = await handler(req);
    if ("status" in reply) return new Response(reply.body ?? null, { status: reply.status });

    const { rows } = reply;
    const headers = new Headers(init?.headers);
    const contentRange = `${rows.length ? `0-${rows.length - 1}` : "*"}/${rows.length}`;
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-range": contentRange } });
    }
    // `.single()` / `.maybeSingle()` on writes ask PostgREST for one object.
    if (headers.get("Accept")?.startsWith("application/vnd.pgrst.object")) {
      return rows.length === 1
        ? Response.json(rows[0])
        : Response.json({ code: "PGRST116", message: "0 or many rows" }, { status: 406 });
    }
    return Response.json(rows, { headers: { "content-range": contentRange } });
  };

  const client = createClient("http://db.test", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchImpl as typeof fetch },
  });
  return { client, requests, signals };
}

/** The error body PostgREST sends when Postgres itself refuses the query. */
export const DB_DOWN: DbReply = {
  status: 500,
  body: JSON.stringify({ code: "XX000", message: 'internal: relation "secret_table"' }),
};
