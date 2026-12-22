const { ensureSchema, getPool } = require("../lib/booking-store");
const { sendGuestEmail } = require("../lib/booking-receipt");
const { unsubscribeToken, siteOrigin } = require("../lib/guest-profiles");
// Owner can edit this birthday offer text in one place.
const BIRTHDAY_OFFER_TEXT = "As a small birthday gift from us, enjoy 10% off your next stay at Awara Hostels. Just show this email at check-in.";
const googleAutoReply = require("../lib/google-auto-reply");
module.exports = async function handler(req, res) { if (req.query && req.query.task === "auto-reply") return googleAutoReply(req, res);
  const secret = process.env.CRON_SECRET; if (secret && req.headers.authorization !== "Bearer " + secret) return res.status(401).json({ error: "Unauthorized" });
  const db = await getPool(); await ensureSchema(db);
  const result = await db.query("SELECT * FROM awara_guests WHERE date_of_birth IS NOT NULL AND email IS NOT NULL AND email <> '' AND promo_opt_in = true AND EXTRACT(MONTH FROM date_of_birth) = EXTRACT(MONTH FROM (now() AT TIME ZONE 'Asia/Kolkata')) AND LEAST(EXTRACT(DAY FROM date_of_birth)::int, 28) = LEAST(EXTRACT(DAY FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int, 28) AND (birthday_wished_year IS NULL OR birthday_wished_year < EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int)");
  const year = new Date(Date.now() + 19800000).getUTCFullYear(); let sent = 0; let failed = 0;
  for (const guest of result.rows) { const link = siteOrigin(req) + "/api/admin-bookings?action=unsubscribe&phone=" + encodeURIComponent(guest.phone) + "&token=" + unsubscribeToken(guest.phone); const text = "Hi " + (guest.name || "there") + ",\n\nHappy Birthday from Awara Hostels! We hope your day is wonderful.\n\n" + BIRTHDAY_OFFER_TEXT + "\n\nWith warm wishes,\nTeam Awara Hostels\n\nTo stop promotion emails, unsubscribe here: " + link; try { const outcome = await sendGuestEmail({ to: guest.email, subject: "Happy Birthday from Awara Hostels", text }); if (outcome.sent) { sent += 1; await db.query("UPDATE awara_guests SET birthday_wished_year = $1 WHERE phone = $2", [year, guest.phone]); } else failed += 1; } catch (error) { failed += 1; } }
  return res.status(200).json({ ok: true, sent, failed, total: result.rows.length });
};
