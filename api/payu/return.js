const { ensureSchema, getPool } = require("../../lib/booking-store");
const { verifyPayment } = require("../../lib/payu");
const { buildReceiptPdf, sendPaymentReceiptEmail } = require("../../lib/booking-receipt");

function safeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function messagePage(res, title, message, reference = "") {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(200).send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeHtml(title)} | Awara Hostels</title><style>body{font:16px/1.6 system-ui,sans-serif;background:#fbf8f1;color:#1d2741;margin:0;padding:7vh 18px}.card{max-width:620px;margin:auto;background:#fff;border:1px solid #e6dcc6;border-radius:18px;padding:32px;box-shadow:0 12px 40px #111a3610}h1{color:#111a36}a{color:#111a36}</style><main class="card"><strong>AWARA HOSTELS &amp; DORMITORY</strong><h1>${safeHtml(title)}</h1><p>${safeHtml(message)}</p>${reference ? `<p><b>Booking reference:</b> ${safeHtml(reference)}</p>` : ""}<p>If you need help, contact Awara on <a href="https://wa.me/918933013188">WhatsApp +91 89330 13188</a>.</p><p><a href="https://www.awarahostels.com/">Return to Awara Hostels</a></p></main></html>`);
}

module.exports = async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).end("Method not allowed.");
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const txnId = String(req.query?.txnId || req.query?.txnid || body.txnId || body.txnid || "").trim();
  if (!/^[A-Za-z0-9_-]{8,50}$/.test(txnId)) return messagePage(res, "Payment not verified", "We could not match this payment return to a booking. Please contact Awara before travelling.");

  let database;
  let client;
  try {
    database = getPool();
    await ensureSchema(database);
    const initial = await database.query(
      `SELECT id, reference, status, payment_provider AS "paymentProvider", payment_order_id AS "paymentOrderId",
              payment_capture_id AS "paymentCaptureId", amount_inr::text AS "amountInr", expires_at AS "expiresAt"
         FROM awara_bookings WHERE payment_order_id=$1 AND payment_provider='payu'`,
      [txnId],
    );
    if (!initial.rowCount) return messagePage(res, "Booking not found", "This PayU transaction is not linked to an Awara booking. Please contact Awara.");

    const verified = await verifyPayment(txnId);
    const verifiedTxnId = String(verified?.txnId || "");
    const verifiedAmount = Number(verified?.amount);
    if (verifiedTxnId !== txnId || String(verified?.status || "").toLowerCase() !== "success" || !Number.isFinite(verifiedAmount)) {
      return messagePage(res, "Payment not confirmed", "PayU has not verified a successful payment for this booking. No booking confirmation was issued.", initial.rows[0].reference);
    }
    const expectedAmount = Number(initial.rows[0].amountInr);
    if (Math.round(verifiedAmount * 100) !== Math.round(expectedAmount * 100)) {
      console.error("[payu-amount-mismatch] verified transaction amount did not match booking");
      return messagePage(res, "Payment needs review", "PayU reported an amount that does not match the booking total. Please contact Awara with your booking reference.", initial.rows[0].reference);
    }
    const providerReference = String(verified.mihpayId || "").trim();
    if (!providerReference) return messagePage(res, "Payment needs review", "PayU verified the transaction but did not return its payment reference. Please contact Awara.", initial.rows[0].reference);

    let booking;
    let payment;
    let paidTotal = 0;
    let bookingConfirmed = false;
    client = await database.connect();
    await client.query("BEGIN");
    try {
      const locked = await client.query(
        `SELECT id, reference, status, payment_provider AS "paymentProvider", payment_order_id AS "paymentOrderId",
                payment_capture_id AS "paymentCaptureId", amount_inr::text AS "amountInr", expires_at AS "expiresAt",
                stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut", quantity,
                guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone, source
           FROM awara_bookings WHERE id=$1::uuid FOR UPDATE`,
        [initial.rows[0].id],
      );
      booking = locked.rows[0];
      if (!booking || booking.paymentProvider !== "payu" || booking.paymentOrderId !== txnId || Math.round(Number(booking.amountInr) * 100) !== Math.round(verifiedAmount * 100)) {
        await client.query("ROLLBACK");
        return messagePage(res, "Payment needs review", "The verified payment no longer matches the booking record. Please contact Awara.", initial.rows[0].reference);
      }
      const alreadyRecorded = await client.query("SELECT receipt_number AS \"receiptNumber\", amount_inr AS amount, method, kind, provider_reference AS \"providerReference\", created_at AS \"createdAt\", receipt_email_sent_at AS \"emailSentAt\" FROM awara_payments WHERE provider_reference=$1", [providerReference]);
      if (!alreadyRecorded.rowCount) {
        const stillInHold = booking.status === "pending_payment" && booking.expiresAt && new Date(booking.expiresAt).getTime() > Date.now();
        const newStatus = stillInHold ? "confirmed" : booking.status === "pending_payment" ? "expired" : booking.status;
        const updated = await client.query(
          `UPDATE awara_bookings SET status=$2, payment_capture_id=$3,
                  expires_at=CASE WHEN $2='confirmed' THEN NULL ELSE expires_at END, updated_at=now()
            WHERE id=$1::uuid AND payment_provider='payu' AND payment_order_id=$4
            RETURNING status, payment_capture_id AS "paymentCaptureId"`,
          [booking.id, newStatus, providerReference, txnId],
        );
        booking.status = updated.rows[0]?.status || booking.status;
        booking.paymentCaptureId = updated.rows[0]?.paymentCaptureId || providerReference;
        const sequence = await client.query("SELECT nextval('awara_receipt_sequence')::text AS value");
        const receiptNumber = `AWR-${new Date().getFullYear()}-${String(sequence.rows[0].value).padStart(6, "0")}`;
        await client.query(
          `INSERT INTO awara_payments(booking_id,receipt_number,amount_inr,method,kind,provider_reference,note)
           VALUES($1::uuid,$2,$3,'payu','full',$4,'PayU payment verified online') ON CONFLICT(provider_reference) DO NOTHING`,
          [booking.id, receiptNumber, verifiedAmount, providerReference],
        );
      } else {
        payment = alreadyRecorded.rows[0];
      }
      const storedPayment = payment || (await client.query(
        `SELECT receipt_number AS "receiptNumber", amount_inr AS amount, method, kind, provider_reference AS "providerReference", created_at AS "createdAt", receipt_email_sent_at AS "emailSentAt"
           FROM awara_payments WHERE provider_reference=$1`, [providerReference],
      )).rows[0];
      payment = storedPayment;
      const totals = await client.query("SELECT COALESCE(SUM(amount_inr),0)::numeric AS paid FROM awara_payments WHERE booking_id=$1::uuid", [booking.id]);
      paidTotal = Number(totals.rows[0]?.paid || 0);
      bookingConfirmed = booking.status === "confirmed" && booking.paymentCaptureId === providerReference;
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
      client = null;
    }

    const balanceDue = Math.max(0, Number(booking.amountInr) - paidTotal);
    const pdfBuffer = await buildReceiptPdf({ booking, payment, paidTotal, balanceDue });
    if (!payment.emailSentAt) {
      try {
        const delivery = await sendPaymentReceiptEmail({ booking, payment, pdfBuffer, paidTotal, balanceDue });
        if (delivery.sent) await database.query("UPDATE awara_payments SET receipt_email_sent_at=now() WHERE provider_reference=$1 AND receipt_email_sent_at IS NULL", [providerReference]);
      } catch (emailError) {
        console.error("[payu-receipt-email] send failed", emailError?.code || "email provider error");
      }
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="Awara-Receipt-${String(payment.receiptNumber).replace(/[^A-Za-z0-9-]/g, "-")}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    return res.status(200).send(pdfBuffer);
  } catch (error) {
    console.error("[payu-return] verification or receipt failed", error?.code || "request error");
    return messagePage(res, "Payment needs review", "We could not finish verifying this payment automatically. Please contact Awara and share your booking reference.");
  } finally {
    if (client) client.release();
    if (database) await database.end().catch(() => {});
  }
};

