const { ensureSchema, getPool, isoDays, availabilityForDays } = require("./booking-store");
const { fetchPaymentLink } = require("./payu");
const { buildReceiptPdf, sendPaymentReceiptEmail } = require("./booking-receipt");

function safeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function messagePage(res, title, message, reference = "") {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(200).send("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" + safeHtml(title) + " | Awara Hostels</title><style>body{font:16px/1.6 system-ui,sans-serif;background:#fbf8f1;color:#1d2741;margin:0;padding:7vh 18px}.card{max-width:620px;margin:auto;background:#fff;border:1px solid #e6dcc6;border-radius:18px;padding:32px;box-shadow:0 12px 40px #111a3610}h1{color:#111a36}a{color:#111a36}</style><main class=\"card\"><strong>AWARA HOSTELS &amp; DORMITORY</strong><h1>" + safeHtml(title) + "</h1><p>" + safeHtml(message) + "</p>" + (reference ? "<p><b>Booking reference:</b> " + safeHtml(reference) + "</p>" : "") + "<p>If you need help, contact Awara on <a href=\"https://wa.me/918933013188\">WhatsApp +91 89330 13188</a>.</p><p><a href=\"https://www.awarahostels.com/\">Return to Awara Hostels</a></p></main></html>");
}

function numeric(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const result = Number(value);
  return Number.isFinite(result) ? result : NaN;
}

module.exports = async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).end("Method not allowed.");
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const invoice = String(req.query?.invoiceNumber || req.query?.invoiceId || body.invoiceNumber || body.invoiceId || "").trim();
  if (!/^AWR[A-F0-9]{22}$/.test(invoice)) {
    return messagePage(res, "Payment not verified", "We could not match this PayU payment link to a booking. Please contact Awara before travelling.");
  }

  let database;
  let client;
  try {
    database = getPool();
    await ensureSchema(database);
    const initial = await database.query(
      \`SELECT id, reference, status, payment_provider AS "paymentProvider", payment_order_id AS "paymentOrderId",
              payment_capture_id AS "paymentCaptureId", amount_inr::text AS "amountInr", expires_at AS "expiresAt",
              stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut", quantity,
              guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone
         FROM awara_bookings WHERE payment_order_id=$1 AND payment_provider='payu'\`,
      [invoice],
    );
    if (!initial.rowCount) return messagePage(res, "Booking not found", "This PayU payment link is not linked to an Awara booking. Please contact Awara.");

    // Never trust the browser redirect as proof of payment; fetch the link from PayU.
    const response = await fetchPaymentLink(invoice);
    const link = response && response.result;
    if (Number(response && response.status) !== 0 || !link || String(link.invoiceNumber || "") !== invoice) {
      return messagePage(res, "Payment needs review", "PayU could not verify this payment link. Please contact Awara with your booking reference.", initial.rows[0].reference);
    }

    const expectedAmount = numeric(initial.rows[0].amountInr);
    const linkAmount = numeric(link.totalAmount ?? link.subAmount);
    const collectedAmount = numeric(link.totalAmountCollected ?? link.totalRevenue ?? link.summary?.totalRevenue ?? 0);
    if (!Number.isFinite(expectedAmount) || !Number.isFinite(linkAmount) ||
        Math.round(expectedAmount * 100) !== Math.round(linkAmount * 100)) {
      console.error("[payu-amount-mismatch] payment-link total did not match booking");
      return messagePage(res, "Payment needs review", "The PayU payment-link amount does not match the booking total. Please contact Awara with your booking reference.", initial.rows[0].reference);
    }
    if (!Number.isFinite(collectedAmount) || collectedAmount <= 0 ||
        Math.round(collectedAmount * 100) > Math.round(expectedAmount * 100)) {
      return messagePage(res, "Payment not confirmed", "PayU has not reported a valid successful payment for this booking. No booking confirmation was issued.", initial.rows[0].reference);
    }

    const providerReference = "PAYU-LINK-" + invoice;
    let booking;
    let payment;
    let paidTotal = 0;
    client = await database.connect();
    await client.query("BEGIN");
    try {
      const locked = await client.query(
        \`SELECT id, reference, status, payment_provider AS "paymentProvider", payment_order_id AS "paymentOrderId",
                payment_capture_id AS "paymentCaptureId", amount_inr::text AS "amountInr", expires_at AS "expiresAt",
                stay_type AS "stayType", check_in::text AS "checkIn", check_out::text AS "checkOut", quantity,
                guest_count AS "guestCount", guest_name AS "guestName", guest_email AS "guestEmail", phone
           FROM awara_bookings WHERE id=$1::uuid FOR UPDATE\`,
        [initial.rows[0].id],
      );
      booking = locked.rows[0];
      if (!booking || booking.paymentProvider !== "payu" || booking.paymentOrderId !== invoice ||
          Math.round(Number(booking.amountInr) * 100) !== Math.round(expectedAmount * 100)) {
        await client.query("ROLLBACK");
        return messagePage(res, "Payment needs review", "The verified payment no longer matches the booking record. Please contact Awara.", initial.rows[0].reference);
      }

      const recorded = await client.query(
        \`SELECT receipt_number AS "receiptNumber", amount_inr AS amount, method, kind,
                provider_reference AS "providerReference", created_at AS "createdAt",
                receipt_email_sent_at AS "emailSentAt"
           FROM awara_payments WHERE provider_reference=$1\`,
        [providerReference],
      );
      if (recorded.rowCount) {
        payment = recorded.rows[0];
      } else {
        const paymentAmount = Math.round(collectedAmount * 100) / 100;
        const minimumAdvance = Math.max(1, Math.ceil(expectedAmount * 0.25));
        const alreadyConfirmed = booking.status === "confirmed";
        let canConfirm = alreadyConfirmed;
        if (!canConfirm && booking.status === "pending_payment" && paymentAmount >= minimumAdvance) {
          const days = isoDays(booking.checkIn, booking.checkOut);
          if (days.length) {
            const inventoryType = ["hall", "fourBed", "eightBed"].includes(booking.stayType) ? booking.stayType : "private_rooms";
            for (const day of days) await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [day + ":" + inventoryType]);
            const availability = await availabilityForDays(client, days, booking.stayType);
            const holdIsActive = booking.expiresAt && new Date(booking.expiresAt).getTime() > Date.now();
            const ownUnitsIncluded = holdIsActive && ["pending_payment", "awaiting_staff", "confirmed"].includes(booking.status) ? Number(booking.quantity) : 0;
            canConfirm = availability.length === days.length &&
              availability.every((item) => Number(item.remaining) + ownUnitsIncluded >= Number(booking.quantity));
          }
        }

        const nextStatus = canConfirm ? "confirmed" : "awaiting_staff";
        const sequence = await client.query("SELECT nextval('awara_receipt_sequence')::text AS value");
        const receiptNumber = "AWR-" + new Date().getFullYear() + "-" + String(sequence.rows[0].value).padStart(6, "0");
        const kind = paymentAmount >= expectedAmount ? "full" : "advance";
        await client.query(
          \`INSERT INTO awara_payments(booking_id,receipt_number,amount_inr,method,kind,provider_reference,note)
           VALUES($1::uuid,$2,$3,'payu',$4,$5,'PayU payment link verified through PayU API')
           ON CONFLICT(provider_reference) DO NOTHING\`,
          [booking.id, receiptNumber, paymentAmount, kind, providerReference],
        );
        await client.query(
          \`UPDATE awara_bookings
              SET status=$2, payment_capture_id=$3,
                  expires_at=CASE WHEN $2='confirmed' THEN NULL ELSE now() END, updated_at=now()
            WHERE id=$1::uuid AND payment_provider='payu' AND payment_order_id=$4\`,
          [booking.id, nextStatus, providerReference, invoice],
        );
        booking.status = nextStatus;
        booking.paymentCaptureId = providerReference;
        booking.expiresAt = nextStatus === "confirmed" ? null : new Date();
        const stored = await client.query(
          \`SELECT receipt_number AS "receiptNumber", amount_inr AS amount, method, kind,
                  provider_reference AS "providerReference", created_at AS "createdAt",
                  receipt_email_sent_at AS "emailSentAt"
             FROM awara_payments WHERE provider_reference=$1\`,
          [providerReference],
        );
        payment = stored.rows[0];
      }

      const totals = await client.query(
        "SELECT COALESCE(SUM(amount_inr),0)::numeric AS paid FROM awara_payments WHERE booking_id=$1::uuid",
        [booking.id],
      );
      paidTotal = Number(totals.rows[0]?.paid || 0);
      if (recorded.rowCount) booking.status = booking.status;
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
        if (delivery.sent) {
          await database.query("UPDATE awara_payments SET receipt_email_sent_at=now() WHERE provider_reference=$1 AND receipt_email_sent_at IS NULL", [providerReference]);
        }
      } catch (emailError) {
        console.error("[payu-receipt-email] send failed", emailError?.code || "email provider error");
      }
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "inline; filename=\"Awara-Receipt-" + String(payment.receiptNumber).replace(/[^A-Za-z0-9-]/g, "-") + ".pdf\"");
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
