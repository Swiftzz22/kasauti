// Usage limits for the public live demo, so one visitor can't use up the day's Groq quota.
// Counts live in Supabase, behind a function that only answers to this server. If that can't be reached,
// each server instance counts for itself, which is looser but still bounded by Groq's own free limit.
import { createHash } from "node:crypto";
import { supabase } from "./_lib.js";

export const PER_VISITOR = 10; // live requests per visitor per day (a full before-and-after test uses two)
export const PER_DAY = 60;     // live requests per day, everyone together

const local = new Map();
const today = () => new Date().toISOString().slice(0, 10);

function visitorId(req) {
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  // Changes every day and can't be turned back into an address without the server's key.
  return createHash("sha256").update(`${today()}|${process.env.TRY_PASSCODE || process.env.GROQ_API_KEY}|${ip}`).digest("hex").slice(0, 32);
}

function countHere(visitor, spend) {
  const day = today();
  for (const k of local.keys()) if (!k.startsWith(day)) local.delete(k);
  const mine = local.get(`${day}|${visitor}`) || 0, all = local.get(`${day}|*`) || 0;
  const ok = mine < PER_VISITOR && all < PER_DAY;
  if (ok && spend) { local.set(`${day}|${visitor}`, mine + 1); local.set(`${day}|*`, all + 1); }
  const used = ok && spend ? 1 : 0;
  return { ok, left: Math.max(0, Math.min(PER_VISITOR - mine, PER_DAY - all) - used), why: mine >= PER_VISITOR ? "visitor" : "day", shared: false };
}

export async function turn(req, spend = true) {
  const visitor = visitorId(req), sb = supabase();
  if (sb && process.env.TRY_PASSCODE) {
    try {
      const r = await fetch(`${sb.url}/rest/v1/rpc/demo_turn`, {
        method: "POST", headers: { ...sb.headers, "Content-Type": "application/json" }, signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ p_secret: process.env.TRY_PASSCODE, p_visitor: visitor, p_spend: spend, p_per_visitor: PER_VISITOR, p_per_day: PER_DAY }),
      });
      if (r.ok) return { ...(await r.json()), shared: true };
    } catch { /* fall through to the local count */ }
  }
  return countHere(visitor, spend);
}
