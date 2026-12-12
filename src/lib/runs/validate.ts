// Strict checks on what an automation sends to POST /api/runs.
//
// A report is a small JSON object with ONLY these fields:
//   run_id       the automation's own id for this run (letters, digits and
//                . _ : -, at most 100). A report sent twice with the same
//                run_id is stored once.
//   result       "success", "partial" or "failed"
//   tasks_done   a whole number from 0 to 1,000,000
//   started_at   optional, a date-time with a time zone, e.g. "2026-12-08T09:00:00Z"
//   finished_at  optional, the same format; the time of the report if missing
// Anything else (an unknown field, a wrong type, a date far in the past or
// in the future) refuses the whole report. Refusing unknown fields is
// deliberate: an automation cannot slip a password, a customer's details or
// a log dump into the run log, because there is nowhere for them to go.
// Error messages name the field only, never the value that was sent.

export type RunReport = {
  runId: string;
  result: "success" | "partial" | "failed";
  tasksDone: number;
  startedAt: string | null;   // ISO text, as received
  finishedAt: string;         // ISO text
};

export const MAX_BODY_BYTES = 2048; // a real report is under 200 bytes

const FIELDS = new Set(["run_id", "result", "tasks_done", "started_at", "finished_at"]);
const RESULTS = new Set(["success", "partial", "failed"]);
const RUN_ID = /^[A-Za-z0-9._:-]{1,100}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const FUTURE_MS = 5 * 60 * 1000;            // clocks may be a little ahead
const PAST_MS = 90 * 24 * 60 * 60 * 1000;   // late reports up to 90 days

// Returns the checked report, or the name of the first field that is wrong.
export function parseRunReport(
  raw: unknown,
  now: Date = new Date(),
): { ok: true; report: RunReport } | { ok: false; field: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, field: "body" };
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((k) => !FIELDS.has(k))) return { ok: false, field: "unknown_field" };

  const { run_id, result, tasks_done, started_at, finished_at } = body;
  if (typeof run_id !== "string" || !RUN_ID.test(run_id)) return { ok: false, field: "run_id" };
  if (typeof result !== "string" || !RESULTS.has(result)) return { ok: false, field: "result" };
  if (typeof tasks_done !== "number" || !Number.isInteger(tasks_done) || tasks_done < 0 || tasks_done > 1_000_000) {
    return { ok: false, field: "tasks_done" };
  }

  // A date-time with a time zone, not in the future, not too old.
  const time = (v: unknown): number | null => {
    if (typeof v !== "string" || !ISO.test(v)) return null;
    const ms = Date.parse(v);
    if (Number.isNaN(ms) || ms > now.getTime() + FUTURE_MS || ms < now.getTime() - PAST_MS) return null;
    return ms;
  };
  let finished = now.getTime();
  if (finished_at !== undefined) {
    const t = time(finished_at);
    if (t === null) return { ok: false, field: "finished_at" };
    finished = t;
  }
  let started: number | null = null;
  if (started_at !== undefined && started_at !== null) {
    started = time(started_at);
    if (started === null || started > finished) return { ok: false, field: "started_at" };
  }

  return {
    ok: true,
    report: {
      runId: run_id,
      result: result as RunReport["result"],
      tasksDone: tasks_done,
      startedAt: started === null ? null : new Date(started).toISOString(),
      finishedAt: new Date(finished).toISOString(),
    },
  };
}

// Reads a request body as text, but stops as soon as it is bigger than
// maxBytes, so a huge upload cannot tie up the server. Null if too big.
export async function readCappedBody(request: Request, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
