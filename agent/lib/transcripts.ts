// Every finished turn, stored in Postgres so b can search what was actually said
// and the nightly dream can check notes against the source.

import type { Pool } from "pg";

let pool: Promise<Pool> | undefined;

async function db() {
  pool ??= (async () => {
    const { default: pg } = await import("pg");
    const connectionString = process.env.POSTGRES_URL;
    if (!connectionString) throw new Error("Transcripts aren't configured (POSTGRES_URL is missing).");
    const client = new pg.Pool({ connectionString, max: 3, idleTimeoutMillis: 5_000 });
    // Neon closes idle connections; without a listener that error would crash the function.
    client.on("error", (error) => console.error("transcripts pool error", error));
    // The advisory lock stops two cold starts from racing to create the table.
    await client.query(`
      SELECT pg_advisory_xact_lock(hashtext('b_transcript'));
      CREATE TABLE IF NOT EXISTS b_transcript (
        id bigserial PRIMARY KEY,
        operation_id text NOT NULL,
        position int NOT NULL,
        session_id text NOT NULL,
        place text,
        author text,
        role text NOT NULL,
        text text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        search tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
        UNIQUE (operation_id, position)
      );
      CREATE INDEX IF NOT EXISTS b_transcript_search ON b_transcript USING gin (search);
      CREATE INDEX IF NOT EXISTS b_transcript_created ON b_transcript (created_at);
    `).catch(async (error) => {
      await client.end().catch(() => {});
      throw error;
    });
    return client;
  })().catch((error) => {
    pool = undefined;
    throw error;
  });
  return pool;
}

export type TranscriptLine = { role: string; text: string; author?: string };

// operationId makes a retried capture a no-op instead of a duplicate.
export async function saveTurn(
  turn: { operationId: string; sessionId: string; place?: string; lines: TranscriptLine[] },
  signal?: AbortSignal,
) {
  if (!turn.lines.length) return;
  signal?.throwIfAborted();
  const client = await db();
  const values: unknown[] = [];
  const rows = turn.lines.map((line, position) => {
    values.push(turn.operationId, position, turn.sessionId, turn.place ?? null, line.author ?? null, line.role, line.text);
    const n = values.length;
    return `($${n - 6}, $${n - 5}, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n})`;
  });
  await client.query(
    `INSERT INTO b_transcript (operation_id, position, session_id, place, author, role, text)
     VALUES ${rows.join(", ")} ON CONFLICT (operation_id, position) DO NOTHING`,
    values,
  );
}

export type TranscriptHit = {
  at: string;
  sessionId: string;
  place: string | null;
  author: string | null;
  role: string;
  text: string;
};

function hit(row: Record<string, unknown>): TranscriptHit {
  return {
    at: (row.created_at as Date).toISOString(),
    sessionId: row.session_id as string,
    place: row.place as string | null,
    author: row.author as string | null,
    role: row.role as string,
    text: row.text as string,
  };
}

// Keyword search ranked by relevance, newest first on ties. Accepts web-style queries: "exact phrase", or, -word.
export async function search(
  query: { text: string; since?: string; until?: string; limit: number },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const client = await db();
  const { rows } = await client.query(
    `SELECT created_at, session_id, place, author, role, text
     FROM b_transcript, websearch_to_tsquery('english', $1) q
     WHERE search @@ q
       AND ($2::timestamptz IS NULL OR created_at >= $2)
       AND ($3::timestamptz IS NULL OR created_at < $3)
     ORDER BY ts_rank(search, q) DESC, created_at DESC
     LIMIT $4`,
    [query.text, query.since ?? null, query.until ?? null, query.limit],
  );
  return rows.map(hit);
}

// Everything said in a time window, oldest first, for reading whole conversations back.
export async function between(query: { since: string; until?: string; sessionId?: string; limit: number }, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const client = await db();
  const { rows } = await client.query(
    `SELECT created_at, session_id, place, author, role, text
     FROM b_transcript
     WHERE created_at >= $1
       AND ($2::timestamptz IS NULL OR created_at < $2)
       AND ($3::text IS NULL OR session_id = $3)
     ORDER BY created_at, id
     LIMIT $4`,
    [query.since, query.until ?? null, query.sessionId ?? null, query.limit],
  );
  return rows.map(hit);
}
