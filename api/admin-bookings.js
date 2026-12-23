const crypto = require("node:crypto");
const { availabilityForDay, availabilityForDays, DEFAULT_CAPACITY, MAX_CAPACITY, ensureSchema, getPool, isoDays } = require("../lib/booking-store");
const { getAdminKey, signQuote } = require("../lib/paypal");
const { getUsdInrRate, toUsd } = require("../lib/fx");
const { buildReceiptPdf, sendPaymentReceiptEmail, sendGuestEmail } = require("../lib/booking-receipt");
const { normalizePhone, validDob, publicGuest, findGuest, upsertGuest, unsubscribeToken, validUnsubscribeToken, siteOrigin } = require("../lib/guest-profiles");

const TYPES = new Set(Object.keys(MAX_CAPACITY));
const SOURCES = new Set(["offline", "whatsapp", "booking.com", "makemytrip", "goibibo", "agoda", "hostelworld", "other"]); const OTA_SOURCES = new Set(["booking.com", "makemytrip", "goibibo", "agoda", "hostelworld"]);
const PAYMENT_METHODS = new Set(["cash", "card", "upi", "ota", "other"]);
const ID_TYPES = new Set(["Aadhaar card", "Driving licence", "Voter ID card", "Passport", "Other government photo ID"]);

function dates(req) {
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  return { from, to, days: isoDays(from, to) };
}

async function insertPayment(client, { bookingId, totalAmount, amountPaid, method, note }) {
  const previous = await client.query("SELECT COALESCE(SUM(amount_inr),0)::numeric AS paid, COUNT(*)::int AS count FROM awara_payments WHERE booking_id=$1::uuid", [bookingId]);
  const paidBefore = Number(previous.rows[0].paid);
  if (amountPaid <= 0 || paidBefore + amountPaid > totalAmount) throw Object.assign(new Error("Payment cannot exceed the remaining balance."), { publicStatus: 400 });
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

/* Online/OTA bookings never created a guest profile; derive one per distinct booking phone (idempotent, run before guest reads). */ async function syncGuestsFromBookings(db) {   await db.query(     "INSERT INTO awara_guests (phone, name, email, total_stays, first_seen_at, last_seen_at) " +     "SELECT phone, (ARRAY_AGG(guest_name ORDER BY created_at DESC))[1], " +     "(ARRAY_AGG(email ORDER BY created_at DESC) FILTER (WHERE email IS NOT NULL AND email <> ''))[1], " +     "COUNT(*)::int, MIN(created_at), MAX(created_at) FROM " +     "(SELECT RIGHT(REGEXP_REPLACE(COALESCE(phone,''), '[^0-9]', '', 'g'), 10) AS phone, guest_name, guest_email AS email, created_at " +     "FROM awara_bookings WHERE status NOT IN ('cancelled','expired')) b " +     "WHERE LENGTH(phone) = 10 GROUP BY phone " +     "ON CONFLICT (phone) DO UPDATE SET name = COALESCE(NULLIF(EXCLUDED.name,''), awara_guests.name), " +     "email = COALESCE(EXCLUDED.email, awara_guests.email), " +     "total_stays = GREATEST(awara_guests.total_stays, EXCLUDED.total_stays), " +     "last_seen_at = GREATEST(awara_guests.last_seen_at, EXCLUDED.last_seen_at)"   ); } async function handleGuestAction(db, req, res, action) {
  if (action === "guest") { const phone = normalizePhone(req.query.phone); if (phone.length !== 10) return res.status(400).json({ error: "Enter a valid 10-digit phone number." }); const guest = await findGuest(db, phone); return res.status(200).json({ ok: true, guest: publicGuest(guest) }); }
  if (action === "guests") { await syncGuestsFromBookings(db); const q = String(req.query.q || "").trim().slice(0, 80); const like = "%" + q + "%"; const result = await db.query("SELECT g.phone, g.name, g.email, g.total_stays, g.last_seen_at, COUNT(b.id)::int AS bookings, MAX(b.check_out) AS last_check_out, COALESCE(SUM(b.amount_inr),0)::int AS total_spent FROM awara_guests g LEFT JOIN awara_bookings b ON RIGHT(REGEXP_REPLACE(COALESCE(b.phone,''), '[^0-9]', '', 'g'), 10) = g.phone AND b.status NOT IN ('cancelled','expired') WHERE ($1 = '' OR g.name ILIKE $2 OR g.phone ILIKE $2 OR COALESCE(g.email,'') ILIKE $2) GROUP BY g.phone, g.name, g.email, g.total_stays, g.last_seen_at ORDER BY g.last_seen_at DESC NULLS LAST LIMIT 200", [q, like]); const total = await db.query("SELECT COUNT(*)::int AS count FROM awara_guests"); return res.status(200).json({ ok: true, totalGuests: total.rows[0].count, guests: result.rows.map((r) => ({ phone: r.phone, name: r.name, email: r.email, totalStays: Math.max(Number(r.total_stays || 0), Number(r.bookings || 0)), bookings: Number(r.bookings || 0), lastCheckOut: r.last_check_out, totalSpent: Number(r.total_spent || 0), lastSeenAt: r.last_seen_at })) }); }   if (action === "birthdays") { await syncGuestsFromBookings(db); const result = await db.query("SELECT *, ((make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Kolkata'))::int, EXTRACT(MONTH FROM date_of_birth)::int, LEAST(EXTRACT(DAY FROM date_of_birth)::int, 28)) - (now() AT TIME ZONE 'Asia/Kolkata')::date + 365) % 365) AS days_until FROM awara_guests WHERE date_of_birth IS NOT NULL ORDER BY days_until ASC"); const guests = result.rows.filter((row) => Number(row.days_until) <= 7).map((row) => Object.assign(publicGuest(row), { daysUntilBirthday: Number(row.days_until), isToday: Number(row.days_until) === 0 })); const total = await db.query("SELECT COUNT(*)::int AS count FROM awara_guests"); return res.status(200).json({ ok: true, totalGuests: total.rows[0].count, guests }); }
  if (action === "unsubscribe") { const phone = normalizePhone(req.query.phone); if (!validUnsubscribeToken(phone, req.query.token)) return res.status(400).send("This unsubscribe link is not valid."); await db.query("UPDATE awara_guests SET promo_opt_in = false WHERE phone = $1", [phone]); res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.status(200).send("<h1>Unsubscribed</h1><p>You will no longer receive promotion emails from Awara Hostels.</p>"); }
  return false;
}
async function handleSendPromo(db, req, res, body) {
  const subject = String(body.subject || "").trim().slice(0, 200); const message = String(body.message || "").trim().slice(0, 5000); if (!subject || !message) return res.status(400).json({ error: "Subject and message are required." });
  const result = await db.query("SELECT * FROM awara_guests WHERE promo_opt_in = true AND email IS NOT NULL AND email <> '' ORDER BY last_seen DESC"); let sent = 0; let failed = 0;
  for (const guest of result.rows) { const link = siteOrigin(req) + "/api/admin-bookings?action=unsubscribe&phone=" + encodeURIComponent(guest.phone) + "&token=" + unsubscribeToken(guest.phone); const text = "Hi " + (guest.name || "there") + ",\n\n" + message + "\n\n- Awara Hostels\n\nYou are receiving this because you stayed with us. To stop promotion emails, unsubscribe here: " + link; try { const outcome = await sendGuestEmail({ to: guest.email, subject, text }); if (outcome.sent) sent += 1; else failed += 1; } catch (error) { failed += 1; } }
  return res.status(200).json({ ok: true, sent, failed, total: result.rows.length });
}
const ACTIVE_BOOKING = "status IN ('confirmed','awaiting_staff','pending_payment')";
async function handleDashboard(db, res) {
  const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
  const summary = await db.query("SELECT (SELECT COUNT(*)::int FROM awara_bookings WHERE check_in = " + today + " AND " + ACTIVE_BOOKING + ") AS check_ins, (SELECT COUNT(*)::int FROM awara_bookings WHERE check_out = " + today + " AND status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out') AS check_outs, (SELECT COALESCE(SUM(guest_count),0)::int FROM awara_bookings WHERE status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out' AND ((check_in <= " + today + " AND check_out >= " + today + ") OR stay_status = 'checked_in')) AS guests_in_house, (SELECT COALESCE(SUM(amount_inr),0)::int FROM awara_payments WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = " + today + ") AS revenue_today, (SELECT COALESCE(SUM(amount_inr),0)::int FROM awara_payments WHERE date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')) AS revenue_month, (SELECT COUNT(*)::int FROM awara_bookings WHERE status NOT IN ('cancelled','expired')) AS total_bookings, (SELECT COALESCE(SUM(GREATEST(b.amount_inr - COALESCE(p.paid,0), 0)),0)::int FROM awara_bookings b LEFT JOIN (SELECT booking_id, SUM(amount_inr) AS paid FROM awara_payments GROUP BY booking_id) p ON p.booking_id = b.id WHERE b.status IN ('confirmed','awaiting_staff','pending_payment')) AS balance_due");
  const istToday = new Date(Date.now() + 19800000).toISOString().slice(0, 10); const free = async (type) => { const day = await availabilityForDay(db, istToday, type); return Math.max(0, Number(day && (day.remaining !== undefined ? day.remaining : day.available)) || 0); }; const availability = { hall: await free("hall"), eightBed: await free("eightBed"), familyDormitory: await free("fourBed"), oneBhk: (await free("cooler")) + (await free("ac")) };
  const row = summary.rows[0]; return res.status(200).json({ ok: true, date: istToday, checkInsToday: row.check_ins, checkOutsToday: row.check_outs, guestsInHouse: row.guests_in_house, availability, revenueToday: row.revenue_today, revenueThisMonth: row.revenue_month, totalBookings: row.total_bookings, balanceDue: row.balance_due });
}
async function handleReport(db, req, res) {
  const period = ["daily", "monthly", "quarterly", "yearly"].includes(req.query.period) ? req.query.period : "daily"; const anchor = /^\d{4}-\d{2}-\d{2}$$/.test(String(req.query.date || "")) ? req.query.date : new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const trunc = period === "daily" ? "day" : period === "monthly" ? "month" : period === "quarterly" ? "quarter" : "year"; const interval = period === "daily" ? "1 day" : period === "monthly" ? "1 month" : period === "quarterly" ? "3 months" : "1 year";
  const range = await db.query("SELECT date_trunc('" + trunc + "', $1::date)::date AS start_date, (date_trunc('" + trunc + "', $1::date) + interval '" + interval + "')::date AS end_date", [anchor]); const start = range.rows[0].start_date; const end = range.rows[0].end_date; const days = Math.max(1, Math.round((new Date(end) - new Date(start)) / 86400000));
  const totals = await db.query("SELECT COUNT(*) FILTER (WHERE status NOT IN ('cancelled','expired'))::int AS bookings, COALESCE(SUM(guest_count) FILTER (WHERE status NOT IN ('cancelled','expired')),0)::int AS guests, COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancellations, COALESCE(SUM(quantity * GREATEST(0, LEAST(check_out, $2::date) - GREATEST(check_in, $1::date))) FILTER (WHERE status = 'confirmed'),0)::int AS occupied_units FROM awara_bookings WHERE check_in < $2::date AND check_out > $1::date", [start, end]);
  const money = await db.query("SELECT COALESCE(SUM(amount_inr),0)::int AS revenue, COALESCE(SUM(amount_inr) FILTER (WHERE kind = 'advance'),0)::int AS advance FROM awara_payments WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (created_at AT TIME ZONE 'Asia/Kolkata')::date < $2::date", [start, end]);
  const balance = await db.query("SELECT COALESCE(SUM(GREATEST(b.amount_inr - COALESCE(p.paid,0),0)),0)::int AS balance FROM awara_bookings b LEFT JOIN (SELECT booking_id, SUM(amount_inr) AS paid FROM awara_payments GROUP BY booking_id) p ON p.booking_id = b.id WHERE b.status IN ('confirmed','awaiting_staff','pending_payment')"); /* Balance due = current outstanding on all active bookings, same definition as the dashboard (not period-filtered). */
  const sources = await db.query("SELECT source, COUNT(*)::int AS bookings FROM awara_bookings WHERE check_in >= $1::date AND check_in < $2::date AND status NOT IN ('cancelled','expired') GROUP BY source", [start, end]); const bySource = { website: 0, offline: 0, makemytrip: 0, goibibo: 0, agoda: 0, "booking.com": 0, hostelworld: 0, other: 0 }; sources.rows.forEach((row) => { bySource[row.source] = Number(row.bookings); });
  const rooms = await db.query("SELECT b.stay_type, COALESCE(SUM(p.amount_inr),0)::int AS revenue FROM awara_payments p JOIN awara_bookings b ON b.id = p.booking_id WHERE (p.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date < $2::date GROUP BY b.stay_type", [start, end]); const revenueByRoomType = {}; rooms.rows.forEach((row) => { revenueByRoomType[row.stay_type] = Number(row.revenue); });
  const capacityPerDay = Object.values(MAX_CAPACITY).reduce((sum, value) => sum + Number(value), 0); const occupancyPercent = Math.min(100, Math.round((Number(totals.rows[0].occupied_units) / (capacityPerDay * days)) * 1000) / 10);
  return res.status(200).json({ ok: true, period, date: anchor, startDate: new Date(start).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10), totalBookings: totals.rows[0].bookings, totalGuests: totals.rows[0].guests, occupancyPercent, totalRevenue: money.rows[0].revenue, advanceReceived: money.rows[0].advance, balanceDue: balance.rows[0].balance, cancellations: totals.rows[0].cancellations, bookingsBySource: bySource, revenueByRoomType });
}
/* Housekeeping: Clean/Dirty/Occupied/Maintenance per room/bed. Kept in this    existing function so no extra serverless function is needed. */ async function handleHousekeeping(db, res, body) {   await db.query("CREATE TABLE IF NOT EXISTS awara_housekeeping (unit_key text PRIMARY KEY, status text NOT NULL DEFAULT 'clean' CHECK (status IN ('clean','dirty','occupied','maintenance')), note text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now())");   if (!body) { const r = await db.query("SELECT unit_key, status, note, updated_at FROM awara_housekeeping ORDER BY unit_key"); const occ = await db.query("SELECT stay_type, COALESCE(SUM(quantity),0)::int AS occupied, ARRAY_AGG(guest_name ORDER BY check_in) AS guest_names FROM awara_bookings WHERE status = 'confirmed' AND COALESCE(stay_status,'booked') <> 'checked_out' AND check_in <= (now() AT TIME ZONE 'Asia/Kolkata')::date AND check_out >= (now() AT TIME ZONE 'Asia/Kolkata')::date GROUP BY stay_type"); const occupancy = {}; for (const row of occ.rows) occupancy[row.stay_type] = { occupied: Number(row.occupied || 0), guestNames: row.guest_names || [] }; return res.status(200).json({ ok: true, units: r.rows, occupancy }); }   const unitKey = String(body.unit_key || ""); const status = String(body.status || ""); const note = String(body.note || "").slice(0, 200);   if (!/^(hall|fourBed|eightBed|cooler|ac|twoBhk)-[0-9]{1,2}$/.test(unitKey) || !["clean","dirty","occupied","maintenance"].includes(status)) return res.status(400).json({ error: "Choose a valid room/bed and status." });   const r = await db.query("INSERT INTO awara_housekeeping (unit_key,status,note,updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (unit_key) DO UPDATE SET status=EXCLUDED.status, note=EXCLUDED.note, updated_at=now() RETURNING unit_key,status,note,updated_at", [unitKey, status, note]);   return res.status(200).json({ ok: true, unit: r.rows[0] }); } module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "https://www.awarahostels.com");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    return res.status(204).end();
  }
  const isUnsubscribe = req.method === "GET" && req.query && req.query.action === "unsubscribe"; if (!isUnsubscribe && !getAdminKey(req)) return res.status(401).json({ error: "Awara staff sign-in required." });
  let database;
  try {
    database = getPool();
    await ensureSchema(database);
    const db = database;
    if (req.method === "GET") {
      if (["guest", "guests", "birthdays", "unsubscribe"].includes(req.query.action)) return await handleGuestAction(db, req, res, req.query.action); if (req.query.action === "housekeeping") return await handleHousekeeping(db, res, null); if (req.query.action === "dashboard") return await handleDashboard(db, res); if (req.query.action === "report") return await handleReport(db, req, res);
      if (req.query.action === "id-photo") {
        const reference = String(req.query.reference || "").trim();
        if (!reference) return res.status(400).json({ error: "Booking reference is required." });
        const photo = await db.query(
          "SELECT file_name AS \"fileName\", mime_type AS \"mimeType\", image_data AS \"imageBase64\", uploaded_at AS \"uploadedAt\" FROM awara_booking_ids WHERE booking_reference=$1 ORDER BY uploaded_at DESC LIMIT 1",
          [reference],
        );
        if (!photo.rows.length) return res.status(404).json({ error: "No ID photo saved for this booking." });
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
                  source, status, payer_country AS "payerCountry", amount_inr AS "amountInr", amount_usd AS "amountUsd", payment_provider AS "paymentProvider", payment_method AS "paymentMethod",
                  payment_capture_id AS "captureId", expires_at AS "expiresAt", created_at AS "createdAt",
                  stay_status AS "stayStatus", id_type AS "idType", (id_verified_at IS NOT NULL) AS "idVerified",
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
          const recorded = history.reduce((sum, payment) => sum + Number(payment.amount), 0);
          const paidTotal = booking.paymentProvider === "paypal" && booking.status === "confirmed" ? Math.max(recorded, total) : recorded;
          return { ...booking, payments: history, paidTotal, balanceDue: Math.max(0, total - paidTotal) };
        });
        return res.status(200).json({ bookings: enriched, inventory });
      } finally { client.release(); }
    }
    if (req.method !== "POST" && req.method !== "PATCH") return res.status(405).json({ error: "Method not allowed." });
    const body = req.body || {};
    if (body.action === "set-housekeeping") return await handleHousekeeping(db, res, body); if (body.action === "send-promo") return await handleSendPromo(db, req, res, body);
    if (body.action === "upload-id") {
        const reference = String(body.reference || "").trim();
        const fileName = String(body.fileName || "guest-id.jpg").trim().slice(0, 200) || "guest-id.jpg";
        const mimeType = String(body.mimeType || "").trim().toLowerCase();
        const imageBase64 = String(body.imageBase64 || "").trim();
        if (!reference) return res.status(400).json({ error: "Booking reference is required." });
        if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) return res.status(400).json({ error: "ID photo must be a JPEG, PNG or WebP image." });
        if (!imageBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) return res.status(400).json({ error: "ID photo data is missing or invalid." });
        if (imageBase64.length > 3000000) return res.status(413).json({ error: "ID photo is too large. Please use a smaller photo (under about 2.2 MB)." });
        const booking = await db.query("SELECT reference FROM awara_bookings WHERE reference=$1", [reference]);
        if (!booking.rows.length) return res.status(404).json({ error: "Booking not found for this reference." });
        const saved = await db.query(
          "INSERT INTO awara_booking_ids (booking_reference, file_name, mime_type, image_data) VALUES ($1,$2,$3,$4) RETURNING uploaded_at AS \"uploadedAt\"",
          [reference, fileName, mimeType, imageBase64],
        );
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
        if (!booking || booking.status === "cancelled") { await client.query("ROLLBACK"); return res.status(404).json({ error: "Booking not found or cancelled." }); }
        const receipt = await insertPayment(client, { bookingId: booking.id, totalAmount: Number(booking.amountInr), amountPaid: amount, method, note: body.note });
        const totals = await client.query("SELECT COALESCE(SUM(amount_inr),0)::numeric AS paid FROM awara_payments WHERE booking_id=$1::uuid", [booking.id]);
        const paidTotal = Number(totals.rows[0].paid);
        const minimumAdvance = Math.ceil(Number(booking.amountInr) * 0.25);
        const canConfirm = booking.status === "awaiting_staff" && booking.payer_country === "IN" && booking.expires_at && new Date(booking.expires_at).getTime() > Date.now() && paidTotal >= minimumAdvance;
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
      return res.status(200).json(result.rows[0]);
    }
    if (body.action === "set-inventory") {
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
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${day}:${["cooler","ac","twoBhk"].includes(stayType) ? "private_rooms" : stayType}`]);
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
      const totalAmount = Number(body.totalAmount);
      const amountPaid = Number(body.amountPaid || 0);
      const paymentMethod = String(body.paymentMethod || "");
      const guestLimit = { hall: 4, fourBed: 4, eightBed: 8, cooler: 2, ac: 3, twoBhk: 8 }[stayType];
      if (!TYPES.has(stayType) || !dayList.length || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CAPACITY[stayType] || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > guestLimit || (['hall','fourBed','eightBed'].includes(stayType) && guestCount > quantity) || (['cooler','ac','twoBhk'].includes(stayType) && quantity !== 1) || !SOURCES.has(source) || !Number.isFinite(totalAmount) || totalAmount < 0 || !Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > totalAmount || (amountPaid > 0 && !PAYMENT_METHODS.has(paymentMethod))) {
        return res.status(400).json({ error: "Check the dates, accommodation, guest count and booking source." });
      }
      const guestPhone = normalizePhone(body.phone); const isOta = OTA_SOURCES.has(source); if (!isOta && !String(body.phone || "").trim()) return res.status(400).json({ error: "Guest phone is required for offline / walk-in bookings." }); const guestDob = validDob(body.dateOfBirth); if (guestDob === undefined) return res.status(400).json({ error: "Enter a valid date of birth." }); const existingGuest = guestPhone ? await findGuest(db, guestPhone) : null; const idPhoto = body.idPhoto && typeof body.idPhoto === "object" ? body.idPhoto : null; const idImage = idPhoto ? String(idPhoto.imageBase64 || "").trim() : ""; const idMime = idPhoto ? String(idPhoto.mimeType || "image/jpeg").trim().toLowerCase() : ""; if (!isOta && !idImage && !(existingGuest && existingGuest.id_photo_reference)) return res.status(400).json({ error: "ID photo is required for offline / walk-in bookings. Please add the guest ID photo before saving." }); if (idImage && (!["image/jpeg", "image/png", "image/webp"].includes(idMime) || !/^[A-Za-z0-9+/=]+$/.test(idImage) || idImage.length > 3000000)) return res.status(400).json({ error: "ID photo must be a JPEG, PNG or WebP image under about 2.2 MB." });
      const bookingId = crypto.randomUUID();
      const reference = `AWR-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        for (const day of dayList) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${day}:${["cooler","ac","twoBhk"].includes(stayType) ? "private_rooms" : stayType}`]);
        for (const day of dayList) {
          const availability = await availabilityForDay(client, day, stayType);
          if (availability.remaining < quantity) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `Inventory is already full on ${day}. Update that date’s capacity first if this is an existing OTA/offline booking.` });
          }
        }
        await client.query(
          `INSERT INTO awara_bookings(id,reference,stay_type,check_in,check_out,quantity,guest_count,guest_name,phone,note,source,status,amount_inr,payment_method)
           VALUES($1::uuid,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,'confirmed',$12,$13)`,
          [bookingId, reference, stayType, body.checkIn, body.checkOut, quantity, guestCount, String(body.guestName || "OTA / offline guest").trim().slice(0,100), String(body.phone || "").trim().slice(0,30), String(body.note || "").trim().slice(0,500), source, totalAmount, amountPaid ? paymentMethod : null],
        );
        let idReference = existingGuest ? existingGuest.id_photo_reference : null; if (idImage) { await client.query("INSERT INTO awara_booking_ids (booking_reference, file_name, mime_type, image_data) VALUES ($1,$2,$3,$4)", [reference, String(idPhoto.fileName || "guest-id.jpg").trim().slice(0, 200) || "guest-id.jpg", idMime, idImage]); idReference = reference; } if (guestPhone.length === 10) await upsertGuest(client, { phone: guestPhone, name: String(body.guestName || "").trim(), email: String(body.guestEmail || "").trim(), dateOfBirth: guestDob, idPhotoReference: idReference });
        let receipt = null;
        if (amountPaid > 0) receipt = await insertPayment(client, { bookingId, totalAmount, amountPaid, method: paymentMethod, note: "Initial payment" });
        await client.query("COMMIT");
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
        const payments = await client.query("SELECT COALESCE(SUM(amount_inr),0)::numeric AS paid FROM awara_payments WHERE booking_id=$1::uuid", [booking.id]);
        const paidTotal = Number(payments.rows[0].paid);
        const minimumAdvance = Math.ceil(Number(booking.amountInr || 0) * 0.25);
        if (!minimumAdvance || paidTotal < minimumAdvance) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: `Record and verify at least ₹${minimumAdvance.toLocaleString("en-IN")} before confirming this booking.` });
        }
        const dayList = isoDays(booking.checkIn, booking.checkOut);
        for (const day of dayList) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${day}:${["cooler","ac","twoBhk"].includes(booking.stayType) ? "private_rooms" : booking.stayType}`]);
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
      const reference = String(body.reference || "").trim();
      const result = await db.query(
        `UPDATE awara_bookings SET status='cancelled', updated_at=now()
          WHERE reference=$1 AND (status IN ('awaiting_staff','pending_payment','expired') OR (status='confirmed' AND source <> 'website' AND payment_capture_id IS NULL))
          RETURNING reference`, [reference],
      );
      if (!result.rowCount) return res.status(409).json({ error: "Paid online bookings need payment review before cancellation. Check the payment provider first." });
      return res.status(200).json({ reference, status: "cancelled" });
    }
    return res.status(400).json({ error: "Choose a supported staff action." });
  } catch (error) {
    console.error("[admin-bookings]", error && error.message ? error.message : "database error");
    return res.status(503).json({ error: "Staff booking service is temporarily unavailable." });
  } finally {
    if (database) await database.end().catch(() => {});
  }
};
