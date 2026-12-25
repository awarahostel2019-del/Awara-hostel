const crypto = require("crypto");
const { Pool } = require("@neondatabase/serverless");

// Staff key reset: the new key is stored only as a scrypt hash in the
// database (awara_staff_auth). Login checks the database key first and
// then the PAYPAL_ADMIN_KEY env var, so the old env key keeps working
// until the owner rotates/removes it in Vercel. Reset tokens are stored
// only as SHA-256 hashes, expire in 30 minutes and work exactly once.
const RESET_EMAIL = process.env.STAFF_RESET_EMAIL || "awarahostel2019@gmail.com";
const RESET_TTL_MINUTES = 30;
const RESET_COOLDOWN_SECONDS = 120;

let pool;
let schemaReady;

function getPool() {
  if (!process.env.DATABASE_URL) throw new Error("Staff auth database is not configured.");
  if (!pool) pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  return pool;
}

async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await getPool().query(`CREATE TABLE IF NOT EXISTS awara_staff_auth (
        id integer PRIMARY KEY CHECK (id = 1),
        key_hash text,
        reset_token_hash text,
        reset_expires_at timestamptz,
        reset_requested_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await getPool().query("INSERT INTO awara_staff_auth (id) VALUES (1) ON CONFLICT (id) DO NOTHING");
    })().catch((error) => { schemaReady = undefined; throw error; });
  }
  return schemaReady;
}

function hashKey(key) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(key), salt, 64);
  return `scrypt:${salt.toString("base64")}:${derived.toString("base64")}`;
}

function verifyKeyHash(key, stored) {
  try {
    const [scheme, saltB64, hashB64] = String(stored || "").split(":");
    if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
    const expected = Buffer.from(hashB64, "base64");
    const actual = crypto.scryptSync(String(key), Buffer.from(saltB64, "base64"), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// True when the candidate matches the database key (checked first) or the
// PAYPAL_ADMIN_KEY env fallback. A database error never locks staff out of
// the env key.
async function verifyStaffKey(candidate) {
  const key = String(candidate || "");
  if (!key) return false;
  try {
    await ensureSchema();
    const result = await getPool().query("SELECT key_hash FROM awara_staff_auth WHERE id = 1");
    const stored = result.rows[0] && result.rows[0].key_hash;
    if (stored && verifyKeyHash(key, stored)) return true;
  } catch (error) {
    console.error("Staff key database check failed", error && error.message);
  }
  return safeEqual(key, process.env.PAYPAL_ADMIN_KEY || "");
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

// Returns { token } for a fresh reset link, or { throttled: true } when a
// link was already requested inside the cooldown window.
async function createResetToken() {
  await ensureSchema();
  const token = crypto.randomBytes(32).toString("base64url");
  const result = await getPool().query(
    `UPDATE awara_staff_auth
       SET reset_token_hash = $1,
           reset_expires_at = now() + ($2 || ' minutes')::interval,
           reset_requested_at = now(),
           updated_at = now()
     WHERE id = 1
       AND (reset_requested_at IS NULL OR reset_requested_at < now() - ($3 || ' seconds')::interval)
     RETURNING id`,
    [tokenHash(token), String(RESET_TTL_MINUTES), String(RESET_COOLDOWN_SECONDS)],
  );
  if (!result.rows.length) return { throttled: true };
  return { token };
}

// Atomically consumes the token (single use, expiry enforced in SQL) and
// stores the new key as a scrypt hash. Returns true on success.
async function consumeResetToken(token, newKey) {
  const key = String(newKey || "");
  if (!token || key.length < 8 || key.length > 128) return false;
  await ensureSchema();
  const result = await getPool().query(
    `UPDATE awara_staff_auth
       SET key_hash = $1, reset_token_hash = NULL, reset_expires_at = NULL, updated_at = now()
     WHERE id = 1 AND reset_token_hash = $2 AND reset_expires_at > now()
     RETURNING id`,
    [hashKey(key), tokenHash(token)],
  );
  return result.rows.length > 0;
}

module.exports = { RESET_EMAIL, RESET_TTL_MINUTES, verifyStaffKey, createResetToken, consumeResetToken };
