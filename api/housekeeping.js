/* Housekeeping status for rooms/beds: Clean, Dirty, Occupied, Maintenance.
   Separate table and endpoint — booking, rates and payment logic are untouched. */
const { getPool } = require("../lib/booking-store");
const { getAdminKey } = require("../lib/paypal");

const STATUSES = new Set(["clean", "dirty", "occupied", "maintenance"]);
const UNIT_KEY = /^(hall|fourBed|eightBed|cooler|ac|twoBhk)-[0-9]{1,2}$/;

async function ensureTable(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS awara_housekeeping (
    unit_key text PRIMARY KEY,
    status text NOT NULL DEFAULT 'clean' CHECK (status IN ('clean','dirty','occupied','maintenance')),
    note text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!getAdminKey(req)) return res.status(401).json({ error: "Awara staff sign-in required." });
  const db = getPool();
  try {
    await ensureTable(db);
    if (req.method === "GET") {
      const result = await db.query(
        "SELECT unit_key, status, note, updated_at FROM awara_housekeeping ORDER BY unit_key"
      );
      return res.status(200).json({ units: result.rows });
    }
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const unitKey = String(body.unit_key || "");
      const status = String(body.status || "");
      const note = String(body.note || "").slice(0, 200);
      if (!UNIT_KEY.test(unitKey) || !STATUSES.has(status)) {
        return res.status(400).json({ error: "Choose a valid room/bed and status." });
      }
      const result = await db.query(
        `INSERT INTO awara_housekeeping (unit_key, status, note, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (unit_key) DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, updated_at = now()
         RETURNING unit_key, status, note, updated_at`,
        [unitKey, status, note]
      );
      return res.status(200).json({ unit: result.rows[0] });
    }
    return res.status(405).json({ error: "Method not allowed." });
  } catch (error) {
    console.error("[housekeeping]", error && error.message ? error.message : "database error");
    return res.status(500).json({ error: "Housekeeping status could not be saved. Please retry." });
  }
};
