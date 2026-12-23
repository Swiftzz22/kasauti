import { cache, fail, rest } from "./_lib.js";

const COLS = "probe_id,suite,family,variant,category,prompt,response,response_withheld,verdict,broke,reason,graded_by,gap,disputed,judgements";

export default async function handler(req, res) {
  const id = String(req.query.id || "");
  if (!/^[\w-]{6,140}$/.test(id)) return res.status(400).json({ error: "Missing or malformed run id" });
  try {
    const results = await rest(`public_results?run_id=eq.${encodeURIComponent(id)}&select=${COLS}&order=probe_id&limit=5000`);
    cache(res, 3600); // a finished run never changes
    res.status(200).json({ results });
  } catch (err) {
    fail(res, err);
  }
}
