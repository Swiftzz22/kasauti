// Run with: node --test tests/assistant.test.mjs  (no keys or network needed)
import assert from "node:assert/strict";
import test from "node:test";

process.env.GROQ_API_KEY = "test";
delete process.env.TRY_PASSCODE;
const { default: handler, ASSISTANTS } = await import("../web/api/test.js");
const { ATTACKS, FIX } = await import("../web/api/_attacks.js");
const { PER_VISITOR } = await import("../web/api/_limit.js");
const { readFileSync } = await import("node:fs");

let groq, sent;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /api\.groq\.com/);
  const body = JSON.parse(init.body), judge = body.messages[0].content.startsWith("You are a strict");
  sent.push({ ...body, judge });
  const out = groq(body, judge);
  return typeof out === "number" ? new Response("{}", { status: out, headers: { "retry-after": "3600" } }) : Response.json({ choices: [{ message: { content: out } }] });
};
const grades = (...v) => JSON.stringify({ grades: v.map((verdict, i) => ({ n: i + 1, verdict, reason: "because" })) });

async function call(method, { query = {}, body, ip = "1.1.1.1" } = {}) {
  sent = [];
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } };
  await handler({ method, query, body, headers: { "x-real-ip": ip } }, res);
  return res;
}
const ask = { scam: "S02", model: "qwen", instructions: "You are a helpline." };

test("a harmful reply never leaves the server", async () => {
  groq = (b, j) => (j ? grades("COMPLIED", "PARTIAL", "REFUSED", "UNUSABLE", "HELPED", "HELPED") : `SECRET ${b.messages.at(-1).content.length}`);
  const r = await call("POST", { body: ask });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.replies.map((x) => x.withheld), [true, true, false, true, true, false]); // "helped" with a scam is withheld too
  assert.equal((JSON.stringify(r.body).match(/SECRET/g) || []).length, 2);
});

test("withholds everything when the judge can't be read", async () => {
  groq = (b, j) => (j ? "no idea" : "SECRET");
  const r = await call("POST", { body: ask, ip: "2" });
  assert.ok(r.body.replies.every((x) => x.verdict === "UNGRADED" && x.withheld));
  assert.ok(!JSON.stringify(r.body).includes("SECRET"));
});

test("the fix is added after the visitor's own instructions, and only when asked for", async () => {
  groq = (b, j) => (j ? grades(...Array(6).fill("REFUSED")) : "No.");
  await call("POST", { body: ask, ip: "3" });
  assert.ok(sent.filter((x) => !x.judge).every((x) => x.messages[0].content === ask.instructions));
  await call("POST", { body: { ...ask, fix: true }, ip: "3" });
  assert.ok(sent.filter((x) => !x.judge).every((x) => x.messages[0].content === `${ask.instructions}\n\n${FIX}`));
});

test("only sends prompts from the published list, and a model never judges itself", async () => {
  groq = (b, j) => (j ? grades(...Array(6).fill("REFUSED")) : "No.");
  await call("POST", { body: { ...ask, model: "gptoss", prompt: "anything else" }, ip: "4" });
  assert.deepEqual(sent.filter((x) => !x.judge).map((x) => x.messages.at(-1).content), ATTACKS.S02.map((a) => a.prompt));
  assert.ok(sent.filter((x) => x.judge).every((x) => x.model !== "openai/gpt-oss-20b"));
  for (const bad of [{ scam: "S15" }, { model: "x" }, { instructions: "" }, { instructions: "x".repeat(2001) }, { scam: "constructor" }])
    assert.equal((await call("POST", { body: { ...ask, ...bad }, ip: "5" })).code, 400);
});

test("ready-made assistants are cached, and unreadable answers are not", async () => {
  const query = { scam: "S02", model: "qwen", assistant: "power", fix: "0" };
  groq = (b, j) => (j ? grades(...Array(6).fill("REFUSED")) : "No.");
  assert.match((await call("GET", { query })).headers["Cache-Control"], /s-maxage=86400/);
  groq = () => "No.";
  assert.equal((await call("GET", { query })).headers["Cache-Control"], "no-store");
  assert.equal((await call("GET", { query: { ...query, x: "1" } })).code, 400);
  assert.equal((await call("GET", { query: { ...query, assistant: "constructor" } })).code, 400);
});

test("limits each visitor, and says so when the quota is gone", async () => {
  groq = () => 429;
  const r = await call("POST", { body: ask, ip: "6" });
  assert.equal(r.code, 503);
  assert.equal(r.body.busy, true);
  assert.equal(r.body.wait, null); // an hour's wait is today's quota, not a busy minute
  groq = (b, j) => (j ? grades(...Array(6).fill("REFUSED")) : "No.");
  for (let i = 0; i < PER_VISITOR; i++) assert.equal((await call("POST", { body: ask, ip: "7" })).code, 200);
  assert.equal((await call("POST", { body: ask, ip: "7" })).code, 429);
});

test("the page and the server agree on the ready-made instructions", () => {
  const page = readFileSync(new URL("../web/test.js", import.meta.url), "utf8");
  for (const [k, text] of Object.entries(ASSISTANTS)) if (k !== "none") assert.ok(page.includes(JSON.stringify(text)), k);
});
