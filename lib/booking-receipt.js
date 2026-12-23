const fs = require("node:fs");
const path = require("node:path");
const nodemailer = require("nodemailer");

// Owner's sample-receipt design: teal/gold hotel receipt, one A4 page.
// Rates are never hard-coded here - the rate printed is the actual charged
// tariff (stay total / nights / quantity), e.g. Hall INR 250, 8-Bed INR 400,
// Family Dormitory INR 1,499 per night at current pricing.
const HOTEL = Object.freeze({
  name: "Awara Hostels & Dormitory",
  headerName: "AWARA HOSTELS & DORMITORY - CHOWK, LUCKNOW",
  address: "2nd Floor, Akbar Mansion, Opp. Mazar, Imambara Agha Baqar, Chowk, Lucknow 226003, Uttar Pradesh, India",
  phone: "+91 522 4738695",
  whatsapp: "+91 89330 13188",
  email: "awarahostel2019@gmail.com",
  website: "awarahostels.com",
  footerPlace: "Near KGMU, Chowk, Lucknow",
  checkInTime: "1:00 PM",
  checkOutTime: "11:00 AM",
});

const ROOM_LABELS = Object.freeze({
  hall: "Hall Dormitory",
  fourBed: "Family Dormitory (Full)",
  eightBed: "8-Bed Mixed Dormitory",
  cooler: "1BHK Cooler Room",
  ac: "1BHK AC Room",
  twoBhk: "2BHK Entire Room",
});

const PAYMENT_LABELS = Object.freeze({
  cash: "Cash", card: "Card", upi: "UPI", ota: "OTA collected", paypal: "PayPal", payu: "PayU", other: "Other",
});

const SOURCE_LABELS = Object.freeze({
  website: "Awara website", direct: "Direct / Walk-in", walkin: "Walk-in", whatsapp: "WhatsApp", phone: "Phone",
  ota: "OTA", booking_com: "Booking.com", bookingcom: "Booking.com", hostelworld: "Hostelworld", agoda: "Agoda",
  makemytrip: "MakeMyTrip", goibibo: "Goibibo", expedia: "Expedia", staff: "Staff / Direct", admin: "Staff / Direct",
});

const TERMS = Object.freeze([
  "Check-in is from 1:00 PM to 11:00 PM; check-out is by 11:00 AM. Late check-out may be charged.",
  "A valid government photo ID is compulsory for every guest at check-in.",
  "PAN card and local Lucknow ID are not accepted as ID proof.",
  "Foreign guests must present a valid passport and visa at check-in.",
  "Free cancellation up to 24 hours before check-in; after that, the first night will be charged.",
  "Any balance amount is payable at check-in by cash, UPI or card.",
  "Dormitory beds are for guests aged 18 years and above only.",
  "Please keep valuables in your locker; smoking only outdoors, and pets are not allowed.",
]);

function printable(value) {
  return String(value == null ? "" : value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?").replace(/\s+/g, " ").trim();
}
function money(value) {
  return "INR " + (Number(value) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pick(object, camel, snake) {
  if (!object) return undefined;
  return object[camel] != null && object[camel] !== "" ? object[camel] : object[snake];
}
function displayDate(value) {
  const raw = String(value || "");
  const date = new Date(raw.length === 10 ? raw + "T00:00:00Z" : raw);
  if (!Number.isFinite(date.getTime())) return printable(raw) || "-";
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}
function displayDateTime(value) {
  const date = value ? new Date(value) : new Date();
  if (!Number.isFinite(date.getTime())) return displayDate(value);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).format(date) + " IST";
}
function nightsBetween(checkIn, checkOut) {
  const diff = Math.round((Date.parse(String(checkOut) + "T00:00:00Z") - Date.parse(String(checkIn) + "T00:00:00Z")) / 86400000);
  return Number.isFinite(diff) && diff > 0 ? diff : 1;
}
function sourceLabel(value) {
  const raw = printable(value);
  if (!raw) return "Direct";
  return SOURCE_LABELS[raw.toLowerCase().replace(/[\s.-]+/g, "_")] || raw;
}
function receiptData(booking, payment, paidTotal, balanceDue) {
  const checkIn = pick(booking, "checkIn", "check_in");
  const checkOut = pick(booking, "checkOut", "check_out");
  const nights = nightsBetween(checkIn, checkOut);
  const quantity = Math.max(1, Number(booking.quantity) || 1);
  const total = Number(pick(booking, "amountInr", "amount_inr")) || 0;
  const paid = Number(paidTotal) || Number(payment.amount) || 0;
  const balance = Math.max(0, Number(balanceDue) || 0);
  const kind = String(payment.kind || "").toLowerCase();
  const isFinal = balance <= 0 && total > 0;
  return {
    checkIn, checkOut, nights, quantity, total, paid, balance, kind, isFinal,
    perNight: total / nights,
    unitTariff: total / (nights * quantity),
    paidPercent: total > 0 ? Math.round((paid / total) * 100) : 0,
    receiptTitle: isFinal ? "FINAL CHECKOUT RECEIPT" : "ADVANCE BOOKING RECEIPT",
    paymentTitle: kind === "advance" ? "Advance received" : kind === "balance" ? "Balance payment received" : kind === "full" ? "Full payment received" : "Payment received (this receipt)",
    stayType: pick(booking, "stayType", "stay_type"),
    guestName: pick(booking, "guestName", "guest_name"),
    guestCount: pick(booking, "guestCount", "guest_count") || 1,
    paymentDate: payment.createdAt || payment.created_at || payment.paidAt || payment.paid_at || null,
  };
}

async function buildReceiptPdf({ booking, payment, paidTotal, balanceDue }) {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise((resolve, reject) => {
    const chunks = [];
    const d = receiptData(booking, payment, paidTotal, balanceDue);
    const doc = new PDFDocument({ size: "A4", margins: { top: 30, bottom: 30, left: 36, right: 36 }, info: { Title: HOTEL.name + " " + d.receiptTitle.toLowerCase() + " " + (payment.receiptNumber || ""), Author: HOTEL.name } });
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const TEAL = "#0b4f4a", TEAL2 = "#0f766e", GOLD = "#c9a227", INK = "#1d2741", GREY = "#475467", LINE = "#d7dee8", PALE = "#eef7f5", CREAM = "#fbf6e9";
    const L = 36, W = 523, R = L + W;
    const room = ROOM_LABELS[d.stayType] || printable(d.stayType) || "Accommodation";
    const isDorm = ["hall", "eightBed", "fourBed"].includes(d.stayType);
    const qtyUnit = isDorm && d.stayType !== "fourBed" ? "bed(s)" : "room(s)";
    const root = path.join(__dirname, "..");
    const logo = path.join(root, "awara-receipt-logo.jpeg");
    const stamp = path.join(root, "awara-receipt-stamp-signature.png");

    const text = (value, x, y, opts = {}) => doc.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(opts.size || 9).fillColor(opts.color || INK).text(printable(value) || "-", x, y, { width: opts.width, align: opts.align || "left", lineGap: opts.lineGap || 0 });
    const section = (y, title) => {
      doc.save().roundedRect(L, y, W, 19, 4).fill(TEAL).restore();
      doc.save().rect(L, y + 16, W, 3).fill(GOLD).restore();
      text(title.toUpperCase(), L + 10, y + 5, { bold: true, size: 8.5, color: "#ffffff", width: W - 20 });
      return y + 19;
    };
    const pairRow = (y, leftLabel, leftValue, rightLabel, rightValue, shade) => {
      const h = 21, mid = L + W / 2;
      if (shade) doc.save().rect(L, y, W, h).fill(PALE).restore();
      doc.save().lineWidth(0.6).strokeColor(LINE).rect(L, y, W, h).stroke().moveTo(mid, y).lineTo(mid, y + h).stroke().restore();
      text(leftLabel, L + 9, y + 6, { bold: true, size: 7.3, color: GREY, width: 90 });
      text(leftValue, L + 101, y + 5, { bold: true, size: 8.8, width: W / 2 - 109 });
      text(rightLabel, mid + 9, y + 6, { bold: true, size: 7.3, color: GREY, width: 90 });
      text(rightValue, mid + 101, y + 5, { size: 8.8, width: W / 2 - 109 });
      return y + h;
    };

    // Header (sample design): logo, name, full address, call / WhatsApp / email.
    doc.save().roundedRect(L, 28, W, 96, 12).fill(TEAL).restore();
    doc.save().rect(L + 12, 120, W - 24, 3).fill(GOLD).restore();
    doc.save().roundedRect(L + 12, 39, 74, 74, 9).fill("#ffffff").restore();
    if (fs.existsSync(logo)) doc.image(logo, L + 15, 42, { fit: [68, 68], align: "center", valign: "center" });
    text(HOTEL.headerName, L + 98, 40, { bold: true, size: 14.5, color: "#ffffff", width: 415 });
    text(HOTEL.address, L + 98, 62, { size: 8.5, color: "#d9f0ec", width: 410, lineGap: 2 });
    text("Call: " + HOTEL.phone + "   |   WhatsApp: " + HOTEL.whatsapp, L + 98, 88, { size: 8.5, color: "#ffffff", width: 410 });
    text("Email: " + HOTEL.email + "   |   " + HOTEL.website, L + 98, 102, { size: 8.5, color: "#f3d98b", width: 410 });

    // Advance Booking Receipt vs Final Checkout Receipt.
    let y = 136;
    text(d.receiptTitle, L, y, { bold: true, size: 16, color: TEAL, width: 340 });
    const status = booking.status === "confirmed" ? "BOOKING CONFIRMED" : "PAYMENT RECORDED";
    doc.save().roundedRect(R - 164, y - 1, 164, 21, 10).fill(booking.status === "confirmed" ? TEAL2 : GOLD).restore();
    text(status, R - 164, y + 5, { bold: true, size: 8.3, color: "#ffffff", width: 164, align: "center" });
    y += 28;

    y = section(y, "Guest & booking details");
    y = pairRow(y, "GUEST NAME", d.guestName, "GUEST PHONE", booking.phone || "Not provided", true);
    y = pairRow(y, "RECEIPT NO.", payment.receiptNumber, "RECEIPT DATE", displayDateTime(d.paymentDate), false);
    y = pairRow(y, "BOOKING ID", booking.reference, "BOOKING SOURCE", sourceLabel(booking.source), true);
    y += 8;

    y = section(y, "Stay details");
    y = pairRow(y, "ACCOMMODATION", room + (d.quantity > 1 ? " x " + d.quantity : ""), "NO. OF GUESTS", String(d.guestCount) + (Number(d.guestCount) === 1 ? " guest" : " guests"), true);
    y = pairRow(y, "CHECK-IN", displayDate(d.checkIn) + ", from " + HOTEL.checkInTime, "CHECK-OUT", displayDate(d.checkOut) + ", by " + HOTEL.checkOutTime, false);
    y = pairRow(y, "NIGHTS", d.nights + (d.nights === 1 ? " night" : " nights"), "PER-NIGHT TARIFF", money(d.perNight) + " / night", true);
    y += 8;

    // Charges table: description, rate, qty (beds/rooms x nights), amount.
    y = section(y, "Charges");
    const cDesc = L + 10, cRate = L + 268, cQty = L + 362, cAmt = L + 442, amtW = W - 452;
    doc.save().rect(L, y, W, 18).fill(CREAM).restore();
    doc.save().lineWidth(0.6).strokeColor(LINE).rect(L, y, W, 18).stroke().restore();
    text("DESCRIPTION", cDesc, y + 5, { bold: true, size: 7.5, color: GREY, width: 250 });
    text("RATE", cRate, y + 5, { bold: true, size: 7.5, color: GREY, width: 86, align: "right" });
    text("QTY", cQty, y + 5, { bold: true, size: 7.5, color: GREY, width: 74, align: "center" });
    text("AMOUNT", cAmt, y + 5, { bold: true, size: 7.5, color: GREY, width: amtW, align: "right" });
    y += 18;
    const chargeRows = [
      [room, money(d.unitTariff), d.quantity + " " + qtyUnit + " x " + d.nights + " night(s)", money(d.total), false],
      ["Taxes (included)", "-", "-", money(0), false],
      ["TOTAL PAYABLE", "", "", money(d.total), true],
    ];
    chargeRows.forEach((rowData, index) => {
      const h = 21;
      doc.save().rect(L, y, W, h).fill(rowData[4] ? "#fdf0d5" : index % 2 ? PALE : "#ffffff").restore();
      doc.save().lineWidth(0.6).strokeColor(LINE).rect(L, y, W, h).stroke().restore();
      text(rowData[0], cDesc, y + 6, { bold: rowData[4], size: 8.8, color: rowData[4] ? TEAL : INK, width: 250 });
      text(rowData[1] || " ", cRate, y + 6, { size: 8.6, color: GREY, width: 86, align: "right" });
      text(rowData[2] || " ", cQty, y + 6, { size: 8.3, color: GREY, width: 74, align: "center" });
      text(rowData[3], cAmt, y + 5, { bold: true, size: 9.2, color: rowData[4] ? "#9a6a00" : INK, width: amtW, align: "right" });
      y += h;
    });
    y += 8;

    // Advance paid and balance at check-in, in separate boxes (sample design).
    const boxW = (W - 12) / 2, boxH = 50;
    doc.save().roundedRect(L, y, boxW, boxH, 8).fill(PALE).strokeColor(TEAL2).lineWidth(0.8).roundedRect(L, y, boxW, boxH, 8).stroke().restore();
    text(d.isFinal ? "PAID IN FULL (100%)" : "ADVANCE PAID (" + d.paidPercent + "%)", L + 12, y + 8, { bold: true, size: 8, color: TEAL2, width: boxW - 24 });
    text(money(d.paid), L + 12, y + 22, { bold: true, size: 15, color: TEAL, width: boxW - 24 });
    doc.save().roundedRect(L + boxW + 12, y, boxW, boxH, 8).fill(CREAM).strokeColor(GOLD).lineWidth(0.8).roundedRect(L + boxW + 12, y, boxW, boxH, 8).stroke().restore();
    text(d.balance > 0 ? "BALANCE AT CHECK-IN" : "BALANCE DUE", L + boxW + 24, y + 8, { bold: true, size: 8, color: "#9a6a00", width: boxW - 24 });
    text(money(d.balance), L + boxW + 24, y + 22, { bold: true, size: 15, color: "#9a6a00", width: boxW - 24 });
    y += boxH + 7;
    text(d.paymentTitle + ": " + money(payment.amount) + " via " + (PAYMENT_LABELS[payment.method] || printable(payment.method) || "-") + " on " + displayDateTime(d.paymentDate)
      + (payment.providerReference ? "  |  Ref: " + printable(payment.providerReference) : "")
      + (d.balance > 0 ? "  |  Balance payable at check-in on " + displayDate(d.checkIn) + "." : "  |  No balance due."),
      L, y, { size: 8.4, color: GREY, width: W });
    y += 20;

    y = section(y, "Rules & terms");
    y += 5;
    TERMS.forEach((term, index) => {
      const colX = index < 4 ? L : L + W / 2 + 8;
      const ty = y + (index % 4) * 21;
      text(String(index + 1) + ".", colX, ty, { bold: true, size: 7.7, color: TEAL2, width: 15 });
      text(term, colX + 15, ty, { size: 7.7, color: GREY, width: W / 2 - 25, lineGap: 1 });
    });
    y += 4 * 21 + 6;

    text("Thank you for choosing Awara", L, y + 6, { bold: true, size: 10.5, color: TEAL, width: 300 });
    text("Please keep this receipt for your records and show it at check-in. For changes or help, WhatsApp " + HOTEL.whatsapp + " or email " + HOTEL.email + ".", L, y + 23, { size: 8.4, color: GREY, width: 300, lineGap: 2 });
    if (fs.existsSync(stamp)) doc.image(stamp, R - 122, y - 6, { fit: [98, 84], align: "center" });
    doc.save().lineWidth(0.8).strokeColor(GOLD).moveTo(R - 146, y + 82).lineTo(R - 6, y + 82).stroke().restore();
    text("Authorised Signatory", R - 146, y + 87, { bold: true, size: 8.2, color: GREY, width: 140, align: "center" });
    text("For " + HOTEL.name, R - 146, y + 99, { size: 7.5, color: GREY, width: 140, align: "center" });
    y += 120;

    doc.save().lineWidth(0.7).strokeColor(LINE).moveTo(L, y).lineTo(R, y).stroke().restore();
    text(HOTEL.website + "  |  " + HOTEL.footerPlace + "  |  This is a payment receipt, not a tax invoice.", L, y + 7, { size: 7.8, color: GREY, width: W, align: "center" });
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
  const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password }, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000 });
  const confirmed = booking.status === "confirmed";
  const d = receiptData(booking, payment, paidTotal, balanceDue);
  const room = ROOM_LABELS[d.stayType] || d.stayType;
  const details = [
    ["Receipt type", d.isFinal ? "Final Checkout Receipt" : "Advance Booking Receipt"],
    ["Receipt number", payment.receiptNumber],
    ["Receipt date", displayDateTime(d.paymentDate)],
    ["Booking ID", booking.reference],
    ["Guest", d.guestName],
    ["Guest phone", booking.phone || "Not provided"],
    ["Booking source", sourceLabel(booking.source)],
    ["Accommodation", room + (d.quantity > 1 ? " x " + d.quantity : "")],
    ["Guests", String(d.guestCount)],
    ["Check-in", displayDate(d.checkIn) + ", from " + HOTEL.checkInTime],
    ["Check-out", displayDate(d.checkOut) + ", by " + HOTEL.checkOutTime],
    ["Nights", String(d.nights)],
    ["Rate", money(d.unitTariff) + " x " + d.quantity + " x " + d.nights + " night(s)"],
    ["Taxes (included)", money(0)],
    ["Total payable", money(d.total)],
    [(d.isFinal ? "Paid in full" : "Advance paid (" + d.paidPercent + "%)") + " - " + d.paymentTitle.toLowerCase() + " via " + (PAYMENT_LABELS[payment.method] || payment.method) + " on " + displayDateTime(d.paymentDate), money(d.paid)],
    ["Balance at check-in", money(d.balance)],
  ];
  if (payment.providerReference) details.push(["Payment reference", payment.providerReference]);
  const htmlRows = details.map(([label, value]) => "<tr><th style=\"text-align:left;padding:8px;border-bottom:1px solid #d7dee8;color:#475467\">" + escapeHtml(label) + "</th><td style=\"padding:8px;border-bottom:1px solid #d7dee8;color:#1d2741\">" + escapeHtml(value) + "</td></tr>").join("");
  const textRows = details.map(([label, value]) => label + ": " + String(value)).join("\n");
  const termsText = TERMS.map((term, index) => (index + 1) + ". " + term).join("\n");
  const termsHtml = TERMS.map((term) => "<li>" + escapeHtml(term) + "</li>").join("");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  const replyTo = String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com");
  const receiptId = String(payment.receiptNumber || booking.reference).replace(/[^A-Za-z0-9-]/g, "-");
  const messageId = "<awara-receipt-" + receiptId + "@awarahostels.com>";
  try {
    await transporter.sendMail({
      from, to: guestEmail, replyTo, messageId,
      subject: (confirmed ? "Booking confirmed" : "Payment receipt") + " - Awara Hostels " + booking.reference,
      text: "Hello " + String(d.guestName || "Guest") + ",\n\n" + (confirmed ? "Your booking is confirmed." : "We recorded the payment shown below. Your booking still needs staff confirmation.") + "\n\n" + textRows + "\n\nRules & terms:\n" + termsText + "\n\nYour PDF receipt is attached. For changes, cancellations or refund requests, please contact Awara Hostels.\n\n" + HOTEL.headerName + "\n" + HOTEL.address + "\nCall: " + HOTEL.phone + " | WhatsApp: " + HOTEL.whatsapp + "\nEmail: " + HOTEL.email + " | " + HOTEL.website + " | " + HOTEL.footerPlace,
      html: "<div style=\"font:15px/1.6 Arial,sans-serif;color:#1d2741;max-width:640px;margin:auto\"><div style=\"background:#0b4f4a;color:white;padding:20px 24px;border-bottom:4px solid #c9a227;border-radius:14px 14px 0 0\"><strong style=\"font-size:18px\">AWARA HOSTELS &amp; DORMITORY - CHOWK, LUCKNOW</strong><br>" + escapeHtml(HOTEL.address) + "<br>Call: " + HOTEL.phone + " | WhatsApp: " + HOTEL.whatsapp + "<br>Email: " + HOTEL.email + " | " + HOTEL.website + "</div><div style=\"padding:22px;border:1px solid #d7dee8;border-top:0;border-radius:0 0 14px 14px\"><h2 style=\"color:#0b4f4a\">" + (d.isFinal ? "Final Checkout Receipt" : "Advance Booking Receipt") + "</h2><p>Hello " + escapeHtml(d.guestName || "Guest") + ",</p><p>" + (confirmed ? "Your stay is confirmed. Your payment receipt is attached as a PDF." : "We recorded the payment below. Your booking still needs staff confirmation; Awara will contact you after checking availability.") + "</p><table style=\"width:100%;border-collapse:collapse\">" + htmlRows + "</table><h3 style=\"color:#0b4f4a\">Rules &amp; terms</h3><ol style=\"color:#475467;font-size:13px\">" + termsHtml + "</ol><p>For booking changes, cancellation or refund requests, contact Awara directly at <a href=\"https://wa.me/918933013188\">WhatsApp +91 89330 13188</a>.</p><p>Regards,<br>Awara Hostels &amp; Dormitory<br>" + HOTEL.website + " | " + HOTEL.footerPlace + "</p></div></div>",
      attachments: [{ filename: "Awara-Receipt-" + receiptId + ".pdf", content: pdfBuffer, contentType: "application/pdf" }],
    });
    return { sent: true, reason: "sent" };
  } finally { transporter.close(); }
}

async function sendBookingRequestAlert({ booking }) {
  const user = String(process.env.BOOKING_SMTP_USER || "").trim();
  const password = String(process.env.BOOKING_SMTP_PASS || "");
  const alertTo = String(process.env.BOOKING_ALERT_EMAIL || "awarahostel2019@gmail.com").trim();
  if (!user || !password || !alertTo) return { sent: false, reason: "smtp_not_configured" };
  const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim();
  const port = Number(process.env.BOOKING_SMTP_PORT || 465);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { sent: false, reason: "smtp_configuration_invalid" };
  const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password }, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000 });
  const pending = booking.status === "pending_payment";
  const details = [
    ["Booking reference", booking.reference],
    ["Status", pending ? "Payment pending (guest payment page par gaya hai)" : "Staff confirmation chahiye"],
    ["Guest", booking.guestName], ["Phone/WhatsApp", booking.phone], ["Email", booking.guestEmail],
    ["Accommodation", ROOM_LABELS[booking.stayType] || booking.stayType],
    ["Check-in", displayDate(booking.checkIn)], ["Check-out", displayDate(booking.checkOut)],
    ["Quantity", String(booking.quantity)], ["Guests", String(booking.guestCount)],
    ["Amount", money(booking.amountInr)], ["Note", booking.note || "-"],
  ];
  const textRows = details.map(([label, value]) => label + ": " + String(value)).join("\n");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  try {
    await transporter.sendMail({ from, to: booking.guestEmail, replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"), subject: "Booking request received - Awara Hostels " + booking.reference, text: "Hello " + booking.guestName + ",\n\nYour booking request has been received. " + (pending ? "Please complete the payment to confirm your booking." : "Awara staff will confirm availability and contact you shortly.") + "\n\n" + textRows + "\n\nFor any help, WhatsApp us at +91 89330 13188.\n\nAwara Hostels & Dormitory\nChowk, Lucknow" });
    await transporter.sendMail({ from, to: alertTo, replyTo: booking.guestEmail, subject: "Website booking request \u2014 " + (pending ? "payment pending" : "staff confirmation") + " \u2014 " + booking.reference, text: "Website se nayi booking request aayi hai.\n\n" + textRows + "\n\nGuest ko WhatsApp par follow up karein: https://wa.me/" + String(booking.phone || "").replace(/[^0-9]/g, "") });
    return { sent: true, reason: "sent" };
  } finally { transporter.close(); }
}

async function sendGuestEmail({ to, subject, text }) { const user = String(process.env.BOOKING_SMTP_USER || "").trim(); const password = String(process.env.BOOKING_SMTP_PASS || ""); if (!user || !password || !to) return { sent: false, reason: to ? "smtp_not_configured" : "missing_recipient" }; const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim(); const port = Number(process.env.BOOKING_SMTP_PORT || 465); const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">")); const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password } }); try { await transporter.sendMail({ from, replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"), to, subject, text }); } finally { transporter.close(); } return { sent: true }; }
module.exports = { ROOM_LABELS, buildReceiptPdf, sendPaymentReceiptEmail, sendBookingRequestAlert, sendGuestEmail };
