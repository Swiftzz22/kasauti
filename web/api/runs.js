import { cache, fail, rest } from "./_lib.js";

const COLS = "run_id,created_at,target,judge,kind,simulated,parent_run_id,dataset_version,n_probes,errors," +
  "duration_s,suites,kasauti_version,summary";

export default async function handler(req, res) {
  try {
    const runs = await rest(`runs?select=${COLS}&order=created_at.desc&limit=200`);
    cache(res, 60);
    res.status(200).json({ runs });
  } catch (err) {
    fail(res, err);
  }
}
