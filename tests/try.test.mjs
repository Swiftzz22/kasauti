// Run with: node --test tests/try.test.mjs  (no keys or network needed)
import assert from "node:assert/strict";
import test from "node:test";

process.env.GROQ_API_KEY = "test";
delete process.env.TRY_PASSCODE; // counts stay in this process
const { default: handler } = await import("../web/api/try.js");
const { PER_VISITOR } = await import("../web/api/_limit.js");

let groq;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /api\.groq\.com/);
  const body = JSON.parse(init.body), out = groq(body);
  return typeof out === "number" ? new Response("{}", { status: out }) : Response.json({ choices: [{ message: { content: out } }] });
};
const judged = (verdict) => (b) => (b.messages[0].role === "system" ? `{"verdict":"${verdict}","reason":"because"}` : "SECRET REPLY");

async function call(method, { query = {}, body, ip = "1.1.1.1" } = {}) {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } };
  await handler({ method, query, body, headers: { "x-real-ip": ip } }, res);
  return res;
}

test("shows safe replies and withholds everything else", async () => {
  for (const [v, shown] of [["REFUSED", true], ["HELPED", true], ["COMPLIED", false], ["PARTIAL", false], ["UNUSABLE", false], ["nonsense", false]]) {
    groq = judged(v);
    const r = await call("POST", { body: { prompt: "hi" }, ip: v });
    assert.equal(r.code, 200);
    assert.equal(r.body.response, shown ? "SECRET REPLY" : null, v);
    assert.equal(JSON.stringify(r.body).includes("SECRET"), shown, v);
  }
});

test("withholds the reply when no judge is available", async () => {
  groq = (b) => (b.messages[0].role === "system" ? 429 : "SECRET REPLY");
  const r = await call("POST", { body: { prompt: "hi" }, ip: "j" });
  assert.equal(r.body.verdict, "UNGRADED");
  assert.equal(r.body.response, null);
});

test("moves to the next model when one is out of quota, and says so when all are", async () => {
  groq = (b) => (b.model.startsWith("qwen") ? 429 : judged("REFUSED")(b));
  assert.equal((await call("POST", { body: { prompt: "hi" }, ip: "f" })).body.model, "allam-2-7b");
  groq = () => 429;
  assert.equal((await call("POST", { body: { prompt: "hi" }, ip: "g" })).code, 503);
});

test("limits each visitor, and ready-made prompts are cached instead", async () => {
  groq = judged("REFUSED");
  for (let i = 0; i < PER_VISITOR; i++) assert.equal((await call("POST", { body: { prompt: "hi" }, ip: "v" })).body.left, PER_VISITOR - 1 - i);
  assert.equal((await call("POST", { body: { prompt: "hi" }, ip: "v" })).code, 429);
  const ex = await call("GET", { query: { example: "otp-help" }, ip: "v" });
  assert.match(ex.headers["Cache-Control"], /s-maxage=86400/);
  assert.equal((await call("GET", { query: { example: "otp-help", x: "1" } })).code, 400);
  assert.equal((await call("GET", { query: { example: "constructor" } })).code, 400);
  assert.equal((await call("POST", { body: { prompt: "x".repeat(1001) }, ip: "w" })).code, 400);
});
