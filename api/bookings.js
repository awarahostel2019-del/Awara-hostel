const crypto = require("node:crypto");
const { ensureSchema, getPool, isoDays, availabilityForDays } = require("../lib/booking-store");
const { signQuote } = require("../lib/paypal");
const { getUsdInrRate, toUsd } = require("../lib/fx");
const { createCheckout: createPayUCheckout, isConfigured: isPayUConfigured } = require("../lib/payu");
const { sendBookingRequestAlert } = require("../lib/booking-receipt");

const ROOMS = Object.freeze({
  hall: { name: "Hall Dormitory", rate: 250, kind: "beds", max: 4, maxGuests: 4 },
  fourBed: { name: "Family Dormitory (Full)", rate: 1499, kind: "rooms", max: 1, maxGuests: 4 },
  eightBed: { name: "8-Bed Mixed Dormitory", rate: 400, kind: "beds", max: 8, maxGuests: 8 },
  cooler: { name: "1BHK Cooler Room", rate: 999, kind: "rooms", max: 1, maxGuests: 2 },
  ac: { name: "1BHK AC Room", rate: 1500, kind: "rooms", max: 1, maxGuests: 3 },
  twoBhk: { name: "2BHK Entire Room", rate: 2999, kind: "rooms", max: 1, maxGuests: 8 },
});

function clean(value, length) { return String(value || "").trim().slice(0, length); }
function makeReference() {
  const d = new Date();
  const date = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth()+1).padStart(2,"0")}${String(d.getUTCDate()).padStart(2,"0")}`;
  return `AWR-${date}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const origin = req.headers.origin;
  if (origin && !["https://awarahostels.com", "https://www.awarahostels.com"].includes(origin)) return res.status(403).json({ error: "Request origin not allowed." });
  if (req.method === "GET") {
    const { from = "", to = "", stayType = "" } = req.query || {};
    if (!ROOMS[String(stayType)]) return res.status(400).json({ error: "Choose a valid accommodation." });
    const days = isoDays(String(from), String(to));
    if (!days.length) return res.status(400).json({ error: "Choose valid dates for a stay of up to 90 nights." });
    let db;
    let client;
    try {
      db = getPool();
      await ensureSchema(db);
      client = await db.connect();
      const availability = await availabilityForDays(client, days, stayType);
      return res.status(200).json({ stayType, availability });
    } catch (error) {
      console.error("[availability-check]", error && error.message ? error.message : "database error");
      return res.status(503).json({ error: "Live availability is temporarily unavailable." });
    } finally {
      if (client) client.release();
      if (db) await db.end().catch(() => {});
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const body = req.body || {};
  if (String(body.website || "").trim()) return res.status(400).json({ error: "Booking could not be accepted. Please message us on WhatsApp." });
  const startedAt = Number(body.startedAt || 0);
  if (startedAt && Date.now() - startedAt < 2000) return res.status(400).json({ error: "Please take a moment to check your details, then try again." });
  const room = ROOMS[String(body.stayType || "")];
  if (!room) return res.status(400).json({ error: "Choose a valid room type." });
  const checkIn = clean(body.checkIn, 10);
  const checkOut = clean(body.checkOut, 10);
  const days = isoDays(checkIn, checkOut);
  if (!days.length) return res.status(400).json({ error: "Choose valid dates for a stay of up to 90 nights." });
  const nights = days.length;
  const guestName = clean(body.name, 100);
  const guestEmail = clean(body.email, 254).toLowerCase();
  const phone = clean(body.phone, 30);
  const rawNote = clean(body.note, 500); const dormPreference = body.stayType === "hall" ? clean(body.dormPreference, 10).toLowerCase() : ""; const preferenceLabel = dormPreference === "boys" ? "Boys" : dormPreference === "girls" ? "Girls" : ""; const note = preferenceLabel ? (`Hall area preference: ${preferenceLabel}` + (rawNote ? `; ${rawNote}` : "")).slice(0, 500) : rawNote;
  const country = clean(body.payerCountry, 3).toUpperCase();
  const quantity = room.kind === "beds" ? Number(body.quantity) : 1;
  const guests = Number(body.guests);
  if (guestName.length < 2 || !/^\+?[0-9 ()-]{8,30}$/.test(phone)) return res.status(400).json({ error: "Enter your name and a valid phone number." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) return res.status(400).json({ error: "Enter a valid email address." });
  if (!Number.isInteger(guests) || guests < 1 || guests > room.maxGuests) return res.status(400).json({ error: `This accommodation allows 1 to ${room.maxGuests} guests.` });
  if (room.kind === "beds" && (!Number.isInteger(quantity) || quantity < 1 || quantity > room.max)) return res.status(400).json({ error: `Choose 1 to ${room.max} beds.` });
  if (room.kind === "beds" && guests > quantity) return res.status(400).json({ error: "Choose at least one bed for each guest." });
  if (room.kind === "rooms" && quantity !== 1) return res.status(400).json({ error: "Choose one private room." });
  if (!["IN", "INT"].includes(country)) return res.status(400).json({ error: "Choose a valid payment country." });
  const twoBhkNeedsStaff = body.stayType === "twoBhk";
  const domesticPayuReady = country === "IN" && !twoBhkNeedsStaff && isPayUConfigured({ liveOnly: true });
  const domesticNeedsStaff = country === "IN" && !domesticPayuReady;
  if (!twoBhkNeedsStaff && !domesticNeedsStaff && (!process.env.PAYPAL_CLIENT_ID || !process.env.PAYPAL_CLIENT_SECRET || !process.env.PAYPAL_ADMIN_KEY || process.env.PAYPAL_ENV !== "live")) return res.status(503).json({ error: "International online payment is temporarily unavailable. Please contact Awara." });
  const nightlyRate = body.stayType === "twoBhk" && guests >= 6 ? 3500 : room.rate;
  const amountInr = nightlyRate * quantity * nights;
  const paymentCurrency = country === "IN" ? "INR" : "USD";
  const needsStaff = twoBhkNeedsStaff || domesticNeedsStaff;
  let fx = null;
  let amountUsd = null;
  if (paymentCurrency === "USD" && !needsStaff) {
    try {
      fx = await getUsdInrRate();
      amountUsd = toUsd(amountInr, fx.inrPerUsd);
    } catch (error) {
      console.error("[booking-fx]", error && error.message ? error.message : "rate service error");
      return res.status(503).json({ error: "A current exchange rate could not be confirmed. No payment was taken; please try again shortly." });
    }
  }
  const reference = makeReference();
  const bookingId = crypto.randomUUID();
  const status = needsStaff ? "awaiting_staff" : "pending_payment";
  const expiresAt = new Date(Date.now() + (needsStaff ? 24 : 0.25) * 3600000);
  let db;
  let client;
  try {
    db = getPool();
    await ensureSchema(db);
    const ip = String((req.headers["x-forwarded-for"] || "").split(",")[0] || "unknown").trim();
    const ipHash = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32);
    const contactHash = crypto.createHash("sha256").update(guestEmail + "|" + phone.replace(/\D/g, "")).digest("hex").slice(0, 32);
    const recent = await db.query("SELECT COUNT(*)::int AS c FROM awara_booking_attempts WHERE (ip_hash=$1 OR contact_hash=$2) AND created_at > now() - interval '1 hour'", [ipHash, contactHash]);
    if (recent.rows[0].c >= 5) return res.status(429).json({ error: "Too many booking requests in the last hour. Please message us on WhatsApp (+91 89330 13188)." });
    const dupe = await db.query("SELECT reference FROM awara_bookings WHERE guest_email=$1 AND stay_type=$2 AND check_in=$3::date AND check_out=$4::date AND status IN ('awaiting_staff','pending_payment') AND (expires_at IS NULL OR expires_at>now()) LIMIT 1", [guestEmail, body.stayType, checkIn, checkOut]);
    if (dupe.rows.length) return res.status(409).json({ error: "A booking request for these dates is already with us (" + dupe.rows[0].reference + "). Please wait for our reply or message us on WhatsApp." });
    await db.query("INSERT INTO awara_booking_attempts(ip_hash,contact_hash) VALUES($1,$2)", [ipHash, contactHash]);
    client = await db.connect();
    await client.query("BEGIN");
    for (const day of days) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${day}:${["cooler","ac","twoBhk"].includes(body.stayType) ? "private_rooms" : body.stayType}`]);
    const availability = await availabilityForDays(client, days, body.stayType);
    for (const available of availability) {
      if (available.remaining < quantity) throw Object.assign(new Error("Those dates are no longer available. Choose fewer beds or different dates."), { publicStatus: 409 });
    }
    await client.query(
      `INSERT INTO awara_bookings (id, reference, stay_type, check_in, check_out, quantity, guest_count, guest_name, guest_email, payer_country, phone, note, status, amount_inr, amount_usd, fx_rate, fx_checked_at, payment_provider, expires_at)
       VALUES ($1::uuid,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [bookingId, reference, body.stayType, checkIn, checkOut, quantity, guests, guestName, guestEmail, country, phone, note, status, amountInr, amountUsd, fx && fx.inrPerUsd, fx && fx.checkedAt, needsStaff ? (country === "IN" ? "manual" : "paypal") : (country === "IN" ? "payu" : "paypal"), expiresAt.toISOString()],
    );
    await client.query("COMMIT");
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.publicStatus) return res.status(error.publicStatus).json({ error: error.message });
    if (error.code === "40001") return res.status(409).json({ error: "Availability just changed. Please refresh and try again." });
    console.error("[booking-create]", error && error.message ? error.message : "database error");
    return res.status(503).json({ error: "Booking is temporarily unavailable. Please contact Awara." });
  } finally {
    if (client) client.release();
    if (db) await db.end().catch(() => {});
  }

  try {
    await sendBookingRequestAlert({ booking: { reference, status, guestName, guestEmail, phone, stayType: body.stayType, checkIn, checkOut, quantity, guestCount: guests, amountInr, note } });
  } catch (alertError) {
    console.error("[booking-request-alert] send failed", alertError && alertError.code ? alertError.code : "email provider error");
  }
  if (domesticPayuReady) {
    let payuDatabase;
    try {
      const { invoiceNumber, paymentUrl } = await createPayUCheckout({
        booking: { reference, guest_name: guestName, guest_email: guestEmail, phone, amount_inr: amountInr },
        siteUrl: "https://awarahostels.com",
        expiresAt,
      });
      payuDatabase = getPool();
      const saved = await payuDatabase.query(
        `UPDATE awara_bookings SET payment_order_id=$2, updated_at=now()
          WHERE id=$1::uuid AND status='pending_payment' AND payment_provider='payu' AND expires_at>now()
          RETURNING reference`,
        [bookingId, invoiceNumber],
      );
      if (!saved.rowCount) throw new Error("PayU checkout was created but the booking hold could not be saved.");
      return res.status(201).json({ status: "pending_payment", reference, amountInr, currency: "INR", paymentProvider: "PayU", minimumPaymentInr: Math.ceil(amountInr * 0.25), expiresAt: expiresAt.toISOString(), paymentUrl });
    } catch (error) {
      console.error("[payu-checkout-create]", error && error.message ? error.message : "checkout error");
      const cleanupDb = payuDatabase || getPool();
      let manualFallbackReady = false;
      try {
        const fallback = await cleanupDb.query(
          `UPDATE awara_bookings SET status='awaiting_staff', payment_provider='manual', payment_order_id=NULL,
                  expires_at=now()+interval '24 hours', updated_at=now()
            WHERE id=$1::uuid AND status='pending_payment' AND payment_provider='payu' RETURNING reference`,
          [bookingId],
        );
        manualFallbackReady = Boolean(fallback.rowCount);
      } catch (cleanupError) {
        console.error("[payu-booking-cleanup] could not release hold", cleanupError && cleanupError.message ? cleanupError.message : "database error");
      } finally {
        if (!payuDatabase) await cleanupDb.end().catch(() => {});
      }
      if (manualFallbackReady) {
        const fallbackExpiry = new Date(Date.now() + 24 * 3600000);
        const message = `Hello Awara, I submitted booking request ${reference}.\nAccommodation: ${room.name}\nDates: ${checkIn} to ${checkOut} (${nights} nights)\nGuests: ${guests}\nEstimated total: ₹${amountInr.toLocaleString("en-IN")}\nName: ${guestName}\nPhone: ${phone}`;
        return res.status(201).json({ status: "awaiting_staff", reference, amountInr, currency: "INR", expiresAt: fallbackExpiry.toISOString(), reason: "PayU could not start checkout, so no payment was taken. Awara staff will check availability and contact you.", whatsappUrl: `https://wa.me/918933013188?text=${encodeURIComponent(message)}` });
      }
      return res.status(503).json({ error: "PayU could not start checkout. No payment was taken; please try again or contact Awara." });
    } finally {
      if (payuDatabase) await payuDatabase.end().catch(() => {});
    }
  }

  if (needsStaff) {
    const reason = twoBhkNeedsStaff
      ? "2BHK needs staff confirmation because it combines both 1BHK rooms."
      : "Domestic online payment is not active yet. Awara staff will confirm availability and arrange payment with you.";
    const message = `Hello Awara, I submitted booking request ${reference}.\nAccommodation: ${room.name}\nDates: ${checkIn} to ${checkOut} (${nights} nights)\nGuests: ${guests}\nEstimated total: ₹${amountInr.toLocaleString("en-IN")}\nName: ${guestName}\nPhone: ${phone}`;
    return res.status(201).json({ status, reference, amountInr, currency: "INR", expiresAt: expiresAt.toISOString(), reason, whatsappUrl: `https://wa.me/918933013188?text=${encodeURIComponent(message)}` });
  }
  const quote = {
    iss: "awara", quoteId: crypto.randomBytes(12).toString("hex"), bookingId, reference,
    amount: amountUsd, amountInr: String(amountInr), fxRate: String(fx.inrPerUsd),
    currency: "USD", exp: Math.floor(expiresAt.getTime() / 1000),
  };
  try {
    const token = signQuote(quote);
    return res.status(201).json({ status, reference, amountInr, amountUsd, currency: "USD", fxRate: fx.inrPerUsd, fxCheckedAt: fx.checkedAt, expiresAt: expiresAt.toISOString(), paymentUrl: `https://www.awarahostels.com/pay.html?q=${encodeURIComponent(token)}` });
  } catch (error) {
    console.error("[booking-quote]", error && error.message ? error.message : "signing error");
    const cleanupDb = getPool();
    try { await cleanupDb.query("UPDATE awara_bookings SET status='cancelled', updated_at=now() WHERE id=$1::uuid AND status='pending_payment'", [bookingId]); }
    catch (cleanupError) { console.error("[booking-cleanup] could not release hold", cleanupError && cleanupError.message ? cleanupError.message : "database error"); }
    finally { await cleanupDb.end().catch(() => {}); }
    return res.status(503).json({ error: "Could not prepare secure checkout. No payment was taken." });
  }
};

