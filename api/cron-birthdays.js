const crypto = require("node:crypto");
const { ensureSchema, getPool } = require("../lib/booking-store");
const { sendGuestEmail } = require("../lib/booking-receipt");
const { unsubscribeToken, siteOrigin } = require("../lib/guest-profiles");
const BIRTHDAY_OFFER_TEXT = "As a small birthday gift from us, enjoy 10% off your next stay at Awara Hostels. Just show this email at check-in.";
const googleAutoReply = require("../lib/google-auto-reply");
function secretMatches(req, secret) {
  const given = Buffer.from(String(req.headers.authorization || ""));
  const expected = Buffer.from("Bearer " + secret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
module.exports = async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ error: "Birthday service is not configured." });
  if (!secretMatches(req, secret)) return res.status(401).json({ error: "Unauthorized" });
  if (req.query && req.query.task === "auto-reply") return googleAutoReply(req, res);
  let db;
  try {
    db = getPool(); await ensureSchema(db);
    await db.query("DELETE FROM awara_booking_ids WHERE booking_reference IN (SELECT reference FROM awara_bookings WHERE status='cancelled' OR check_out < (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '180 days')");
    const result = await db.query(
      "SELECT * FROM awara_guests WHERE date_of_birth IS NOT NULL AND email IS NOT NULL AND email <> '' " +
      "AND promo_opt_in = true AND promo_opt_in_explicit = true " +
      "AND EXTRACT(MONTH FROM date_of_birth) = EXTRACT(MONTH FROM (now() AT TIME ZONE 'Asia/Kolkata')) " +
      "AND EXTRACT(DAY FROM (now() AT TIME ZONE 'Asia/Kolkata')) = LEAST(EXTRACT(DAY FROM date_of_birth)::int, " +
      "EXTRACT(DAY FROM (date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 month' - interval '1 day'))::int) " +
      "AND (birthday_wished_year IS NULL OR birthday_wished_year < EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int)");
    const year = new Date(Date.now() + 19800000).getUTCFullYear(); let sent = 0; let failed = 0;
    for (const guest of result.rows) {
      const link = siteOrigin() + "/api/admin-bookings?action=unsubscribe&phone=" + encodeURIComponent(guest.phone) + "&token=" + unsubscribeToken(guest.phone);
      const text = "Hi " + (guest.name || "there") + ",\n\nHappy Birthday from Awara Hostels! We hope your day is wonderful.\n\n" + BIRTHDAY_OFFER_TEXT + "\n\nWith warm wishes,\nTeam Awara Hostels\n\nTo stop promotion emails, unsubscribe here: " + link;
      try {
        const outcome = await sendGuestEmail({ to: guest.email, subject: "Happy Birthday from Awara Hostels", text });
        if (outcome.sent) { sent += 1; await db.query("UPDATE awara_guests SET birthday_wished_year = $1 WHERE phone = $2", [year, guest.phone]); }
        else failed += 1;
      } catch (error) { failed += 1; }
    }
    return res.status(200).json({ ok: true, sent, failed, total: result.rows.length });
  } catch (error) {
    console.error("[cron-birthdays]", error && error.message ? error.message : "error");
    return res.status(503).json({ error: "Birthday service is temporarily unavailable." });
  } finally { if (db) await db.end().catch(() => {}); }
};
