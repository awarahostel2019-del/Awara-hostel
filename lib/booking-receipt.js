const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

// Owner's sample receipt, matched column by column (one A4 page):
//   big AWARA HOSTELS / & DORMITORY-CHOWK, LUCKNOW / address / contact line
//   Advance Booking Receipt (or Final Checkout Receipt)
//   RECEIPT NO. | GUEST | BOOKING SOURCE, then BOOKING ID | PHONE |
//   RECEIPT DATE | GUESTS, values under each heading
//   STAY DETAILS: Accommodation | Check-in | Check-out | Nights
//   CHARGES: Description | Rate | Qty | Amount, Taxes, Total Payable
//   ADVANCE PAID box | BALANCE AT CHECK-IN box, RULES & TERMS paragraph,
//   Authorised Signatory, footer. Deep teal headings, gold trim, cream page.
// Rates are never hard-coded: the printed rate is the actual charged tariff
// (stay total / nights / quantity) - Hall INR 250, 8-Bed INR 400 and
// Family Dormitory INR 1,499 per night at current pricing, not the sample's.
const HOTEL = Object.freeze({
  headerName: "AWARA HOSTELS",
  headerSub: "& DORMITORY-CHOWK, LUCKNOW",
  address: "2nd Floor, Akbar Mansion, Opp. Mazar, Imambara Agha Baqar, Chowk, Lucknow 226003, Uttar Pradesh, India",
  phone: "+91 91253 13888",
  whatsapp: "+91 89330 13188",
  email: "info@awarahostels.com",
  website: "awarahostels.com",
  footerPlace: "Near KGMU, Chowk, Lucknow",
  checkInTime: "1:00 PM",
  checkOutTime: "11:00 AM",
});
const ROOM_LABELS = Object.freeze({
  hall: "Hall Dormitory", fourBed: "Family Dormitory (Full)",
  eightBed: "8-Bed Mixed Dormitory", cooler: "1BHK Cooler Room",
  ac: "1BHK AC Room", twoBhk: "2BHK Entire Room",
});
const PAYMENT_LABELS = Object.freeze({
  cash: "Cash", card: "Card", upi: "UPI / Online", ota: "OTA collected",
  paypal: "Online", payu: "UPI / Online", other: "Other",
});
const SOURCE_LABELS = Object.freeze({
  website: "Awara website", direct: "Direct / Walk-in", walkin: "Walk-in",
  whatsapp: "WhatsApp", phone: "Phone", ota: "OTA",
  booking_com: "Booking.com", bookingcom: "Booking.com",
  hostelworld: "Hostelworld", agoda: "Agoda", makemytrip: "MakeMyTrip",
  goibibo: "Goibibo", expedia: "Expedia", staff: "Staff / Direct",
  admin: "Staff / Direct",
});
const TERMS = Object.freeze([
  "Check-in: 1:00 PM to 11:00 PM. Check-out: 11:00 AM.",
  "Valid government ID is required at check-in. PAN card and local Lucknow ID are not accepted.",
  "Foreign guests must present passport and visa.",
  "Free cancellation until 24 hours before check-in. After that, the first night charge applies, including no-show.",
  "Balance payment is due at check-in.",
  "Dormitory beds are for guests aged 18 and above.",
  "Children may stay with parents in private rooms.",
  "Please keep your belongings in the locker provided. The hostel is not responsible for unattended valuables.",
]);
function pick(object, camel, snake) {
  if (!object) return undefined;
  return object[camel] != null && object[camel] !== "" ? object[camel] : object[snake];
}
function money(value) {
  return "INR " + (Number(value) || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/&/g, "&amp;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function displayDate(value) {
  if (!value) return "-";
  const date = new Date(String(value).length <= 10 ? value + "T00:00:00+05:30" : value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric" }).format(date);
}
function nightsBetween(checkIn, checkOut) {
  const start = Date.parse(String(checkIn || "") + "T00:00:00Z");
  const end = Date.parse(String(checkOut || "") + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 1;
  return Math.max(1, Math.round((end - start) / 86400000));
}
function sourceLabel(booking) {
  const raw = String(pick(booking, "source", "booking_source") || "website");
  return SOURCE_LABELS[raw.toLowerCase().replace(/[^a-z_]/g, "")] || raw || "Awara website";
}
function receiptData(booking, payment, paidTotal, balanceDue, payments, options = {}) {  const finalInvoice = Boolean(options && options.finalInvoice);
  const checkIn = pick(booking, "checkIn", "check_in");
  const checkOut = pick(booking, "checkOut", "check_out");
  const stayType = pick(booking, "stayType", "stay_type");
  const quantity = Math.max(1, Number(booking.quantity) || 1);
  const nights = nightsBetween(checkIn, checkOut);
  const stayTotal = Number(pick(booking, "amountInr", "amount_inr")) || 0;
  const taxes = 0;
  const totalPayable = stayTotal + taxes;
  let paid = Number(paidTotal);
  if (!Number.isFinite(paid) || paid <= 0) paid = Number(payment && payment.amount) || 0;
  let balance = Number(balanceDue);
  if (!Number.isFinite(balance)) balance = Math.max(0, totalPayable - paid);
  const isFinal = balance <= 0 && totalPayable > 0;
  const methodKey = String((payment && payment.method) || "other").toLowerCase();
  const history = Array.isArray(payments) ? payments : (Array.isArray(booking.payments) ? booking.payments : []);
  const advancePaid = history.length ? Number(history[0].amount) || 0 : paid;
  const paidAtCheckin = Math.max(0, paid - advancePaid);
  return {
    advancePaid, paidAtCheckin,
    checkIn, checkOut, quantity, nights, stayTotal, taxes, totalPayable,
    paid, balanceDue: Math.max(0, balance), isFinal, finalInvoice,
    advancePercent: totalPayable > 0 ? Math.round(paid * 100 / totalPayable) : 0,
    unitRate: stayTotal / (nights * quantity),
    receiptTitle: finalInvoice ? "Final Invoice / Receipt" : isFinal ? "Final Checkout Receipt" : "Advance Booking Receipt",
    receiptNumber: (payment && payment.receiptNumber) || booking.reference || "-",
    receiptDate: (payment && (payment.createdAt || payment.paidAt)) ||
      pick(booking, "createdAt", "created_at") || new Date().toISOString(),
    paymentLabel: PAYMENT_LABELS[methodKey] || methodKey || "Other",
    paymentReference: (payment && (payment.providerReference || payment.reference)) || "",
    sourceLabel: sourceLabel(booking),
    roomLabel: (ROOM_LABELS[stayType] || String(stayType || "Accommodation")) + (booking.bedNumber ? " - Bed/Room " + booking.bedNumber : ""),
    quantityUnit: (stayType === "hall" || stayType === "eightBed") ? "bed(s)" : "room(s)",
    guestName: pick(booking, "guestName", "guest_name") || "Guest",
    guestEmail: String(pick(booking, "guestEmail", "guest_email") || "").trim(),
    phone: booking.phone || "-",
    guests: Number(pick(booking, "guestCount", "guest_count")) || quantity,
  };
}
function assetPath(fileName) {
  const candidates = [path.join(process.cwd(), fileName),
    path.join(__dirname, "..", fileName)];
  return candidates.find((file) => fs.existsSync(file)) || null;
}
async function buildReceiptPdf({ booking, payment, paidTotal, balanceDue, payments, finalInvoice }) {
  const d = receiptData(booking, payment || {}, paidTotal, balanceDue, payments, { finalInvoice });
  const logoPath = assetPath("awara-receipt-logo.jpeg");
  const stampPath = assetPath("awara-receipt-stamp-signature.png");
  const { default: PDFDocument } = await import("pdfkit");  const doc = new PDFDocument({ size: "A4", margin: 0,
    info: { Title: d.receiptTitle + " - " + d.receiptNumber,
      Author: "Awara Hostels & Dormitory" } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const TEAL = "#14213d", DEEP = "#0d1830", GOLD = "#c9a227", CREAM = "#fbf3df",
    PALE = "#fffaf0", INK = "#1d2741", MUTED = "#5b6472", BORDER = "#d9c48f";
  const L = 36, W = 523, R = L + W;
  const box = (x, y, w, h, fill, stroke, width) => {
    doc.save();
    if (fill) doc.fillColor(fill);
    if (stroke) doc.strokeColor(stroke).lineWidth(width || 0.8);
    doc.rect(x, y, w, h);
    if (fill && stroke) doc.fillAndStroke(); else if (fill) doc.fill(); else doc.stroke();
    doc.restore();
  };
  const text = (value, x, y, size, bold, color, width, align) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color || INK)
      .text(String(value == null ? "" : value), x, y,
        { width: width || W, align: align || "left", ellipsis: true, lineBreak: false });
  };
  // Cream page with a gold border, as in the sample.
  box(0, 0, 595, 842, CREAM);
  box(16, 16, 563, 810, null, GOLD, 1.6);
  box(21, 21, 553, 800, null, GOLD, 0.6);
  // Header: deep teal block, big name, sub-line, address, contact line.
  box(L, 30, W, 112, TEAL, GOLD, 1.2);
  if (logoPath) { try { doc.image(logoPath, L + 14, 44, { width: 76, height: 76 }); } catch {} }
  const hx = L + (logoPath ? 104 : 18), hw = W - (logoPath ? 122 : 36);
  text(HOTEL.headerName, hx, 40, 27, true, "#ffffff", hw);
  text(HOTEL.headerSub, hx, 70, 13.5, true, GOLD, hw); text("Born Free. Stay Awara.", hx, 84, 9, true, "#f3e5bd", hw);
  doc.font("Helvetica").fontSize(8.4).fillColor("#ffffff")
    .text(HOTEL.address, hx, 92, { width: hw, lineGap: 1 });
  text("Call: " + HOTEL.phone + "  |  WhatsApp: " + HOTEL.whatsapp +
    "  |  Email: " + HOTEL.email, hx, 122, 8.6, true, "#ffffff", hw);
  // Title, centred, with a gold rule under it.
  text(d.receiptTitle, L, 154, 19, true, DEEP, W, "center");
  box(217, 182, 161, 2.2, GOLD);
  // Column table: teal heading row, value (and optional sub-line) below.
  const colTable = (y, headings, widths, values, subs) => {
    const valueH = subs ? 38 : 25;
    let x = L;
    headings.forEach((heading, i) => {
      box(x, y, widths[i], 19, TEAL, GOLD, 0.7);
      text(heading, x + 9, y + 5.5, 8.6, true, "#ffffff", widths[i] - 14);
      box(x, y + 19, widths[i], valueH, PALE, BORDER, 0.7);
      text(values[i], x + 9, y + (subs ? 24 : 26), subs ? 10 : 10.5, true, INK, widths[i] - 14);
      if (subs && subs[i]) text(subs[i], x + 9, y + 40, 8.4, false, MUTED, widths[i] - 14);
      x += widths[i];
    });
    return y + 19 + valueH;
  };
  const section = (y, label) => {
    box(L, y, W, 20, DEEP, GOLD, 0.8);
    text(label, L + 10, y + 5.5, 10, true, "#ffffff", W - 20);
    return y + 20;
  };
  // RECEIPT NO. | GUEST | BOOKING SOURCE, then the second row of columns.
  let y = colTable(196, ["RECEIPT NO.", "GUEST", "BOOKING SOURCE"], [150, 205, 168],
    [d.receiptNumber, d.guestName, d.sourceLabel]);
  y = colTable(y, ["BOOKING ID", "PHONE", "RECEIPT DATE", "GUESTS"], [150, 140, 140, 93],
    [booking.reference || "-", d.phone, displayDate(d.receiptDate), String(d.guests)]);
  // STAY DETAILS: Accommodation | Check-in | Check-out | Nights.
  y = section(y + 10, "STAY DETAILS");
  y = colTable(y, ["Accommodation", "Check-in", "Check-out", "Nights"],
    [205, 125, 125, 68],
    [d.roomLabel, displayDate(d.checkIn), displayDate(d.checkOut), String(d.nights)],
    [d.quantity + " " + d.quantityUnit, "from " + HOTEL.checkInTime,
     "by " + HOTEL.checkOutTime, d.nights === 1 ? "night" : "nights"]);
  // CHARGES: Description | Rate | Qty | Amount, then Taxes, Total Payable.
  y = section(y + 10, "CHARGES");
  const cols = [235, 105, 78, 105];
  let x = L;
  ["Description", "Rate", "Qty", "Amount"].forEach((heading, i) => {
    box(x, y, cols[i], 19, TEAL, GOLD, 0.7);
    text(heading, x + 9, y + 5.5, 8.6, true, "#ffffff", cols[i] - 18,
      i === 0 ? "left" : "right");
    x += cols[i];
  });
  y += 19;
  const chargeRow = (desc, rate, qty, amount, bold, fill) => {
    box(L, y, W, 21, fill || PALE, BORDER, 0.7);
    let cx = L;
    [desc, rate, qty, amount].forEach((value, i) => {
      text(value, cx + 9, y + 6, 9.6, bold, INK, cols[i] - 18, i === 0 ? "left" : "right");
      cx += cols[i];
    });
    y += 21;
  };
  chargeRow(d.roomLabel + " (" + d.quantity + " " + d.quantityUnit + ")",
    money(d.unitRate), d.quantity + " x " + d.nights + " night(s)",
    money(d.stayTotal), false);
  chargeRow("Taxes", "-", "-", money(d.taxes), false);
  chargeRow("Total Payable", "", "", money(d.totalPayable), true, "#f3e5bd");
  // Two boxes side by side: advance paid | balance at check-in.
  y += 10;
  const boxW = (W - 14) / 2;
  const payBox = (bx, label, amount, sub, fill) => {
    box(bx, y, boxW, 60, fill, GOLD, 1.1);
    text(label, bx + 8, y + 8, 9.5, true, TEAL, boxW - 16, "center");
    text(money(amount), bx + 8, y + 24, 16, true, DEEP, boxW - 16, "center");
    text(sub, bx + 8, y + 45, 8.6, false, MUTED, boxW - 16, "center");
  };
  if (d.isFinal) {
    payBox(L, "TOTAL PAID", d.paid,
      "Advance " + money(d.advancePaid) + " | Later " + money(d.paidAtCheckin), "#e7f0ec");
    payBox(L + boxW + 14, "BALANCE DUE", 0, "STATUS: PAID", "#e7f6ed");
  } else {
    payBox(L, d.finalInvoice ? "TOTAL PAID" : "ADVANCE PAID", d.paid,
      d.paymentLabel + "  |  " + d.advancePercent + "% of total amount" +
      (d.paymentReference ? "  |  Ref: " + d.paymentReference : ""), "#e7f0ec");
    payBox(L + boxW + 14, d.finalInvoice ? "BALANCE DUE" : "BALANCE AT CHECK-IN", d.balanceDue,
      "Cash / UPI / Card", "#fdf3e3");
  }
  y += 60;
  // RULES & TERMS as one full paragraph.
  y = section(y + 10, "RULES & TERMS");
  const rulesText = TERMS.join(" ");
  doc.font("Helvetica").fontSize(8.4);
  const rulesH = doc.heightOfString(rulesText, { width: W - 20, lineGap: 2 }) + 14;
  box(L, y, W, rulesH, PALE, BORDER, 0.7);
  doc.font("Helvetica").fontSize(8.4).fillColor(INK)
    .text(rulesText, L + 10, y + 7, { width: W - 20, lineGap: 2 });
  y += rulesH + 12;
  // Authorised signatory, bottom right, as in the sample.
  if (stampPath) { try { doc.image(stampPath, R - 168, y - 18, { width: 150 }); } catch {} }
  text("Authorised Signatory", R - 190, y + 62, 9.5, true, INK, 180, "right");
  text("For Awara Hostels & Dormitory", R - 190, y + 76, 9, false, MUTED, 180, "right");
  // Footer.
  box(L, 792, W, 1.4, GOLD);
  text(HOTEL.website + "  |  " + HOTEL.footerPlace, L, 800, 9, true, TEAL, W, "center");
  doc.end();
  return done;
}
function mailTransport() {
  const user = String(process.env.BOOKING_SMTP_USER || "").trim();
  const password = String(process.env.BOOKING_SMTP_PASS || "");
  if (!user || !password) return null;
  const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim();
  const port = Number(process.env.BOOKING_SMTP_PORT || 465);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { user, transporter: nodemailer.createTransport({ host, port,
    secure: port === 465, auth: { user, pass: password },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000 }) };
}
async function sendPaymentReceiptEmail({ booking, payment, pdfBuffer, paidTotal, balanceDue, payments, finalInvoice }) {
  const mail = mailTransport();
  const d = receiptData(booking, payment || {}, paidTotal, balanceDue, payments, { finalInvoice });
  if (!mail || !d.guestEmail) return { sent: false, reason: mail ? "missing_guest_email" : "smtp_not_configured" };
  const { user, transporter } = mail;
  const confirmed = booking.status === "confirmed";
  const details = [
    [(finalInvoice ? "Bill No." : "Receipt No."), d.receiptNumber], ["Guest", d.guestName],
    ["Booking source", d.sourceLabel], ["Booking ID", booking.reference],
    ["Phone", d.phone], ["Receipt date", displayDate(d.receiptDate)],
    ["Guests", String(d.guests)],
    ["Accommodation", d.roomLabel + " (" + d.quantity + " " + d.quantityUnit + ")"],
    ["Check-in", displayDate(d.checkIn) + " from " + HOTEL.checkInTime],
    ["Check-out", displayDate(d.checkOut) + " by " + HOTEL.checkOutTime],
    ["Nights", String(d.nights)],
    ["Rate", money(d.unitRate) + " per night"], ["Taxes", money(d.taxes)],
    ["Total Payable", money(d.totalPayable)],
    ...(finalInvoice ? [["Total Paid", money(d.paid)], ["Balance Due", money(d.balanceDue) + (d.balanceDue <= 0 ? " (PAID)" : "")]] : d.isFinal
      ? [["Advance Paid", money(d.advancePaid)], ["Paid at Check-in / Checkout", money(d.paidAtCheckin)], ["Total Paid", money(d.paid)], ["Balance Due", money(0) + " (PAID)"]]
      : [["Advance Paid", money(d.paid) + " (" + d.paymentLabel + ", " + d.advancePercent + "% advance)"], ["Balance at Check-in", money(d.balanceDue) + " (Cash / UPI / Card)"]]),
  ];
  const textRows = details.map(([label, value]) => label + ": " + value).join("\n");
  const htmlRows = details.map(([label, value]) => "<tr><td style=\"padding:7px 10px;border:1px solid #d9c48f;background:#fbf3df;color:#5b6472\">" +
    escapeHtml(label) + "</td><td style=\"padding:7px 10px;border:1px solid #d9c48f;color:#1d2741\">" +
    escapeHtml(value) + "</td></tr>").join("");
  const termsText = TERMS.join(" ");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  const receiptId = String(d.receiptNumber).replace(/[^A-Za-z0-9-]/g, "-");
  try {
    await transporter.sendMail({
      from, to: d.guestEmail,
      replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"),
      messageId: "<awara-" + (finalInvoice ? "final-invoice-" : "receipt-") + receiptId + "@awarahostels.com>",
      subject: (finalInvoice ? "Final invoice / receipt" : confirmed ? "Booking confirmed" : "Payment received") + " - Awara Hostels " + booking.reference,
      text: "Hello " + d.guestName + ",\n\n" + d.receiptTitle + "\n" +
        (finalInvoice ? "Thank you for staying with us. Your final invoice / receipt is below and attached as a PDF." : confirmed ? "Your booking is confirmed." : "We recorded the payment shown below. Your booking still needs staff confirmation.") +
        "\n\n" + textRows + "\n\nRules & Terms: " + termsText +
        "\n\nYour PDF receipt is attached. For changes, cancellations or refund requests, please contact Awara Hostels.\n" +
        HOTEL.headerName + " " + HOTEL.headerSub + "\n" + HOTEL.address + "\nCall: " + HOTEL.phone +
        " | WhatsApp: " + HOTEL.whatsapp + " | Email: " + HOTEL.email + "\n" +
        HOTEL.website + " | " + HOTEL.footerPlace,
      html: "<div style=\"font-family:Arial,sans-serif;color:#1d2741;max-width:640px;margin:auto;background:#fbf3df;border:1px solid #c9a227\">" +
        "<div style=\"background:#14213d;color:#fff;padding:20px 24px;border-bottom:4px solid #c9a227\">" +
        "<div style=\"font-size:26px;font-weight:bold\">AWARA HOSTELS</div>" +
        "<div style=\"color:#c9a227;font-weight:bold\">&amp; DORMITORY-CHOWK, LUCKNOW</div>" +
        "<div style=\"font-size:13px\">" + escapeHtml(HOTEL.address) + "<br>Call: " + HOTEL.phone +
        " | WhatsApp: " + HOTEL.whatsapp + " | Email: " + HOTEL.email + "</div></div>" +
        "<div style=\"padding:22px\"><h2 style=\"color:#0d1830;text-align:center\">" + d.receiptTitle + "</h2>" +
        "<p>Hello " + escapeHtml(d.guestName) + ",</p><p>" +
        (confirmed ? "Your booking is confirmed." : "We recorded the payment below. Your booking still needs staff confirmation.") +
        "</p><table style=\"width:100%;border-collapse:collapse\">" + htmlRows + "</table>" +
        "<h3 style=\"color:#14213d\">Rules &amp; Terms</h3><p style=\"color:#475467;font-size:13px\">" +
        escapeHtml(termsText) + "</p><p>For booking changes, cancellation or refund requests, contact Awara directly at " +
        "<a href=\"https://wa.me/918933013188\">WhatsApp +91 89330 13188</a>.</p>" +
        "<p>Authorised Signatory<br>For Awara Hostels &amp; Dormitory</p>" +
        "<p style=\"text-align:center;color:#14213d;font-weight:bold\">" + HOTEL.website + " | " + HOTEL.footerPlace + "</p></div></div>",
      attachments: [{ filename: (finalInvoice ? "Awara-Final-Invoice-" : "Awara-Receipt-") + receiptId + ".pdf", content: pdfBuffer, contentType: "application/pdf" }],
    });
    return { sent: true, reason: "sent" };
  } finally { transporter.close(); }
}
async function sendBookingRequestAlert({ booking }) {
  const mail = mailTransport();
  const alertTo = String(process.env.BOOKING_ALERT_EMAIL || "awarahostel2019@gmail.com").trim();
  if (!mail || !alertTo) return { sent: false, reason: "smtp_not_configured" };
  const { user, transporter } = mail;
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
  const textRows = details.map(([label, value]) => label + ": " + value).join("\n");
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  try {
    await transporter.sendMail({ from, to: booking.guestEmail,
      replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"),
      subject: "Booking request received - Awara Hostels " + booking.reference,
      text: "Hello " + booking.guestName + ",\n\nYour booking request has been received. " +
        (pending ? "Please complete the payment to confirm your booking." : "Awara staff will confirm availability and contact you shortly.") +
        "\n\n" + textRows + "\n\nFor any help, WhatsApp us at +91 89330 13188.\n\nAwara Hostels & Dormitory\nChowk, Lucknow" });
    await transporter.sendMail({ from, to: alertTo, replyTo: booking.guestEmail,
      subject: "Website booking request - " + (pending ? "payment pending" : "staff confirmation") + " - " + booking.reference,
      text: "Website se nayi booking request aayi hai.\n\n" + textRows +
        "\n\nGuest ko WhatsApp par follow up karein: https://wa.me/" + String(booking.phone || "").replace(/[^0-9]/g, "") });
    return { sent: true, reason: "sent" };
  } finally { transporter.close(); }
}
async function sendGuestEmail({ to, subject, text }) {
  const mail = mailTransport();
  if (!mail || !to) return { sent: false, reason: mail ? "missing_recipient" : "smtp_not_configured" };
  const { user, transporter } = mail;
  const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">"));
  try {
    await transporter.sendMail({ from,
      replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"), to, subject, text });
  } finally { transporter.close(); }
  return { sent: true };
}
module.exports = { ROOM_LABELS, buildReceiptPdf, sendPaymentReceiptEmail, sendBookingRequestAlert, sendGuestEmail };
