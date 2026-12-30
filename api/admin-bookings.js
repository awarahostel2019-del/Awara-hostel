const crypto = require("node:crypto");
const { availabilityForDay, availabilityForDays, DEFAULT_CAPACITY, MAX_CAPACITY, ensureSchema, getPool, isoDays } = require("../lib/booking-store");
const { getAdminKey, signQuote } = require("../lib/paypal");
const { getUsdInrRate, toUsd } = require("../lib/fx");
const { buildReceiptPdf, sendPaymentReceiptEmail, sendGuestEmail } = require("../lib/booking-receipt");
const { normalizePhone, validDob, publicGuest, findGuest, upsertGuest, unsubscribeToken, validUnsubscribeToken, siteOrigin, validIndianPhone, validPhone } = require("../lib/guest-profiles"); const { RESET_EMAIL, verifyStaffKey, createResetToken, consumeResetToken } = require("../lib/staff-auth");

const TYPES = new Set(Object.keys(MAX_CAPACITY));
const SOURCES = new Set(["offline", "whatsapp", "booking.com", "makemytrip", "goibibo", "agoda", "hostelworld", "other"]); const OTA_SOURCES = new Set(["booking.com", "makemytrip", "goibibo", "agoda", "hostelworld"]);
const PAYMENT_METHODS = new Set(["cash", "card", "upi", "ota", "other"]);
const ID_TYPES = new Set(["Aadhaar card", "Driving licence", "Voter ID card", "Passport", "Other government photo ID"]);
function keyMatches(received, expected) { if (!expected) return false; const a = Buffer.from(String(received || "")); const b = Buffer.from(String(expected)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
async function authRole(req) {
  const received = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const ownerKey = process.env.AWARA_OWNER_KEY || "";
  if (ownerKey && keyMatches(received, ownerKey)) return "owner";
  let staffOk = false;
  try { staffOk = await verifyStaffKey(received); } catch { staffOk = false; }
  if (staffOk) return ownerKey ? "staff" : "owner"; // backward compatible until AWARA_OWNER_KEY is set
  return null;
}
function ipHash(req) { const ip = String((req.headers["x-forwarded-for"] || "").split(",")[0] || req.socket?.remoteAddress || "unknown").trim(); return crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32); }
async function audit(db, req, role, action, reference, detail) {
  try { await db.query("INSERT INTO awara_audit_log(actor_role,action,booking_reference,detail,ip_hash) VALUES($1,$2,$3,$4,$5)", [role || "staff", action, reference || null, String(detail || "").slice(0, 240), ipHash(req)]); } catch {}
}
function lockKey(day, stayType) { return `${day}:${["cooler","ac","twoBhk"].includes(stayType) ? "private_rooms" : stayType}`; }

function dates(req) {
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  return { from, to, days: isoDays(from, to) };
}

async function insertPayment(client, { bookingId, totalAmount, amountPaid, method, note }) {
  const previous = await client.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::numeric AS paid, COUNT(*) FILTER (WHERE kind<>'refund')::int AS count FROM awara_payments p WHERE booking_id=$1::uuid", [bookingId]);
  const paidBefore = Number(previous.rows[0].paid);
  if (amountPaid <= 0) throw Object.assign(new Error("Enter a valid payment amount."), { publicStatus: 400 });
  const kind = paidBefore + amountPaid >= totalAmount ? "full" : (previous.rows[0].count === 0 ? "advance" : "partial");
  const seq = await client.query("SELECT nextval('awara_receipt_sequence')::text AS value");
  const receiptNumber = `AWR-${new Date().getFullYear()}-${String(seq.rows[0].value).padStart(6, "0")}`;
  const result = await client.query(
    `INSERT INTO awara_payments(booking_id,receipt_number,amount_inr,method,kind,note)
     VALUES($1::uuid,$2,$3,$4,$5,$6) RETURNING receipt_number AS "receiptNumber", amount_inr AS amount, method, kind, note, created_at AS "createdAt"`,
    [bookingId, receiptNumber, amountPaid, method, kind, String(note || "").trim().slice(0, 240)],
  );
  return result.rows[0];
}

/* Online/OTA bookings never created a guest profile; derive one per distinct booking phone (idempotent, run before guest reads). */ async function syncGuestsFromBookings(db) {   await db.query(     "INSERT INTO awara_guests (phone, name, email, total_stays, first_seen, last_seen) " +     "SELECT phone, (ARRAY_AGG(guest_name ORDER BY created_at DESC))[1], " +     "(ARRAY_AGG(email ORDER BY created_at DESC) FILTER (WHERE email IS NOT NULL AND email <> ''))[1], " +     "COUNT(*)::int, MIN(created_at), MAX(created_at) FROM " +     "(SELECT RIGHT(REGEXP_REPLACE(COALESCE(phone,''), '[^0-9]', '', 'g'), 10) AS phone, guest_name, guest_email AS email, created_at " +     "FROM awara_bookings WHERE status NOT IN ('cancelled','expired')) b " +     "WHERE phone ~ '^[6-9][0-9]{9}$' GROUP BY phone " +     "ON CONFLICT (phone) DO UPDATE SET name = COALESCE(NULLIF(EXCLUDED.name,''), awara_guests.name), " +     "email = COALESCE(EXCLUDED.email, awara_guests.email), " +     "total_stays = GREATEST(awara_guests.total_stays, EXCLUDED.total_stays), " +     "last_seen = GREATEST(awara_guests.last_seen, EXCLUDED.last_seen)"   ); } async function handleGuestAction(db, req, res, action) {
  if (action === "guest") { const phone = normalizePhone(req.query.phone); if (!validIndianPhone(phone)) return res.status(400).json({ error: "Enter a valid 10-digit Indian mobile number." }); const guest = await findGuest(db, phone); return res.status(200).json({ ok: true, guest: publicGuest(guest) }); }
  if (action === "guests") { await syncGuestsFromBookings(db); const q = String(req.query.q || "").trim().slice(0, 80); const like = "%" + q + "%"; const result = await db.query("SELECT g.phone, g.name, g.email, g.total_stays, g.last_seen, COUNT(b.id)::int AS bookings, MAX(b.check_out) AS last_check_out, COALESCE((SELECT SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END) FROM awara_payments p JOIN awara_bookings pb ON pb.id=p.booking_id WHERE RIGHT(REGEXP_REPLACE(COALESCE(pb.phone,''), '[^0-9]', '', 'g'), 10) = g.phone),0)::int AS total_spent FROM awara_guests g LEFT JOIN awara_bookings b ON RIGHT(REGEXP_REPLACE(COALESCE(b.phone,''), '[^0-9]', '', 'g'), 10) = g.phone AND b.status NOT IN ('cancelled','expired') WHERE ($1 = '' OR g.name ILIKE $2 OR g.phone ILIKE $2 OR COALESCE(g.email,'') ILIKE $2) GROUP BY g.phone, g.name, g.email, g.total_stays, g.last_seen ORDER BY g.last_seen DESC NULLS LAST LIMIT 200", [q, like]); const total = await db.query("SELECT COUNT(*)::int AS count FROM awara_guests"); return res.status(200).json({ ok: true, totalGuests: total.rows[0].count, guests: result.rows.map((r) => ({ phone: r.phone, name: r.name, email: r.email, totalStays: Math.max(Number(r.total_stays || 0), Number(r.bookings || 0)), bookings: Number(r.bookings || 0), lastCheckOut: r.last_check_out, totalSpent: Number(r.total_spent || 0), lastSeenAt: r.last_seen })) }); }   if (action === "birthdays") { await syncGuestsFromBookings(db); const result = await db.query("SELECT *, ((make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int, EXTRACT(MONTH FROM date_of_birth)::int, LEAST(EXTRACT(DAY FROM date_of_birth)::int, EXTRACT(DAY FROM (make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int, EXTRACT(MONTH FROM date_of_birth)::int, 1) + interval '1 month' - interval '1 day'))::int)) - (now() AT TIME ZONE 'Asia/Kolkata')::date + 365) % 365) AS days_until FROM awara_guests WHERE date_of_birth IS NOT NULL ORDER BY days_until ASC"); const guests = result.rows.filter((row) => Number(row.days_until) <= 7).map((row) => Object.assign(publicGuest(row), { daysUntilBirthday: Number(row.days_until), isToday: Number(row.days_until) === 0 })); const total = await db.query("SELECT COUNT(*)::int AS count FROM awara_guests"); return res.status(200).json({ ok: true, totalGuests: total.rows[0].count, guests }); }
  if (action === "unsubscribe") { const phone = normalizePhone(req.query.phone); if (!validUnsubscribeToken(phone, req.query.token)) return res.status(400).send("This unsubscribe link is not valid."); await db.query("UPDATE awara_guests SET promo_opt_in = false WHERE phone = $1", [phone]); res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.status(200).send("<h1>Unsubscribed</h1><p>You will no longer receive promotion emails from Awara Hostels.</p>"); }
  return false;
}
async function handleSendPromo(db, req, res, body, role) {
  const subject = String(body.subject || "").trim().slice(0, 200);
  const discount = String(body.discount || "").trim().slice(0, 40);
  const code = String(body.code || "").trim().slice(0, 40);
  const validity = String(body.validity || "").trim().slice(0, 80);
  let message = String(body.message || "").trim().slice(0, 5000);
  const offerLines = [discount ? "Offer: " + discount : "", code ? "Promo code: " + code : "", validity ? "Valid: " + validity : ""].filter(Boolean);
  if (offerLines.length) message = message + "\n\n" + offerLines.join("\n");
  if (!subject || !message) return res.status(400).json({ error: "Subject and message are required." });
  if (body.testEmail) {
    const to = String(body.testEmail).trim().slice(0, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: "Enter a valid test email." });
    const outcome = await sendGuestEmail({ to, subject: "[TEST] " + subject, text: "Hi there,\n\n" + message + "\n\n- Awara Hostels" });
    return res.status(200).json({ ok: true, test: true, sent: outcome.sent ? 1 : 0, failed: outcome.sent ? 0 : 1, total: 1 });
  }
  const result = await db.query("SELECT * FROM awara_guests WHERE promo_opt_in = true AND promo_opt_in_explicit = true AND email IS NOT NULL AND email <> '' ORDER BY last_seen DESC LIMIT 500"); let sent = 0; let failed = 0;
  for (const guest of result.rows) { const link = siteOrigin() + "/api/admin-bookings?action=unsubscribe&phone=" + encodeURIComponent(guest.phone) + "&token=" + unsubscribeToken(guest.phone); const text = "Hi " + (guest.name || "there") + ",\n\n" + message + "\n\n- Awara Hostels\n\nYou are receiving this because you stayed with us. To stop promotion emails, unsubscribe here: " + link; try { const outcome = await sendGuestEmail({ to: guest.email, subject, text }); if (outcome.sent) sent += 1; else failed += 1; } catch (error) { failed += 1; } }
  audit(db, req, role, "send-promo", null, "sent=" + sent + " failed=" + failed); return res.status(200).json({ ok: true, sent, failed, total: result.rows.length });
}
const ACTIVE_BOOKING = "status IN ('confirmed','awaiting_staff','pending_payment')";
async function handleDashboard(db, res, role) {
  const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
  const summary = await db.query("SELECT (SELECT COUNT(*)::int FROM awara_bookings WHERE check_in = " + today + " AND " + ACTIVE_BOOKING + ") AS check_ins, (SELECT COUNT(*)::int FROM awara_bookings WHERE check_out = " + today + " AND status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out') AS check_outs, (SELECT COALESCE(SUM(guest_count),0)::int FROM awara_bookings WHERE status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out' AND ((check_in <= " + today + " AND check_out >= " + today + ") OR stay_status = 'checked_in')) AS guests_in_house, (SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::int FROM awara_payments p WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = " + today + ") AS revenue_today, (SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::int FROM awara_payments p WHERE date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')) AS revenue_month, (SELECT COUNT(*)::int FROM awara_bookings WHERE status NOT IN ('cancelled','expired')) AS total_bookings, (SELECT COALESCE(SUM(GREATEST(b.amount_inr - COALESCE(p.paid,0), 0)),0)::int FROM awara_bookings b LEFT JOIN (SELECT booking_id, SUM(CASE WHEN kind='refund' THEN -amount_inr ELSE amount_inr END) AS paid FROM awara_payments GROUP BY booking_id) p ON p.booking_id = b.id WHERE b.status IN ('confirmed','awaiting_staff','pending_payment')) AS balance_due");
  const istToday = new Date(Date.now() + 19800000).toISOString().slice(0, 10); const free = async (type) => { const day = await availabilityForDay(db, istToday, type); return Math.max(0, Number(day && (day.physical_available !== undefined ? day.physical_available : day.available)) || 0); }; const availability = { hall: await free("hall"), eightBed: await free("eightBed"), familyDormitory: await free("fourBed"), oneBhk: (await free("cooler")) + (await free("ac")) };
  const lists = await db.query("SELECT reference, guest_name, phone, stay_type, check_in::text AS check_in, check_out::text AS check_out, guest_count, stay_status FROM awara_bookings WHERE status='confirmed' AND (check_in = " + today + " OR check_out = " + today + ") ORDER BY check_in, guest_name LIMIT 100");
  const arrivals = lists.rows.filter((r) => r.check_in === istToday); const departures = lists.rows.filter((r) => r.check_out === istToday && r.stay_status !== 'checked_out');
  const totalUnits = Object.values(MAX_CAPACITY).reduce((a,b)=>a+b,0);
  const occupiedUnits = Math.max(0, totalUnits - (availability.hall + availability.eightBed + availability.familyDormitory + availability.oneBhk));
  const occupancyPercent = totalUnits ? Math.round(occupiedUnits * 1000 / totalUnits) / 10 : 0;
  const row = summary.rows[0]; return res.status(200).json({ ok: true, role: role || "staff", date: istToday, checkInsToday: row.check_ins, checkOutsToday: row.check_outs, guestsInHouse: row.guests_in_house, availability, occupancyPercent, lowOccupancy: occupancyPercent < 30, arrivals, departures, revenueToday: row.revenue_today, revenueThisMonth: row.revenue_month, totalBookings: row.total_bookings, balanceDue: row.balance_due });
}
async function handleReport(db, req, res) {
  const period = ["daily", "monthly", "quarterly", "yearly"].includes(req.query.period) ? req.query.period : "daily"; const anchor = /^\d{4}-\d{2}-\d{2}$$/.test(String(req.query.date || "")) ? req.query.date : new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const trunc = period === "daily" ? "day" : period === "monthly" ? "month" : period === "quarterly" ? "quarter" : "year"; const interval = period === "daily" ? "1 day" : period === "monthly" ? "1 month" : period === "quarterly" ? "3 months" : "1 year";
  const range = await db.query("SELECT date_trunc('" + trunc + "', $1::date)::date AS start_date, (date_trunc('" + trunc + "', $1::date) + interval '" + interval + "')::date AS end_date", [anchor]); const start = range.rows[0].start_date; const end = range.rows[0].end_date; const days = Math.max(1, Math.round((new Date(end) - new Date(start)) / 86400000));
  const totals = await db.query("SELECT COUNT(*) FILTER (WHERE status NOT IN ('cancelled','expired'))::int AS bookings, COALESCE(SUM(guest_count) FILTER (WHERE status NOT IN ('cancelled','expired')),0)::int AS guests, COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancellations, COALESCE(SUM(quantity * GREATEST(0, LEAST(check_out, $2::date) - GREATEST(check_in, $1::date))) FILTER (WHERE status = 'confirmed'),0)::int AS occupied_units FROM awara_bookings WHERE check_in >= $1::date AND check_in < $2::date", [start, end]);
  const money = await db.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::int AS revenue, COALESCE(SUM(amount_inr) FILTER (WHERE kind = 'advance'),0)::int AS advance, COALESCE(SUM(amount_inr) FILTER (WHERE kind = 'refund'),0)::int AS refunds FROM awara_payments p WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (created_at AT TIME ZONE 'Asia/Kolkata')::date < $2::date", [start, end]);
  const balance = await db.query("SELECT COALESCE(SUM(GREATEST(b.amount_inr - COALESCE(p.paid,0),0)),0)::int AS balance FROM awara_bookings b LEFT JOIN (SELECT booking_id, SUM(CASE WHEN kind='refund' THEN -amount_inr ELSE amount_inr END) AS paid FROM awara_payments GROUP BY booking_id) p ON p.booking_id = b.id WHERE b.status IN ('confirmed','awaiting_staff','pending_payment')"); /* Balance due = current outstanding on all active bookings, same definition as the dashboard (not period-filtered). */
  const sources = await db.query("SELECT source, COUNT(*)::int AS bookings FROM awara_bookings WHERE check_in >= $1::date AND check_in < $2::date AND status NOT IN ('cancelled','expired') GROUP BY source", [start, end]); const bySource = { website: 0, offline: 0, whatsapp: 0, makemytrip: 0, goibibo: 0, agoda: 0, "booking.com": 0, hostelworld: 0, other: 0 }; sources.rows.forEach((row) => { bySource[row.source] = Number(row.bookings); });
  const rooms = await db.query("SELECT b.stay_type, COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::int AS revenue FROM awara_payments p JOIN awara_bookings b ON b.id = p.booking_id WHERE (p.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date < $2::date GROUP BY b.stay_type", [start, end]); const revenueByRoomType = {}; rooms.rows.forEach((row) => { revenueByRoomType[row.stay_type] = Number(row.revenue); });
  const capacityPerDay = Object.values(MAX_CAPACITY).reduce((sum, value) => sum + Number(value), 0); const occupancyPercent = Math.min(100, Math.round((Number(totals.rows[0].occupied_units) / (capacityPerDay * days)) * 1000) / 10);
  return res.status(200).json({ ok: true, period, date: anchor, startDate: new Date(start).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10), totalBookings: totals.rows[0].bookings, totalGuests: totals.rows[0].guests, occupancyPercent, totalRevenue: money.rows[0].revenue, advanceReceived: money.rows[0].advance, refunds: money.rows[0].refunds, balanceDue: balance.rows[0].balance, cancellations: totals.rows[0].cancellations, bookingsBySource: bySource, revenueByRoomType });
}
/* Housekeeping: Clean/Dirty/Occupied/Maintenance per room/bed. Kept in this    existing function so no extra serverless function is needed. */ async function handleHousekeeping(db, res, body) {   await db.query("CREATE TABLE IF NOT EXISTS awara_housekeeping (unit_key text PRIMARY KEY, status text NOT NULL DEFAULT 'clean' CHECK (status IN ('clean','dirty','occupied','maintenance')), note text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now())");   if (!body) { const r = await db.query("SELECT unit_key, status, note, updated_at FROM awara_housekeeping ORDER BY unit_key"); const occ = await db.query("SELECT stay_type, COALESCE(SUM(quantity),0)::int AS occupied, ARRAY_AGG(guest_name ORDER BY check_in) AS guest_names, ARRAY_AGG(COALESCE(NULLIF(bed_number,''), guest_name) ORDER BY check_in) AS bed_assignments FROM awara_bookings WHERE status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out' AND check_in <= (now() AT TIME ZONE 'Asia/Kolkata')::date AND check_out >= (now() AT TIME ZONE 'Asia/Kolkata')::date GROUP BY stay_type"); const occupancy = {}; for (const row of occ.rows) occupancy[row.stay_type] = { occupied: Number(row.occupied || 0), guestNames: row.guest_names || [], bedAssignments: row.bed_assignments || [] }; return res.status(200).json({ ok: true, units: r.rows, occupancy }); }   const unitKey = String(body.unit_key || ""); const status = String(body.status || ""); const note = String(body.note || "").slice(0, 200);   if (!/^(hall|fourBed|eightBed|cooler|ac|twoBhk)-[0-9]{1,2}$/.test(unitKey) || !["clean","dirty","occupied","maintenance"].includes(status)) return res.status(400).json({ error: "Choose a valid room/bed and status." });   const r = await db.query("INSERT INTO awara_housekeeping (unit_key,status,note,updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (unit_key) DO UPDATE SET status=EXCLUDED.status, note=EXCLUDED.note, updated_at=now() RETURNING unit_key,status,note,updated_at", [unitKey, status, note]);   return res.status(200).json({ ok: true, unit: r.rows[0] }); } module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "https://www.awarahostels.com");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    return res.status(204).end();
  }
  const isUnsubscribe = req.method === "GET" && req.query && req.query.action === "unsubscribe"; if (req.method === "POST" && req.query && (req.query.action === "request-reset" || req.query.action === "reset-key")) { try { const body = req.body || {}; if (req.query.action === "request-reset") { const created = await createResetToken(); if (created.token) { const link = siteOrigin() + "/staff.html?reset=" + encodeURIComponent(created.token); const outcome = await sendGuestEmail({ to: RESET_EMAIL, subject: "Awara staff key reset link", text: ["Namaste,", "", "Awara staff dashboard ki key reset karne ke liye ye link kholo:", "", link, "", "Ye link 30 minute mein expire ho jayega aur sirf ek baar chalega. Link kholkar nayi key set karo.", "", "Agar aapne ye reset nahi manga tha to is email ko ignore karo; purani key waise hi chalti rahegi.", "", "- Awara Hostels"].join(String.fromCharCode(10)) }); if (!outcome.sent) return res.status(502).json({ error: "Reset email nahi bheja ja saka (" + (outcome.reason || "email_error") + "). Vercel mein BOOKING_SMTP settings check karo." }); } return res.status(200).json({ ok: true, message: "Reset link owner ke email par bhej diya gaya hai. Agar pichhle 2 minute mein link manga tha to wahi email check karo. Link 30 minute mein expire ho jayega aur ek hi baar chalega." }); } const done = await consumeResetToken(String(body.token || ""), String(body.newKey || "")); if (!done) return res.status(400).json({ error: "Reset link galat, expire ya pehle use ho chuka hai. Login page se naya link maango. Nayi key kam se kam 8 characters ki rakho." }); return res.status(200).json({ ok: true }); } catch (error) { console.error("Staff key reset failed", error && error.message); return res.status(500).json({ error: "Reset abhi nahi ho paya. Thodi der baad phir try karo." }); } }
  let database; let role = null;
  try {
    database = getPool();
    await ensureSchema(database);
    const db = database;
    if (!isUnsubscribe) {
      const hash = ipHash(req);
      role = await authRole(req);
      if (role) {
        // Sahi key hamesha khulegi; purani galat tries saaf kar do taaki owner lock na ho.
        await db.query("DELETE FROM awara_auth_attempts WHERE ip_hash=$1 AND success=false", [hash]).catch(() => {});
      } else {
        const fails = await db.query("SELECT COUNT(*)::int AS c, COALESCE(EXTRACT(EPOCH FROM (MIN(created_at) + interval '15 minutes' - now())), 900)::int AS retry_after FROM awara_auth_attempts WHERE ip_hash=$1 AND success=false AND created_at > now() - interval '15 minutes'", [hash]);
        if (fails.rows[0].c >= 10) {
          const retryAfterSeconds = Math.max(1, Number(fails.rows[0].retry_after) || 900);
          res.setHeader("Retry-After", String(retryAfterSeconds));
          return res.status(429).json({ error: "Bahut baar galat staff key try ho gayi hai. Kareeb " + Math.max(1, Math.ceil(retryAfterSeconds / 60)) + " minute baad sahi key se dobara try karo.", retryAfterSeconds });
        }
        // Ek login try par page kai request bhejta hai; 3 second ke andar ki duplicate
        // galat tries ek hi ginno, warna 2 try me hi lock lag jata tha.
        await db.query("INSERT INTO awara_auth_attempts(ip_hash,success) SELECT $1,false WHERE NOT EXISTS (SELECT 1 FROM awara_auth_attempts WHERE ip_hash=$1 AND success=false AND created_at > now() - interval '3 seconds')", [hash]).catch(() => {});
        await new Promise((r) => setTimeout(r, 350));
        return res.status(401).json({ error: "Staff key galat hai. Key dobara check karke dalo." });
      }
    }
    const ownerOnly = () => role === "owner";
    if (req.method === "GET") {
      if (req.query.action === "whoami") return res.status(200).json({ ok: true, role });
      if (req.query.action === "promo-count") { const c = await db.query("SELECT COUNT(*) FILTER (WHERE email IS NOT NULL AND email <> '')::int AS email_count, COUNT(*)::int AS total FROM awara_guests WHERE promo_opt_in=true AND promo_opt_in_explicit=true"); return res.status(200).json({ ok: true, emailRecipients: c.rows[0].email_count, optedInGuests: c.rows[0].total }); }
      if (req.query.action === "offer-guests") { const r = await db.query("SELECT phone, name FROM awara_guests WHERE promo_opt_in=true AND promo_opt_in_explicit=true AND phone ~ '^[6-9][0-9]{9}$' ORDER BY last_seen DESC LIMIT 100"); return res.status(200).json({ ok: true, guests: r.rows }); }
      if (["guest", "guests", "birthdays", "unsubscribe"].includes(req.query.action)) return await handleGuestAction(db, req, res, req.query.action); if (req.query.action === "housekeeping") return await handleHousekeeping(db, res, null); if (req.query.action === "dashboard") return await handleDashboard(db, res, role); if (req.query.action === "report") { if (!ownerOnly()) return res.status(403).json({ error: "Reports are owner-only. Sign in with the owner key." }); return await handleReport(db, req, res); }
      if (req.query.action === "id-photo") {
        const reference = String(req.query.reference || "").trim();
        if (!reference) return res.status(400).json({ error: "Booking reference is required." });
        const photo = await db.query(
          "SELECT file_name AS \"fileName\", mime_type AS \"mimeType\", image_data AS \"imageBase64\", uploaded_at AS \"uploadedAt\" FROM awara_booking_ids WHERE booking_reference=$1 ORDER BY uploaded_at DESC LIMIT 1",
          [reference],
        );
        if (!photo.rows.length) return res.status(404).json({ error: "No ID photo saved for this booking." }); audit(db, req, role, "view-id-photo", reference, "");
        return res.status(200).json(photo.rows[0]);
      }
      await db.query("UPDATE awara_bookings SET status='expired', updated_at=now() WHERE status IN ('awaiting_staff','pending_payment') AND expires_at<=now()");
      const { from, to, days } = dates(req);
      if (!days.length) return res.status(400).json({ error: "Choose a date range of 1 to 90 nights." });
      const client = await db.connect();
      try {
        const rows = await client.query(
          `SELECT id, reference, stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut",
                  quantity, guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone, note,
                  source, status, payer_country AS "payerCountry", amount_inr AS "amountInr", COALESCE(discount_inr,0) AS "discountAmount", amount_usd AS "amountUsd", payment_provider AS "paymentProvider", payment_method AS "paymentMethod",
                  payment_capture_id AS "captureId", expires_at AS "expiresAt", created_at AS "createdAt",
                  stay_status AS "stayStatus", id_type AS "idType", (id_verified_at IS NOT NULL) AS "idVerified",
                   guest_address AS "guestAddress", guest_city AS "guestCity", guest_state AS "guestState", guest_pin AS "guestPin",
                   emergency_name AS "emergencyName", emergency_phone AS "emergencyPhone", id_number_last4 AS "idNumberLast4", bed_number AS "bedNumber", refund_due_inr AS "refundDue",
                  checked_in_at AS "checkedInAt", checked_out_at AS "checkedOutAt",
                   EXISTS (SELECT 1 FROM awara_booking_ids WHERE booking_reference = awara_bookings.reference) AS "hasIdPhoto"
             FROM awara_bookings WHERE check_in < $2::date AND check_out > $1::date
             ORDER BY check_in, created_at DESC LIMIT 500`, [from, to],
        );
        const inventory = [];
        for (const stayType of TYPES) {
          const byDay = await availabilityForDays(client, days, stayType);
          for (const availability of byDay) inventory.push({ ...availability, stayType });
        }
        const payments = await client.query(
          `SELECT p.booking_id AS "bookingId", p.receipt_number AS "receiptNumber", p.amount_inr AS amount,
                  p.method, p.kind, p.note, p.created_at AS "createdAt"
             FROM awara_payments p JOIN awara_bookings b ON b.id=p.booking_id
            WHERE b.check_in < $2::date AND b.check_out > $1::date ORDER BY p.created_at`, [from, to],
        );
        const paymentMap = new Map();
        for (const payment of payments.rows) {
          const list = paymentMap.get(payment.bookingId) || [];
          list.push(payment); paymentMap.set(payment.bookingId, list);
        }
        const enriched = rows.rows.map((booking) => {
          const history = paymentMap.get(booking.id) || [];
          const total = Number(booking.amountInr) || 0;
          const recorded = history.reduce((sum, payment) => sum + (payment.kind === 'refund' ? -Number(payment.amount) : Number(payment.amount)), 0);
          const paidTotal = booking.paymentProvider === "paypal" && booking.status === "confirmed" ? Math.max(recorded, total) : recorded;
          return { ...booking, payments: history, paidTotal, balanceDue: Math.max(0, total - paidTotal) };
        });
        return res.status(200).json({ bookings: enriched, inventory });
      } finally { client.release(); }
    }
    if (req.method !== "POST" && req.method !== "PATCH") return res.status(405).json({ error: "Method not allowed." });
    const body = req.body || {};
    if (body.action === "set-housekeeping") return await handleHousekeeping(db, res, body);
    if (body.action === "send-promo") { if (!ownerOnly()) return res.status(403).json({ error: "Promotion email is owner-only." }); return await handleSendPromo(db, req, res, body, role); }
    if (body.action === "upload-id") {
        const reference = String(body.reference || "").trim();
        const fileName = String(body.fileName || "guest-id.jpg").trim().slice(0, 200) || "guest-id.jpg";
        const mimeType = String(body.mimeType || "").trim().toLowerCase();
        const imageBase64 = String(body.imageBase64 || "").trim();
        if (!reference) return res.status(400).json({ error: "Booking reference is required." });
        if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) return res.status(400).json({ error: "ID photo must be a JPEG, PNG or WebP image." });
        if (!imageBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) return res.status(400).json({ error: "ID photo data is missing or invalid." });
        if (imageBase64.length > 3000000) return res.status(413).json({ error: "ID photo is too large. Please use a smaller photo (under about 2.2 MB)." });
        const booking = await db.query("SELECT reference, phone, status FROM awara_bookings WHERE reference=$1", [reference]);
        if (!booking.rows.length) return res.status(404).json({ error: "Booking not found for this reference." }); if (["cancelled","expired"].includes(booking.rows[0].status)) return res.status(409).json({ error: "ID photo cannot be added to a cancelled or expired booking." });
        const saved = await db.query(
          "INSERT INTO awara_booking_ids (booking_reference, file_name, mime_type, image_data) VALUES ($1,$2,$3,$4) ON CONFLICT (booking_reference) DO UPDATE SET file_name=EXCLUDED.file_name, mime_type=EXCLUDED.mime_type, image_data=EXCLUDED.image_data, uploaded_at=now() RETURNING uploaded_at AS \"uploadedAt\"",
          [reference, fileName, mimeType, imageBase64],
        );
        const gPhone = normalizePhone(booking.rows[0].phone); if (validIndianPhone(gPhone)) await db.query("UPDATE awara_guests SET id_photo_reference=$2 WHERE phone=$1", [gPhone, reference]).catch(() => {});
        audit(db, req, role, "upload-id", reference, "");
        return res.status(201).json({ ok: true, reference, uploadedAt: saved.rows[0].uploadedAt });
      }
      if (body.action === "record-payment") {
      const reference = String(body.reference || "").trim();
      const amount = Number(body.amount);
      const method = String(body.method || "");
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000 || !PAYMENT_METHODS.has(method)) return res.status(400).json({ error: "Enter a valid amount and payment method." });
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query(
          `SELECT id, reference, stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut",
                  quantity, guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone, source,
                  amount_inr AS "amountInr", status, payer_country AS "payerCountry", expires_at AS "expiresAt"
             FROM awara_bookings WHERE reference=$1 FOR UPDATE`, [reference],
        );
        const booking = found.rows[0];
        if (!booking || ["cancelled","expired"].includes(booking.status) || (["awaiting_staff","pending_payment"].includes(booking.status) && booking.expiresAt && new Date(booking.expiresAt).getTime() <= Date.now())) { await client.query("ROLLBACK"); return res.status(409).json({ error: "Payment cannot be recorded on a cancelled or expired booking." }); }
        const receipt = await insertPayment(client, { bookingId: booking.id, totalAmount: Number(booking.amountInr), amountPaid: amount, method, note: body.note });
        const totals = await client.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::numeric AS paid FROM awara_payments p WHERE booking_id=$1::uuid", [booking.id]); audit(db, req, role, "record-payment", reference, "amount=" + amount + " method=" + method);
        const paidTotal = Number(totals.rows[0].paid);
        const minimumAdvance = Math.ceil(Number(booking.amountInr) * 0.25);
        const canConfirm = booking.status === "awaiting_staff" && booking.payerCountry === "IN" && booking.expiresAt && new Date(booking.expiresAt).getTime() > Date.now() && paidTotal >= minimumAdvance;
        await client.query(
          `UPDATE awara_bookings SET payment_method=$2,
             status=CASE WHEN $3::boolean THEN 'confirmed' ELSE status END,
             payment_provider=CASE WHEN $3::boolean THEN 'manual' ELSE payment_provider END,
             expires_at=CASE WHEN $3::boolean THEN NULL ELSE expires_at END,
             updated_at=now() WHERE id=$1::uuid`,
          [booking.id, method, Boolean(canConfirm)],
        );
        await client.query("COMMIT");
        const balanceDue = Math.max(0, Number(booking.amountInr) - paidTotal);
        let receiptPdfBase64 = "";
        let emailSent = false;
        const receiptBooking = { ...booking, status: canConfirm ? "confirmed" : booking.status };
        try {
          const pdfBuffer = await buildReceiptPdf({ booking: receiptBooking, payment: receipt, paidTotal, balanceDue });
          receiptPdfBase64 = pdfBuffer.toString("base64");
          try {
            const delivery = await sendPaymentReceiptEmail({ booking: receiptBooking, payment: receipt, pdfBuffer, paidTotal, balanceDue });
            emailSent = delivery.sent;
            if (emailSent) await db.query("UPDATE awara_payments SET receipt_email_sent_at=now() WHERE receipt_number=$1 AND receipt_email_sent_at IS NULL", [receipt.receiptNumber]);
          } catch (emailError) {
            console.error("[booking-receipt-email] send failed", emailError && emailError.code ? emailError.code : "email provider error");
          }
        } catch (receiptError) {
          console.error("[booking-receipt] generation failed", receiptError && receiptError.code ? receiptError.code : "receipt error");
        }
        return res.status(201).json({ receipt, reference, status: canConfirm ? "confirmed" : booking.status, paidTotal, minimumAdvance, balanceDue, receiptPdfBase64, emailSent });
      } catch (error) { await client.query("ROLLBACK").catch(() => {}); if (error.publicStatus) return res.status(error.publicStatus).json({ error: error.message }); throw error; }
      finally { client.release(); }
    }
    if (body.action === "update-stay") {
      const reference = String(body.reference || "").trim();
      const action = String(body.stayAction || "");
      const idType = String(body.idType || "");
      if (!new Set(["check-in", "check-out"]).has(action)) return res.status(400).json({ error: "Choose check-in or check-out." });
      if (action === "check-in" && (!ID_TYPES.has(idType) || body.idVerified !== true)) return res.status(400).json({ error: "Select a valid photo ID and confirm you checked it." });
      const result = action === "check-in"
        ? await db.query(`UPDATE awara_bookings SET stay_status='checked_in',id_type=$2,id_verified_at=now(),checked_in_at=now(),updated_at=now() WHERE reference=$1 AND status='confirmed' AND stay_status='booked' RETURNING reference,stay_status AS "stayStatus"`, [reference, idType])
        : await db.query(`UPDATE awara_bookings SET stay_status='checked_out',checked_out_at=now(),updated_at=now() WHERE reference=$1 AND status='confirmed' AND stay_status='checked_in' RETURNING reference,stay_status AS "stayStatus"`, [reference]);
      if (!result.rowCount) return res.status(409).json({ error: "Check that this confirmed booking is at the right check-in/check-out stage." });
      let checkoutEmailSent = false;       let checkoutEmailReason = "";       if (action === "check-out") {         try {           const found = await db.query(`SELECT id, reference, stay_type AS "stayType", check_in AS "checkIn", check_out AS "checkOut", quantity, guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone, amount_inr AS "amountInr", discount_inr AS "discountAmount", status, guest_extra FROM awara_bookings WHERE reference=$1`, [reference]);           const row = found.rows[0];           if (row) {             let extra = {};             try { extra = typeof row.guest_extra === "string" ? JSON.parse(row.guest_extra || "{}") : (row.guest_extra || {}); } catch {}             const booking = { ...row, guestEmail: row.guestEmail || extra.guestEmail || "", bedNumber: extra.bedNumber || "", discountAmount: Number(row.discountAmount || extra.discountAmount || 0) };             const pays = await db.query(`SELECT receipt_number AS "receiptNumber", amount_inr AS amount, method, kind, created_at AS "createdAt" FROM awara_payments WHERE booking_id=$1::uuid ORDER BY created_at ASC`, [row.id]);             const payments = pays.rows.map((p) => ({ ...p, amount: Number(p.amount || 0) }));             const paidTotal = payments.reduce((sum, p) => sum + (p.kind === "refund" ? -p.amount : p.amount), 0);             const balanceDue = Math.max(0, Number(row.amountInr || 0) - paidTotal);             const latest = [...payments].reverse().find((p) => p.kind !== "refund") || { receiptNumber: reference, amount: 0, method: "", createdAt: new Date() };             const pdfBuffer = await buildReceiptPdf({ booking, payment: latest, paidTotal, balanceDue, payments, finalInvoice: true });             const delivery = await sendPaymentReceiptEmail({ booking, payment: latest, pdfBuffer, paidTotal, balanceDue, payments, finalInvoice: true });             checkoutEmailSent = Boolean(delivery.sent);             checkoutEmailReason = delivery.reason || "";             if (checkoutEmailSent && latest.receiptNumber) await db.query("UPDATE awara_payments SET receipt_email_sent_at=now() WHERE receipt_number=$1", [latest.receiptNumber]).catch(() => {});           }         } catch (emailError) {           checkoutEmailReason = "send_failed";           console.error("[checkout-invoice-email] send failed", emailError && emailError.code ? emailError.code : "email provider error");         }       }       return res.status(200).json({ ...result.rows[0], checkoutEmailSent, checkoutEmailReason });
    }
    if (body.action === "set-inventory") { if (!ownerOnly()) return res.status(403).json({ error: "Inventory settings are owner-only." });
      const dayList = isoDays(String(body.from || ""), String(body.to || ""));
      const stayType = String(body.stayType || "");
      const capacity = Number(body.capacity);
      const blocked = Number(body.blocked || 0);
      if (!dayList.length || !TYPES.has(stayType) || !Number.isInteger(capacity) || capacity < 0 || capacity > MAX_CAPACITY[stayType] || !Number.isInteger(blocked) || blocked < 0 || blocked > capacity) {
        return res.status(400).json({ error: "Check the date range, room type, capacity and blocked count." });
      }
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        for (const day of dayList) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey(day, stayType)]);
          await client.query(
            `INSERT INTO awara_inventory(stay_date,stay_type,capacity,blocked,updated_at)
             VALUES($1::date,$2,$3,$4,now())
             ON CONFLICT(stay_date,stay_type) DO UPDATE SET capacity=EXCLUDED.capacity, blocked=EXCLUDED.blocked, updated_at=now()`,
            [day, stayType, capacity, blocked],
          );
        }
        await client.query("COMMIT");
        return res.status(200).json({ updated: dayList.length, stayType });
      } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
      finally { client.release(); }
    }
    if (body.action === "manual-booking") {
      const stayType = String(body.stayType || "");
      const dayList = isoDays(String(body.checkIn || ""), String(body.checkOut || ""));
      const quantity = Number(body.quantity);
      const guestCount = Number(body.guestCount || quantity);
      const source = String(body.source || "other");
      const totalAmount = Number(body.totalAmount); const discountAmount = Math.max(0, Number(body.discountAmount) || 0);
      const amountPaid = Number(body.amountPaid || 0);
      const paymentMethod = String(body.paymentMethod || "");
      const guestLimit = { hall: 4, fourBed: 4, eightBed: 8, cooler: 2, ac: 3, twoBhk: 8 }[stayType];
      if (!TYPES.has(stayType)) return res.status(400).json({ error: "Accommodation galat hai. Sahi accommodation chuno." }); else if (!dayList.length) return res.status(400).json({ error: "Dates galat hain. Check-out date check-in ke baad honi chahiye." }); else if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CAPACITY[stayType]) return res.status(400).json({ error: "Beds/rooms ki sankhya galat hai. Sahi sankhya daalo." }); else if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > guestLimit || (['hall','eightBed'].includes(stayType) && guestCount > quantity)) return res.status(400).json({ error: `Guest count galat hai. Guest beds se zyada nahi ho sakte; is accommodation mein zyada se zyada ${guestLimit} guest ho sakte hain.` }); else if ((stayType==='fourBed' && quantity !== 1) || (['cooler','ac','twoBhk'].includes(stayType) && quantity !== 1)) return res.status(400).json({ error: "Is accommodation mein sirf 1 room/unit select karo." }); else if (!SOURCES.has(source)) return res.status(400).json({ error: "Booking source galat hai. Sahi booking source chuno." }); else if (!Number.isFinite(totalAmount) || totalAmount < 0) return res.status(400).json({ error: "Total amount galat hai. Sahi total amount daalo." }); else if (!Number.isFinite(amountPaid) || amountPaid < 0) return res.status(400).json({ error: "Amount received galat hai. Sahi amount received daalo." }); else if (amountPaid > totalAmount) return res.status(400).json({ error: `Amount received (Rs ${amountPaid}) total amount (Rs ${totalAmount}) se zyada hai. Amount received kam karo ya total sahi karo.` }); else if ((amountPaid > 0 && !PAYMENT_METHODS.has(paymentMethod)) || (amountPaid === 0 && paymentMethod && paymentMethod !== 'pending' && !PAYMENT_METHODS.has(paymentMethod))) {
        return res.status(400).json({ error: "Payment mode galat hai. Amount received hai to sahi payment mode chuno (Cash/UPI/Card/OTA/Other)." });
      }
      const guestPhone = normalizePhone(body.phone); const isOta = OTA_SOURCES.has(source);
      if (!isOta && !validPhone(body.phone)) return res.status(400).json({ error: "Enter a valid guest phone: 10-digit Indian mobile, or international number starting with +." });
      if (String(body.phone || "").trim() && !validPhone(body.phone)) return res.status(400).json({ error: "Guest phone number is not valid." });
      const guestEmail = String(body.guestEmail || "").trim().slice(0, 160);
      if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) return res.status(400).json({ error: "Enter a valid guest email." });
      const extra = { address: String(body.guestAddress || "").trim().slice(0, 300), city: String(body.guestCity || "").trim().slice(0, 80), state: String(body.guestState || "").trim().slice(0, 80), pin: String(body.guestPin || "").trim().slice(0, 12), emergencyName: String(body.emergencyName || "").trim().slice(0, 100), emergencyPhone: String(body.emergencyPhone || "").trim().slice(0, 30), idType: ID_TYPES.has(String(body.idType || "")) ? String(body.idType) : null, idLast4: String(body.idNumberLast4 || "").replace(/\D/g, "").slice(-4), bedNumber: String(body.bedNumber || "").trim().slice(0, 40), promoOptIn: body.promoOptIn === true }; const guestDob = validDob(body.dateOfBirth); if (guestDob === undefined) return res.status(400).json({ error: "Enter a valid date of birth." }); const existingGuest = guestPhone ? await findGuest(db, guestPhone) : null; const idPhoto = body.idPhoto && typeof body.idPhoto === "object" ? body.idPhoto : null; const idImage = idPhoto ? String(idPhoto.imageBase64 || "").trim() : ""; const idMime = idPhoto ? String(idPhoto.mimeType || "image/jpeg").trim().toLowerCase() : ""; if (!isOta && !idImage && !(existingGuest && existingGuest.id_photo_reference)) return res.status(400).json({ error: "ID photo is required for offline / walk-in bookings. Please add the guest ID photo before saving." }); if (idImage && (!["image/jpeg", "image/png", "image/webp"].includes(idMime) || !/^[A-Za-z0-9+/=]+$/.test(idImage) || idImage.length > 3000000)) return res.status(400).json({ error: "ID photo must be a JPEG, PNG or WebP image under about 2.2 MB." });
      const bookingId = crypto.randomUUID();
      const reference = `AWR-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        for (const day of dayList) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey(day, stayType)]);
        for (const day of dayList) {
          const availability = await availabilityForDay(client, day, stayType);
          if (availability.physical_available < quantity) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `Inventory is already full on ${day}. Update that date’s capacity first if this is an existing OTA/offline booking.` });
          }
        }
        await client.query(
          `INSERT INTO awara_bookings(id,reference,stay_type,check_in,check_out,quantity,guest_count,guest_name,guest_email,phone,note,source,status,amount_inr,payment_method,guest_address,guest_city,guest_state,guest_pin,emergency_name,emergency_phone,id_type,id_number_last4,bed_number)
           VALUES($1::uuid,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12,'confirmed',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
          [bookingId, reference, stayType, body.checkIn, body.checkOut, quantity, guestCount, String(body.guestName || "OTA / offline guest").trim().slice(0,100), guestEmail, String(body.phone || "").trim().slice(0,30), String(body.note || "").trim().slice(0,500), source, totalAmount, amountPaid ? paymentMethod : null, extra.address, extra.city, extra.state, extra.pin, extra.emergencyName, extra.emergencyPhone, extra.idType, extra.idLast4, extra.bedNumber],
        );
        let idReference = existingGuest ? existingGuest.id_photo_reference : null; if (idImage) { await client.query("INSERT INTO awara_booking_ids (booking_reference, file_name, mime_type, image_data) VALUES ($1,$2,$3,$4) ON CONFLICT (booking_reference) DO UPDATE SET file_name=EXCLUDED.file_name, mime_type=EXCLUDED.mime_type, image_data=EXCLUDED.image_data, uploaded_at=now()", [reference, String(idPhoto.fileName || "guest-id.jpg").trim().slice(0, 200) || "guest-id.jpg", idMime, idImage]); idReference = reference; } if (validIndianPhone(guestPhone)) await upsertGuest(client, { phone: guestPhone, name: String(body.guestName || "").trim(), email: guestEmail, dateOfBirth: guestDob, idPhotoReference: idReference, promoOptIn: extra.promoOptIn, address: extra.address, city: extra.city });
        await client.query("UPDATE awara_bookings SET discount_inr=$2 WHERE id=$1::uuid", [bookingId, discountAmount]); let receipt = null;
        if (amountPaid > 0) receipt = await insertPayment(client, { bookingId, totalAmount, amountPaid, method: paymentMethod, note: "Initial payment" });
        audit(db, req, role, "manual-booking", reference, source); await client.query("COMMIT");
        return res.status(201).json({ reference, status: "confirmed", receipt });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (error.code === "40001") return res.status(409).json({ error: "Availability changed. Refresh and record this booking again." });
        throw error;
      } finally { client.release(); }
    }
    if (body.action === "confirm-manual") {
      const reference = String(body.reference || "").trim();
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query(
          `SELECT id, reference, stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut", quantity, amount_inr AS "amountInr", payer_country AS "payerCountry", status, expires_at AS "expiresAt"
             FROM awara_bookings WHERE reference=$1 FOR UPDATE`, [reference],
        );
        const booking = found.rows[0];
        if (!booking || booking.payerCountry !== "IN" || booking.status !== "awaiting_staff" || !booking.expiresAt || new Date(booking.expiresAt).getTime() <= Date.now()) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "This request is no longer awaiting manual confirmation." });
        }
        const payments = await client.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::numeric AS paid FROM awara_payments p WHERE booking_id=$1::uuid", [booking.id]);
        const paidTotal = Number(payments.rows[0].paid);
        const minimumAdvance = Math.ceil(Number(booking.amountInr || 0) * 0.25);
        if (!minimumAdvance || paidTotal < minimumAdvance) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: `Record and verify at least ₹${minimumAdvance.toLocaleString("en-IN")} before confirming this booking.` });
        }
        const dayList = isoDays(booking.checkIn, booking.checkOut);
        for (const day of dayList) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey(day, booking.stayType)]);
        for (const day of dayList) {
          if (booking.stayType === "twoBhk") {
            const physical = await client.query(
              `SELECT types.stay_type,
                      COALESCE(i.capacity,1)::int AS capacity,
                      COALESCE(i.blocked,0)::int AS blocked,
                      COALESCE(SUM(b.quantity),0)::int AS booked
                 FROM (VALUES ('cooler'::text),('ac'::text)) types(stay_type)
                 LEFT JOIN awara_inventory i ON i.stay_date=$1::date AND i.stay_type=types.stay_type
                 LEFT JOIN awara_bookings b ON b.stay_type IN (types.stay_type,'twoBhk')
                      AND b.id<>$2::uuid AND b.status IN ('awaiting_staff','pending_payment','confirmed')
                      AND (b.expires_at IS NULL OR b.expires_at>now())
                      AND b.check_in<=$1::date AND b.check_out>$1::date
                GROUP BY types.stay_type,i.capacity,i.blocked`, [day, booking.id],
            );
            if (physical.rows.some((room) => room.capacity - room.blocked - room.booked < 1)) throw Object.assign(new Error(`The 2BHK is no longer free on ${day}.`), { publicStatus: 409 });
          } else {
            const available = await client.query(
              `SELECT COALESCE(i.capacity,$3::int)::int AS capacity, COALESCE(i.blocked,0)::int AS blocked,
                      COALESCE(SUM(b.quantity),0)::int AS booked
                 FROM (SELECT $1::date AS stay_date) d
                 LEFT JOIN awara_inventory i ON i.stay_date=d.stay_date AND i.stay_type=$2
                 LEFT JOIN awara_bookings b ON b.stay_type=$2 AND b.id<>$4::uuid
                      AND b.status IN ('awaiting_staff','pending_payment','confirmed')
                      AND (b.expires_at IS NULL OR b.expires_at>now())
                      AND b.check_in<=d.stay_date AND b.check_out>d.stay_date
                GROUP BY i.capacity,i.blocked`, [day, booking.stayType, DEFAULT_CAPACITY[booking.stayType], booking.id],
            );
            const stock = available.rows[0];
            if (stock.capacity - stock.blocked - stock.booked < booking.quantity) throw Object.assign(new Error(`Inventory is no longer free on ${day}.`), { publicStatus: 409 });
          }
        }
      const updated = await client.query(
          `UPDATE awara_bookings SET status='confirmed', payment_provider='manual', expires_at=NULL, updated_at=now()
            WHERE id=$1::uuid AND status='awaiting_staff' RETURNING reference`, [booking.id],
        );
        if (!updated.rowCount) throw Object.assign(new Error("This request changed. Refresh and try again."), { publicStatus: 409 });
        await client.query("COMMIT");
        return res.status(200).json({ reference, status: "confirmed", paidTotal, minimumAdvance, balanceDue: Math.max(0, Number(booking.amountInr || 0) - paidTotal) });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (error.publicStatus) return res.status(error.publicStatus).json({ error: error.message });
        if (error.code === "40001") return res.status(409).json({ error: "Availability changed. Refresh and review this request again." });
        throw error;
      } finally { client.release(); }
    }
    if (body.action === "approve-2bhk") {
      const reference = String(body.reference || "").trim();
      const client = await db.connect();
      let booking;
      try {
        await client.query("BEGIN");
        const found = await client.query("SELECT id, reference, amount_inr, status, expires_at, payer_country, guest_name, guest_email, phone FROM awara_bookings WHERE reference=$1 AND stay_type='twoBhk' FOR UPDATE", [reference]);
        booking = found.rows[0];
        if (!booking || booking.status !== "awaiting_staff" || !booking.expires_at || new Date(booking.expires_at).getTime() <= Date.now()) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "This 2BHK request is no longer awaiting staff action." });
        }
        if (booking.payer_country === "IN") {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Domestic online checkout is not active. Confirm this booking only after you verify manual payment." });
        }
        let fx = null;
        let amountUsd = null;
        fx = await getUsdInrRate();
        amountUsd = toUsd(Number(booking.amount_inr), fx.inrPerUsd);
        const expiresAt = new Date(Date.now() + 6 * 3600000);
        await client.query("UPDATE awara_bookings SET status='pending_payment', amount_usd=$2, fx_rate=$3, fx_checked_at=$4, payment_provider=$5, expires_at=$6, updated_at=now() WHERE id=$1::uuid AND status='awaiting_staff' AND expires_at>now()", [booking.id, amountUsd, fx && fx.inrPerUsd, fx && fx.checkedAt, booking.payer_country === "IN" ? "payu" : "paypal", expiresAt.toISOString()]);
        await client.query("COMMIT");
        const quote = { iss: "awara", quoteId: crypto.randomBytes(12).toString("hex"), bookingId: booking.id, reference, amount: amountUsd, amountInr: String(booking.amount_inr), fxRate: String(fx.inrPerUsd), currency: "USD", exp: Math.floor(expiresAt.getTime() / 1000) };
        return res.status(200).json({ status: "pending_payment", reference, paymentUrl: `https://www.awarahostels.com/pay.html?q=${encodeURIComponent(signQuote(quote))}`, expiresAt: expiresAt.toISOString() });
      } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (booking) {
          await db.query("UPDATE awara_bookings SET status='awaiting_staff', payment_order_id=NULL, expires_at=now()+interval '24 hours', updated_at=now() WHERE id=$1::uuid AND status='pending_payment' AND payment_order_id IS NULL", [booking.id]).catch(() => {});
        }
        console.error("[admin-2bhk]", error && error.message ? error.message : "approval error");
        return res.status(503).json({ error: "Could not approve and quote this 2BHK request." });
      } finally { client.release(); }
    }
    if (body.action === "cancel") {
      // Authenticated staff can cancel from the staff page; paid website bookings stay protected below.
      const reference = String(body.reference || "").trim();
      const paidRow = await db.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::numeric AS paid FROM awara_payments p JOIN awara_bookings b ON b.id=p.booking_id WHERE b.reference=$1", [reference]);
      const paidTotal = Math.max(0, Number(paidRow.rows[0].paid) || 0);
      const result = await db.query(
        `UPDATE awara_bookings SET status='cancelled', refund_due_inr=$2, updated_at=now()
          WHERE reference=$1 AND (status IN ('awaiting_staff','pending_payment','expired') OR (status='confirmed' AND source <> 'website' AND payment_capture_id IS NULL))
          RETURNING reference`, [reference, paidTotal],
      );
      if (!result.rowCount) return res.status(409).json({ error: "Paid online bookings need payment review before cancellation. Check the payment provider first." });
      await db.query("DELETE FROM awara_booking_ids WHERE booking_reference=$1", [reference]).catch(() => {});
      audit(db, req, role, "cancel", reference, "refundDue=" + paidTotal);
      return res.status(200).json({ reference, status: "cancelled", paidTotal, refundDue: paidTotal });
    }
    if (body.action === "record-refund") {
      if (!ownerOnly()) return res.status(403).json({ error: "Recording a refund is owner-only." });
      const reference = String(body.reference || "").trim(); const amount = Number(body.amount); const method = String(body.method || "upi");
      if (!Number.isFinite(amount) || amount <= 0 || !PAYMENT_METHODS.has(method)) return res.status(400).json({ error: "Enter a valid refund amount and method." });
      const found = await db.query("SELECT id FROM awara_bookings WHERE reference=$1", [reference]);
      if (!found.rows.length) return res.status(404).json({ error: "Booking not found." });
      const paidRow = await db.query("SELECT COALESCE(SUM(CASE WHEN p.kind='refund' THEN -p.amount_inr ELSE p.amount_inr END),0)::numeric AS paid FROM awara_payments p WHERE booking_id=$1::uuid", [found.rows[0].id]);
      if (amount > Number(paidRow.rows[0].paid)) return res.status(400).json({ error: "Refund cannot exceed the amount paid." });
      const seq = await db.query("SELECT nextval('awara_receipt_sequence')::text AS value");
      const receiptNumber = `AWR-${new Date().getFullYear()}-${String(seq.rows[0].value).padStart(6, "0")}`;
      await db.query("INSERT INTO awara_payments(booking_id,receipt_number,amount_inr,method,kind,note) VALUES($1::uuid,$2,$3,$4,'refund',$5)", [found.rows[0].id, receiptNumber, amount, method, String(body.note || "Refund").slice(0, 240)]);
      await db.query("UPDATE awara_bookings SET refund_due_inr=GREATEST(refund_due_inr-$2,0), updated_at=now() WHERE reference=$1", [reference, amount]);
      audit(db, req, role, "record-refund", reference, "amount=" + amount);
      return res.status(201).json({ ok: true, reference, receiptNumber, amount });
    }
    if (body.action === "delete-booking") {
      if (!ownerOnly()) return res.status(403).json({ error: "Deleting a booking is owner-only." });
      const reference = String(body.reference || "").trim();
      const found = await db.query("SELECT id, status FROM awara_bookings WHERE reference=$1", [reference]);
      if (!found.rows.length) return res.status(404).json({ error: "Booking not found." });
      if (!["cancelled","expired"].includes(found.rows[0].status)) return res.status(409).json({ error: "Only cancelled or expired bookings can be deleted. Cancel it first." });
      await db.query("DELETE FROM awara_booking_ids WHERE booking_reference=$1", [reference]).catch(() => {});
      await db.query("DELETE FROM awara_payments WHERE booking_id=$1::uuid", [found.rows[0].id]);
      await db.query("DELETE FROM awara_bookings WHERE id=$1::uuid", [found.rows[0].id]);
      audit(db, req, role, "delete-booking", reference, "");
      return res.status(200).json({ ok: true, reference, deleted: true });
    }
    if (body.action === "update-booking") {
      const reference = String(body.reference || "").trim();
      const stayType = String(body.stayType || ""); const dayList = isoDays(String(body.checkIn || ""), String(body.checkOut || ""));
      const quantity = Number(body.quantity); const guestCount = Number(body.guestCount || quantity);
      const totalAmount = Number(body.totalAmount); const discountAmount = Math.max(0, Number(body.discountAmount) || 0);
      const guestLimit = { hall: 4, fourBed: 4, eightBed: 8, cooler: 2, ac: 3, twoBhk: 8 }[stayType];
      if (!TYPES.has(stayType) || !dayList.length || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CAPACITY[stayType] || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > guestLimit || (["hall","eightBed"].includes(stayType) && guestCount > quantity) || (["cooler","ac","twoBhk","fourBed"].includes(stayType) && quantity !== 1) || !Number.isFinite(totalAmount) || totalAmount < 0) return res.status(400).json({ error: "Check the dates, accommodation, guest count and total." });
      if (String(body.phone || "").trim() && !validPhone(body.phone)) return res.status(400).json({ error: "Guest phone number is not valid." });
      const guestEmail = String(body.guestEmail || "").trim().slice(0, 160);
      if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) return res.status(400).json({ error: "Enter a valid guest email." });
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query("SELECT id, status, stay_type, check_in::text AS check_in, check_out::text AS check_out, quantity FROM awara_bookings WHERE reference=$1 FOR UPDATE", [reference]);
        if (!found.rows.length || ["cancelled","expired"].includes(found.rows[0].status)) { await client.query("ROLLBACK"); return res.status(409).json({ error: "This booking cannot be edited." }); }
        for (const day of dayList) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey(day, stayType)]);
        for (const day of dayList) {
          const avail = await client.query("SELECT COALESCE(i.capacity,$3::int)::int AS capacity, COALESCE(i.blocked,0)::int AS blocked, COALESCE(SUM(b.quantity),0)::int AS booked FROM (SELECT $1::date AS d) x LEFT JOIN awara_inventory i ON i.stay_date=x.d AND i.stay_type=$2 LEFT JOIN awara_bookings b ON b.id<>$4::uuid AND b.status IN ('awaiting_staff','pending_payment','confirmed') AND (b.expires_at IS NULL OR b.expires_at>now()) AND b.check_in<=x.d AND b.check_out>x.d AND (b.stay_type=$2 OR ($2='twoBhk' AND b.stay_type IN ('cooler','ac')) OR ($2 IN ('cooler','ac') AND b.stay_type='twoBhk')) GROUP BY i.capacity,i.blocked", [day, stayType, DEFAULT_CAPACITY[stayType], found.rows[0].id]);
          const row = avail.rows[0];
          const unchangedStay = found.rows[0].stay_type === stayType && found.rows[0].check_in === String(body.checkIn || "") && found.rows[0].check_out === String(body.checkOut || "") && Number(found.rows[0].quantity) === quantity; if (!unchangedStay && row.capacity - row.blocked - row.booked < quantity) { await client.query("ROLLBACK"); return res.status(409).json({ error: `Inventory is already full on ${day}.` }); }
        }
        await client.query(`UPDATE awara_bookings SET stay_type=$2, check_in=$3::date, check_out=$4::date, quantity=$5, guest_count=$6, guest_name=$7, guest_email=$8, phone=$9, note=$10, amount_inr=$11, guest_address=$12, guest_city=$13, bed_number=$14, id_number_last4=$15, guest_state=$16, guest_pin=$17, emergency_name=$18, emergency_phone=$19, id_type=COALESCE($20,id_type), updated_at=now() WHERE reference=$1`,
          [reference, stayType, body.checkIn, body.checkOut, quantity, guestCount, String(body.guestName || "").trim().slice(0,100), guestEmail, String(body.phone || "").trim().slice(0,30), String(body.note || "").trim().slice(0,500), totalAmount, String(body.guestAddress || "").trim().slice(0,300), String(body.guestCity || "").trim().slice(0,80), String(body.bedNumber || "").trim().slice(0,40), String(body.idNumberLast4 || "").replace(/\D/g,"").slice(-4), String(body.guestState || "").trim().slice(0,80), String(body.guestPin || "").trim().slice(0,12), String(body.emergencyName || "").trim().slice(0,100), String(body.emergencyPhone || "").trim().slice(0,30), ID_TYPES.has(String(body.idType || "")) ? String(body.idType) : null]);
        await client.query("UPDATE awara_bookings SET discount_inr=$2 WHERE reference=$1", [reference, discountAmount]); audit(db, req, role, "update-booking", reference, "");
        await client.query("COMMIT");
        return res.status(200).json({ ok: true, reference });
      } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; } finally { client.release(); }
    }
    return res.status(400).json({ error: "Choose a supported staff action." });
  } catch (error) {
    console.error("[admin-bookings]", error && error.message ? error.message : "database error");
    return res.status(503).json({ error: "Staff booking service is temporarily unavailable. " + (error && error.message ? error.message : "") });
  } finally {
    if (database) await database.end().catch(() => {});
  }
};
