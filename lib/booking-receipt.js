const fs = require("node:fs");
const path = require("node:path");
const nodemailer = require("nodemailer");

const ROOM_LABELS = Object.freeze({
  hall: "Hall Dormitory",
  fourBed: "Family Dormitory (Full)",
  eightBed: "8-Bed Mixed Dormitory",
  cooler: "1BHK Cooler Room",
  ac: "1BHK AC Room",
  twoBhk: "2BHK Entire Room",
});

const PAYMENT_LABELS = Object.freeze({
  cash: "Cash",
  card: "Card",
  upi: "UPI",
  ota: "OTA collected",
  paypal: "PayPal",
  payu: "PayU",
  other: "Other",
});

function printable(value) {
  return String(value == null ? "" : value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\s+/g, " ")
    .trim();
}

function money(value) {
  return "INR " + (Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function displayDate(value) {
  const raw = String(value || "");
  const date = new Date(raw.length === 10 ? raw + "T00:00:00Z" : raw);
  if (!Number.isFinite(date.getTime())) return printable(raw) || "—";
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}

function row(doc, label, value, index) {
  const left = 52;
  const labelWidth = 145;
  const valueWidth = 340;
  const top = doc.y;
  const safeLabel = printable(label);
  const safeValue = printable(value) || "—";
  const labelHeight = doc.heightOfString(safeLabel, { width: labelWidth, font: "Helvetica-Bold", fontSize: 10 });
  const valueHeight = doc.heightOfString(safeValue, { width: valueWidth, font: "Helvetica", fontSize: 10 });
  const height = Math.max(24, labelHeight, valueHeight) + 8;
  if (index % 2 === 0) doc.save().roundedRect(left - 8, top - 3, 493, height, 5).fill("#f7f8fb").restore();
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#667085").text(safeLabel, left, top + 2, { width: labelWidth });
  doc.font("Helvetica").fontSize(10).fillColor("#1d2741").text(safeValue, left + labelWidth, top + 2, { width: valueWidth });
  doc.y = top + height;
}

async function buildReceiptPdf({ booking, payment, paidTotal, balanceDue }) {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = new PDFDocument({ size: "A4", margins: { top: 42, bottom: 40, left: 52, right: 52 }, info: { Title: "Awara Hostels payment receipt", Author: "Awara Hostels & Dormitory" } });
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const root = path.join(__dirname, "..");
    const logo = path.join(root, "awara-receipt-logo.jpeg");
    const stamp = path.join(root, "awara-receipt-stamp-signature.png");
    if (fs.existsSync(logo)) doc.image(logo, 52, 40, { fit: [74, 74] });
    doc.font("Helvetica-Bold").fontSize(19).fillColor("#111a36").text("Awara Hostels & Dormitory", 140, 48, { width: 400 });
    doc.font("Helvetica").fontSize(9).fillColor("#475467").text("2nd Floor, Akbar Mansion, Chowk, Lucknow 226003", 140, 76, { width: 400 });
    doc.text("Phone: +91 522 4738695  |  WhatsApp: +91 89330 13188", 140, 92, { width: 400 });
    doc.moveTo(52, 128).lineTo(543, 128).lineWidth(2).strokeColor("#d1ae50").stroke();
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#111a36").text("PAYMENT RECEIPT", 52, 145);
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#18794e").text(booking.status === "confirmed" ? "BOOKING CONFIRMED" : "PAYMENT RECORDED", 52, 173);
    doc.y = 198;

    const nights = Math.max(1, Math.round((Date.parse(String(booking.checkOut) + "T00:00:00Z") - Date.parse(String(booking.checkIn) + "T00:00:00Z")) / 86400000));
    const values = [
      ["Receipt number", payment.receiptNumber],
      ["Booking reference", booking.reference],
      ["Guest", booking.guestName],
      ["Phone", booking.phone || "Not provided"],
      ["Accommodation", ROOM_LABELS[booking.stayType] || booking.stayType],
      ["Stay dates", displayDate(booking.checkIn) + " to " + displayDate(booking.checkOut) + " (" + nights + " night(s))"],
      ["Guest count", String(booking.guestCount || 1)],
      ["Payment mode", PAYMENT_LABELS[payment.method] || payment.method],
      ["Payment received", money(payment.amount)],
    ];
    if (payment.providerReference) values.push(["Payment reference", payment.providerReference]);
    values.forEach((item, index) => row(doc, item[0], item[1], index));

    const total = Number(booking.amountInr) || 0;
    const paid = Number(paidTotal) || Number(payment.amount) || 0;
    const balance = Math.max(0, Number(balanceDue) || 0);
    const totalsY = doc.y + 12;
    doc.save().roundedRect(52, totalsY, 491, 82, 10).fill("#f7f3e8").restore();
    doc.font("Helvetica").fontSize(10).fillColor("#344054").text("Stay total", 68, totalsY + 13);
    doc.text("Paid to date", 68, totalsY + 34);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111a36").text("Balance due", 68, totalsY + 56);
    doc.font("Helvetica").fontSize(10).fillColor("#344054").text(money(total), 350, totalsY + 13, { width: 175, align: "right" });
    doc.text(money(paid), 350, totalsY + 34, { width: 175, align: "right" });
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111a36").text(money(balance), 350, totalsY + 56, { width: 175, align: "right" });
    doc.y = totalsY + 96;

    const markY = doc.y;
    if (fs.existsSync(stamp)) doc.image(stamp, 52, markY, { fit: [130, 108] });
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#111a36").text("Thank you for choosing Awara", 205, markY + 14, { width: 320 });
    doc.font("Helvetica").fontSize(9).fillColor("#475467").text("This receipt records only the payment shown above. Please keep it for your records. For booking changes, cancellation or refund requests, contact Awara directly.", 205, markY + 34, { width: 320, lineGap: 3 });
    doc.font("Helvetica").fontSize(8).fillColor("#667085").text("A valid government photo ID is required at check-in. This payment receipt is not a tax invoice.", 52, markY + 119, { width: 491 });
    doc.end();
  });
}

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

async function sendPaymentReceiptEmail({ booking, payment, pdfBuffer, paidTotal, balanceDue }) {
  const user = String(process.env.BOOKING_SMTP_USER || "").trim();
  const password = String(process.env.BOOKING_SMTP_PASS || "");
  const guestEmail = String(booking.guestEmail || booking.guest_email || "").trim();
  if (!user || !password || !guestEmail) return { sent: false, reason: !guestEmail ? "guest_email_missing" : "smtp_not_configured" };

  const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim();
  const port = Number(process.env.BOOKING_SMTP_PORT || 465);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { sent: false, reason: "smtp_configuration_invalid" };
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass: password },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
  });

  const confirmed = booking.status === "confirmed";
  const total = Number(booking.amountInr || booking.amount_inr || 0);
  const paid = Number(paidTotal) || Number(payment.amount) || 0;
  const balance = Math.max(0, Number(balanceDue) || 0);
  const details = [
    ["Booking reference", booking.reference],
    ["Receipt number", payment.receiptNumber],
    ["Accommodation", ROOM_LABELS[booking.stayType || booking.stay_type] || booking.stayType || booking.stay_type],
    ["Check-in", displayDate(booking.checkIn || booking.check_in)],
    ["Check-out", displayDate(booking.checkOut || booking.check_out)],
    ["Guests", String(booking.guestCount || booking.guest_count || 1)],
    ["Payment mode", PAYMENT_LABELS[payment.method] || payment.method],
    ["Payment received", money(payment.amount)],
    ["Stay total", money(total)],
    ["Paid to date", money(paid)],
    ["Balance due", money(balance)],
  ];
  const htmlRows = details.map(([label, value]) => "<tr><th style=\"text-align:left;padding:8px;border-bottom:1px solid #e4e7ec;color:#667085\">" + escapeHtml(label) + "</th><td style=\"padding:8px;border-bottom:1px solid #e4e7ec;color:#1d2741\">" + escapeHtml(value) + "</td></tr>").join("");
  const textRows = details.map(([label, value]) => label + ": " + String(value)).join("\n");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  const replyTo = String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com");
  const receiptId = String(payment.receiptNumber || booking.reference).replace(/[^A-Za-z0-9-]/g, "-");
  const messageId = "<awara-receipt-" + receiptId + "@awarahostels.com>";
  try {
    await transporter.sendMail({
      from,
      to: guestEmail,
      replyTo,
      messageId,
      subject: (confirmed ? "Booking confirmed" : "Payment receipt") + " - Awara Hostels " + booking.reference,
      text: "Hello " + String(booking.guestName || booking.guest_name || "Guest") + ",\n\n" + (confirmed ? "Your booking is confirmed." : "We recorded the payment shown below. Your booking still needs staff confirmation.") + "\n\n" + textRows + "\n\nYour branded PDF receipt is attached. For changes, cancellations or refund requests, please contact Awara Hostels.\n\nAwara Hostels & Dormitory\nChowk, Lucknow\nWhatsApp: +91 89330 13188",
      html: "<div style=\"font:15px/1.6 Arial,sans-serif;color:#1d2741;max-width:620px;margin:auto\"><div style=\"background:#111a36;color:white;padding:20px 24px;border-radius:14px 14px 0 0\"><strong style=\"font-size:20px\">Awara Hostels &amp; Dormitory</strong><br>Chowk, Lucknow</div><div style=\"padding:22px;border:1px solid #e4e7ec;border-top:0;border-radius:0 0 14px 14px\"><h2 style=\"color:#111a36\">" + (confirmed ? "Booking confirmed" : "Payment received") + "</h2><p>Hello " + escapeHtml(booking.guestName || booking.guest_name || "Guest") + ",</p><p>" + (confirmed ? "Your stay is confirmed. Your payment receipt is attached as a PDF." : "We recorded the payment below. Your booking still needs staff confirmation; Awara will contact you after checking availability.") + "</p><table style=\"width:100%;border-collapse:collapse\">" + htmlRows + "</table><p>For booking changes, cancellation or refund requests, contact Awara directly at <a href=\"https://wa.me/918933013188\">WhatsApp +91 89330 13188</a>.</p><p>Regards,<br>Awara Hostels &amp; Dormitory</p></div></div>",
      attachments: [{ filename: "Awara-Receipt-" + receiptId + ".pdf", content: pdfBuffer, contentType: "application/pdf" }],
    });
    return { sent: true, reason: "sent" };
  } finally {
    transporter.close();
  }
}

async function sendBookingRequestAlert({ booking }) {
  const user = String(process.env.BOOKING_SMTP_USER || "").trim();
  const password = String(process.env.BOOKING_SMTP_PASS || "");
  const alertTo = String(process.env.BOOKING_ALERT_EMAIL || "awarahostel2019@gmail.com").trim();
  if (!user || !password || !alertTo) return { sent: false, reason: "smtp_not_configured" };
  const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim();
  const port = Number(process.env.BOOKING_SMTP_PORT || 465);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { sent: false, reason: "smtp_configuration_invalid" };
  const transporter = nodemailer.createTransport({
    host, port, secure: port === 465,
    auth: { user, pass: password },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
  });
  const pending = booking.status === "pending_payment";
  const details = [
    ["Booking reference", booking.reference],
    ["Status", pending ? "Payment pending (guest payment page par gaya hai)" : "Staff confirmation chahiye"],
    ["Guest", booking.guestName],
    ["Phone/WhatsApp", booking.phone],
    ["Email", booking.guestEmail],
    ["Accommodation", ROOM_LABELS[booking.stayType] || booking.stayType],
    ["Check-in", displayDate(booking.checkIn)],
    ["Check-out", displayDate(booking.checkOut)],
    ["Quantity", String(booking.quantity)],
    ["Guests", String(booking.guestCount)],
    ["Amount", money(booking.amountInr)],
    ["Note", booking.note || "-"],
  ];
  const textRows = details.map(([label, value]) => label + ": " + String(value)).join("\n");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  try {
    await transporter.sendMail({
      from,
      to: booking.guestEmail,
      replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"),
      subject: "Booking request received - Awara Hostels " + booking.reference,
      text: "Hello " + booking.guestName + ",\n\nYour booking request has been received. " + (pending ? "Please complete the payment to confirm your booking." : "Awara staff will confirm availability and contact you shortly.") + "\n\n" + textRows + "\n\nFor any help, WhatsApp us at +91 89330 13188.\n\nAwara Hostels & Dormitory\nChowk, Lucknow",
    });
    await transporter.sendMail({
      from,
      to: alertTo,
      replyTo: booking.guestEmail,
      subject: "Website booking request — " + (pending ? "payment pending" : "staff confirmation") + " — " + booking.reference,
      text: "Website se nayi booking request aayi hai.\n\n" + textRows + "\n\nGuest ko WhatsApp par follow up karein: https://wa.me/" + String(booking.phone || "").replace(/[^0-9]/g, ""),
    });
    return { sent: true, reason: "sent" };
  } finally {
    transporter.close();
  }
}

async function sendGuestEmail({ to, subject, text }) { const user = String(process.env.BOOKING_SMTP_USER || "").trim(); const password = String(process.env.BOOKING_SMTP_PASS || ""); if (!user || !password || !to) return { sent: false, reason: to ? "smtp_not_configured" : "missing_recipient" }; const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim(); const port = Number(process.env.BOOKING_SMTP_PORT || 465); const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">")); const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password } }); try { await transporter.sendMail({ from, replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"), to, subject, text }); } finally { transporter.close(); } return { sent: true }; }
module.exports = { ROOM_LABELS, buildReceiptPdf, sendPaymentReceiptEmail, sendBookingRequestAlert, sendGuestEmail };
