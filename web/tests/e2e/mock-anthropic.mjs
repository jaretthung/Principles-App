// A stand-in for the two Messages API endpoints the tutor calls, so tests never
// reach the real model and need no key. It records every request (body, path
// and whether the expected headers came) for the tests to read back. The key is
// expected as "Authorization: Bearer <key>", as the pinned SDK sends it.
//
//   POST /v1/messages/count_tokens  { input_tokens }: the request body's length
//                                   in characters / 4, rounded up, or the number
//                                   after "[[fake:tokens=N]]" in the last user text;
//                                   "[[fake:count_status=NNN]]" answers that HTTP status
//                                   with an api_error body instead. A key other than the
//                                   expected one gets 401 authentication_error everywhere.
//   POST /v1/messages               a streamed reply. The last user text picks it:
//        [[fake:529]]               529 overloaded_error, nothing streamed
//        [[fake:500]]               500 api_error
//        [[fake:tool=NAME]]         one tool_use block calling NAME with {"q":"x"}
//        [[fake:call=NAME:B64]]     one tool_use block calling NAME with the JSON that
//                                   B64 (base64url) decodes to
//        [[fake:max_tokens]]        text cut off with stop_reason "max_tokens"
//        [[fake:drop]]              the connection closes part-way through
//        [[fake:status=NNN]]        that HTTP status with an api_error body, nothing streamed
//        [[fake:sse_error]]         message_start, then an SSE "error" event (overloaded_error)
//        [[fake:stop=REASON]]       "Fake answer." then stop_reason REASON (e.g. pause_turn)
//        [[fake:model=ID]]          message_start names model ID instead of claude-sonnet-5-5
//        [[fake:tool_cut]]          a tool_use block, then stop_reason "max_tokens"
//        [[fake:stall=MS]]          "Fake " then MS milliseconds of silence, then the rest
//        [[fake:always_tool=NAME]]  in ANY user text: a tool_use every round, never words
//        anything else              "Fake answer." then end_turn (so a tool_result
//                                   with no text after it gets words)
//   A request with output_config.format of type json_schema (a quiz grade) answers,
//   in one text block, a grade of that schema's shape: all five marks when its
//   properties include mechanism, else evidence, alternative and calibration. The
//   markers above still apply; these change the grade:
//        [[fake:bad_grade]]         text that isn't JSON
//        [[fake:lesson_figure]]     a lesson with a figure in it (not keepable)
//        [[fake:grade_marks=ABCDE]] the marks, five digits 0-2 in mark order
//   GET  /__requests                what was recorded, oldest first
//   POST /__reset                   forgets them
//
// Run on its own with `node tests/e2e/mock-anthropic.mjs [port]` (default 54401),
// or import startFakeAnthropic() and listen on port 0.

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const MODEL = "claude-sonnet-5-5";

/** The text of the LAST user message only: after a tool_result with no text, the fake answers in words. */
function lastUserText(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const m = msgs.at(-1);
  if (m?.role !== "user") return "";
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) return m.content.filter((b) => b?.type === "text").map((b) => b.text).join("\n");
  return "";
}

/** Every user text in the request: [[fake:always_tool=NAME]] anywhere keeps asking for a tool, every round. */
function allUserText(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  return msgs
    .filter((m) => m?.role === "user")
    .flatMap((m) => (typeof m.content === "string" ? [m.content] : Array.isArray(m.content) ? m.content.filter((b) => b?.type === "text").map((b) => b.text) : []))
    .join("\n");
}

let toolSeq = 0;

const sse = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

async function streamReply(res, scenario, inputTokens) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_fake" });
  const usage = { input_tokens: inputTokens, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  res.write(
    sse("message_start", {
      message: { id: "msg_fake", type: "message", role: "assistant", model: scenario.model ?? MODEL, content: [], stop_reason: null, stop_sequence: null, usage },
    }),
  );
  if (scenario.sseError) {
    res.end(`event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "fake overloaded" } })}\n\n`);
    return;
  }
  if (scenario.tool) {
    toolSeq += 1;
    res.write(sse("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_fake${toolSeq}`, name: scenario.tool, input: {} } }));
    res.write(sse("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: scenario.toolInput ?? '{"q":"x"}' } }));
    res.write(sse("content_block_stop", { index: 0 }));
    res.write(sse("message_delta", { delta: { stop_reason: scenario.toolCut ? "max_tokens" : "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }));
    res.end(sse("message_stop", {}));
    return;
  }
  res.write(sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
  if (scenario.text !== undefined) {
    if (scenario.stallMs) await new Promise((r) => setTimeout(r, scenario.stallMs));
    if (res.destroyed) return;
    res.write(sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: scenario.text } }));
    res.write(sse("content_block_stop", { index: 0 }));
    res.write(sse("message_delta", { delta: { stop_reason: scenario.stop ?? (scenario.maxTokens ? "max_tokens" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 300 } }));
    res.end(sse("message_stop", {}));
    return;
  }
  res.write(sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Fake " } }));
  if (scenario.drop) {
    res.socket?.destroy();
    return;
  }
  if (scenario.stallMs) await new Promise((r) => setTimeout(r, scenario.stallMs));
  if (res.destroyed) return;
  res.write(sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "answer." } }));
  res.write(sse("content_block_stop", { index: 0 }));
  const stop = scenario.stop ?? (scenario.maxTokens ? "max_tokens" : "end_turn");
  res.write(sse("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } }));
  res.end(sse("message_stop", {}));
}

const MARK_KEYS = ["mechanism", "direction", "evidence", "alternative", "calibration"];
const MARK_REASONS = {
  mechanism: "You named the stored cause and how it reached the prices that moved.",
  direction: "The cause you gave pushes the prices the way the record shows.",
  evidence: "You mentioned the release but didn't use it to support the cause.",
  alternative: "You named nothing that would prove the answer wrong.",
  calibration: "Your confidence was a little high for how well the answer matched.",
};

/** A grade of the requested schema's shape, as the model would return it under structured output. */
function fakeGrade(body, text) {
  if (text.includes("[[fake:bad_grade]]")) return "Not a grade.";
  const props = body?.output_config?.format?.schema?.properties ?? {};
  const marks = /\[\[fake:grade_marks=([0-2]{5})\]\]/.exec(text)?.[1] ?? "22101";
  const out = {};
  MARK_KEYS.forEach((k, i) => {
    if (k in props) out[k] = { score: Number(marks[i]), reason: MARK_REASONS[k] };
  });
  out.lesson = text.includes("[[fake:lesson_figure]]")
    ? "Check whether a 2% surprise is large for that release before calling it the cause."
    : "Before naming a cause, check it against the release and name what would prove it wrong.";
  return JSON.stringify(out);
}

function sendError(res, status, type) {
  res.writeHead(status, { "content-type": "application/json", "request-id": "req_fake" });
  res.end(JSON.stringify({ type: "error", error: { type, message: `fake ${type}` } }));
}

/**
 * @typedef {{ method: string | undefined, path: string, body: any, keyOk: boolean, xApiKey: boolean,
 *   version: string | string[] | null, headerNames: string[], headerValues: string[], userAgent: string | null }} FakeRequest
 */

/**
 * Starts the stand-in.
 * @param {number} [port]
 * @param {string} [expectedKey]
 * @returns {Promise<{ url: string, requests: FakeRequest[], reset: () => void, close: () => Promise<unknown> }>}
 */
export function startFakeAnthropic(port = 0, expectedKey = "fake-key") {
  /** @type {FakeRequest[]} */
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && path === "/__requests") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(requests));
        return;
      }
      if (req.method === "POST" && path === "/__reset") {
        requests.length = 0;
        res.writeHead(204).end();
        return;
      }
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      requests.push({
        method: req.method,
        path,
        body,
        keyOk: req.headers.authorization === `Bearer ${expectedKey}`,
        xApiKey: req.headers["x-api-key"] != null,
        version: req.headers["anthropic-version"] ?? null,
        headerNames: Object.keys(req.headers).sort(),
        headerValues: Object.entries(req.headers).filter(([k]) => k !== "authorization").map(([, v]) => String(v)),
        userAgent: req.headers["user-agent"] ?? null,
      });
      if (req.method !== "POST" || body == null) return sendError(res, 400, "invalid_request_error");
      if (req.headers.authorization !== `Bearer ${expectedKey}`) return sendError(res, 401, "authentication_error");
      const text = lastUserText(body);
      if (path === "/v1/messages/count_tokens") {
        const countStatus = /\[\[fake:count_status=(\d{3})\]\]/.exec(text)?.[1];
        if (countStatus) return sendError(res, Number(countStatus), "api_error");
        const m = /\[\[fake:tokens=(\d+)\]\]/.exec(text);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: m ? Number(m[1]) : Math.ceil(raw.length / 4) }));
        return;
      }
      if (path !== "/v1/messages") return sendError(res, 404, "not_found_error");
      if (text.includes("[[fake:529]]")) return sendError(res, 529, "overloaded_error");
      if (text.includes("[[fake:500]]")) return sendError(res, 500, "api_error");
      const status = /\[\[fake:status=(\d{3})\]\]/.exec(text)?.[1];
      if (status) return sendError(res, Number(status), "api_error");
      const toolCut = text.includes("[[fake:tool_cut]]");
      const call = /\[\[fake:call=([a-z_]{1,40}):([A-Za-z0-9_-]{1,4000})\]\]/.exec(text);
      const tool =
        (toolCut ? "read_day" : undefined) ??
        call?.[1] ??
        /\[\[fake:tool=([a-z_]{1,40})\]\]/.exec(text)?.[1] ??
        /\[\[fake:always_tool=([a-z_]{1,40})\]\]/.exec(allUserText(body))?.[1];
      const stall = /\[\[fake:stall=(\d{1,6})\]\]/.exec(text)?.[1];
      void streamReply(
        res,
        {
          tool,
          toolInput: call ? Buffer.from(call[2], "base64url").toString("utf8") : undefined,
          toolCut,
          maxTokens: text.includes("[[fake:max_tokens]]"),
          drop: text.includes("[[fake:drop]]"),
          stallMs: stall ? Number(stall) : 0,
          sseError: text.includes("[[fake:sse_error]]"),
          stop: /\[\[fake:stop=([a-z_]{1,24})\]\]/.exec(text)?.[1],
          model: /\[\[fake:model=([a-z0-9-]{1,40})\]\]/.exec(text)?.[1],
          text: body?.output_config?.format?.type === "json_schema" ? fakeGrade(body, text) : undefined,
        },
        Math.ceil(raw.length / 4),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      const p = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        url: `http://127.0.0.1:${p}`,
        requests,
        reset: () => {
          requests.length = 0;
        },
        close: () => new Promise((r) => server.close(() => r(undefined))),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.argv[2] ?? 54401);
  startFakeAnthropic(port, process.env.TUTOR_FAKE_KEY ?? "fake-key").then(({ url }) => {
    console.log(`fake Anthropic on ${url}`);
  });
}
