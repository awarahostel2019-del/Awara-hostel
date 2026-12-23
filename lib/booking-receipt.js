const fs = require("node:fs");
const path = require("node:path");
const nodemailer = require("nodemailer");

const HOTEL = Object.freeze({
  name: "Awara Hostels & Dormitory",
  address: "2nd Floor, Akbar Mansion, Opp. Mazar, Imambara Agha Baqar, Chowk, Lucknow 226003, Uttar Pradesh, India",
  phone: "+91 522 4738695",
  whatsapp: "+91 89330 13188",
  email: "awarahostel2019@gmail.com",
  website: "www.awarahostels.com",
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
  cash: "Cash",
  card: "Card",
  upi: "UPI",
  ota: "OTA collected",
  paypal: "PayPal",
  payu: "PayU",
  other: "Other",
});

const SOURCE_LABELS = Object.freeze({
  website: "Awara website",
  direct: "Direct / Walk-in",
  walkin: "Walk-in",
  whatsapp: "WhatsApp",
  phone: "Phone",
  ota: "OTA",
  booking_com: "Booking.com",
  bookingcom: "Booking.com",
  hostelworld: "Hostelworld",
  agoda: "Agoda",
  makemytrip: "MakeMyTrip",
  goibibo: "Goibibo",
  expedia: "Expedia",
  staff: "Staff / Direct",
  admin: "Staff / Direct",
});

const TERMS = Object.freeze([
  "Check-in is from 1:00 PM to 11:00 PM; check-out is by 11:00 AM.",
  "A valid government photo ID is compulsory for every guest at check-in.",
  "Free cancellation up to 24 hours before the check-in date; later cancellation may be charged.",
  "Smoking is allowed only in the designated outdoor area.",
  "Pets are not allowed on the premises.",
  "Late check-out is subject to availability and an additional charge may apply.",
  "Any balance shown on this receipt is payable at check-in unless stated otherwise.",
]);

function printable(value) {
  return String(value == null ? "" : value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\s+/g, " ")
    .trim();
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
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata",
  }).format(date) + " IST";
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
  const perNight = nights > 0 ? total / nights : total;
  const unitTariff = total / (nights * quantity);
  const kind = String(payment.kind || "").toLowerCase();
  const paymentTitle = kind === "advance" ? "Advance received" : kind === "balance" ? "Balance payment received" : kind === "full" ? "Full payment received" : "Payment received (this receipt)";
  return { checkIn, checkOut, nights, quantity, total, paid, balance, perNight, unitTariff, paymentTitle,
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
    const doc = new PDFDocument({ size: "A4", margins: { top: 32, bottom: 32, left: 36, right: 36 }, info: { Title: "Awara Hostels payment receipt " + (payment.receiptNumber || ""), Author: HOTEL.name } });
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const TEAL = "#0b4f4a", TEAL2 = "#0f766e", GOLD = "#c9a227", INK = "#1d2741", GREY = "#475467", LINE = "#d7dee8", PALE = "#eef7f5", CREAM = "#fbf6e9";
    const L = 36, W = 523, R = L + W;
    const d = receiptData(booking, payment, paidTotal, balanceDue);
    const room = ROOM_LABELS[d.stayType] || printable(d.stayType) || "Accommodation";
    const root = path.join(__dirname, "..");
    const logo = path.join(root, "awara-receipt-logo.jpeg");
    const stamp = path.join(root, "awara-receipt-stamp-signature.png");

    const text = (value, x, y, opts = {}) => doc.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(opts.size || 9).fillColor(opts.color || INK).text(printable(value) || "-", x, y, { width: opts.width, align: opts.align || "left", lineGap: opts.lineGap || 0 });
    const section = (y, title) => {
      doc.save().roundedRect(L, y, W, 20, 4).fill(TEAL).restore();
      doc.save().rect(L, y + 17, W, 3).fill(GOLD).restore();
      text(title.toUpperCase(), L + 10, y + 6, { bold: true, size: 8.5, color: "#ffffff", width: W - 20 });
      return y + 20;
    };
    const pairRow = (y, leftLabel, leftValue, rightLabel, rightValue, shade) => {
      const h = 23, mid = L + W / 2;
      if (shade) doc.save().rect(L, y, W, h).fill(PALE).restore();
      doc.save().lineWidth(0.6).strokeColor(LINE).rect(L, y, W, h).stroke().moveTo(mid, y).lineTo(mid, y + h).stroke().restore();
      text(leftLabel, L + 9, y + 7, { bold: true, size: 7.5, color: GREY, width: 92 });
      text(leftValue, L + 104, y + 6, { bold: true, size: 9, width: W / 2 - 112 });
      text(rightLabel, mid + 9, y + 7, { bold: true, size: 7.5, color: GREY, width: 92 });
      text(rightValue, mid + 104, y + 6, { size: 9, width: W / 2 - 112 });
      return y + h;
    };

    // Header: logo, full address and every contact channel.
    doc.save().roundedRect(L, 30, W, 98, 12).fill(TEAL).restore();
    doc.save().rect(L + 12, 124, W - 24, 3).fill(GOLD).restore();
    doc.save().roundedRect(L + 12, 42, 74, 74, 9).fill("#ffffff").restore();
    if (fs.existsSync(logo)) doc.image(logo, L + 15, 45, { fit: [68, 68], align: "center", valign: "center" });
    text(HOTEL.name, L + 100, 42, { bold: true, size: 19, color: "#ffffff", width: 410 });
    text(HOTEL.address, L + 100, 67, { size: 8.5, color: "#d9f0ec", width: 408, lineGap: 2 });
    text("Phone: " + HOTEL.phone + "   |   WhatsApp: " + HOTEL.whatsapp, L + 100, 94, { size: 8.5, color: "#ffffff", width: 408 });
    text("Email: " + HOTEL.email + "   |   " + HOTEL.website, L + 100, 108, { size: 8.5, color: "#f3d98b", width: 408 });

    // Title and booking status.
    let y = 140;
    text("PAYMENT RECEIPT", L, y, { bold: true, size: 17, color: TEAL, width: 300 });
    const status = booking.status === "confirmed" ? "BOOKING CONFIRMED" : "PAYMENT RECORDED";
    doc.save().roundedRect(R - 172, y - 1, 172, 22, 11).fill(booking.status === "confirmed" ? TEAL2 : GOLD).restore();
    text(status, R - 172, y + 6, { bold: true, size: 8.5, color: "#ffffff", width: 172, align: "center" });
    y += 30;

    y = section(y, "Guest & booking details");
    y = pairRow(y, "GUEST NAME", d.guestName, "GUEST PHONE", booking.phone || "Not provided", true);
    y = pairRow(y, "RECEIPT NO.", payment.receiptNumber, "RECEIPT DATE", displayDateTime(d.paymentDate), false);
    y = pairRow(y, "BOOKING REF.", booking.reference, "BOOKING SOURCE", sourceLabel(booking.source), true);
    y += 10;

    y = section(y, "Stay details");
    y = pairRow(y, "ROOM / BED TYPE", room + (d.quantity > 1 ? " x " + d.quantity : ""), "NO. OF GUESTS", String(d.guestCount) + (Number(d.guestCount) === 1 ? " guest" : " guests"), true);
    y = pairRow(y, "CHECK-IN", displayDate(d.checkIn) + ", " + HOTEL.checkInTime, "CHECK-OUT", displayDate(d.checkOut) + ", " + HOTEL.checkOutTime, false);
    y = pairRow(y, "TOTAL STAY", d.nights + (d.nights === 1 ? " night" : " nights"), "PER-NIGHT TARIFF", money(d.perNight) + " / night", true);
    y += 10;

    // Tariff and payment account, as a proper table.
    y = section(y, "Tariff & payment account");
    const c1 = L + 10, c2 = L + 292, c3 = L + 392, c3w = W - 402;
    doc.save().rect(L, y, W, 20).fill(CREAM).strokeColor(LINE).lineWidth(0.6).rect(L, y, W, 20).stroke().restore();
    text("DESCRIPTION", c1, y + 6, { bold: true, size: 7.5, color: GREY, width: 270 });
    text("CALCULATION", c2, y + 6, { bold: true, size: 7.5, color: GREY, width: 95 });
    text("AMOUNT", c3, y + 6, { bold: true, size: 7.5, color: GREY, width: c3w, align: "right" });
    y += 20;
    const calc = d.quantity > 1
      ? money(d.unitTariff) + " x " + d.quantity + " x " + d.nights + " night(s)"
      : money(d.perNight) + " x " + d.nights + " night(s)";
    const accountRows = [
      [room + " - stay total", calc, money(d.total), false, false],
      [d.paymentTitle + " via " + (PAYMENT_LABELS[payment.method] || printable(payment.method) || "-"), displayDateTime(d.paymentDate), money(payment.amount), true, false],
      ["Total paid to date", "", money(d.paid), false, false],
      ["BALANCE DUE", d.balance > 0 ? "At check-in" : "Fully paid", money(d.balance), true, true],
    ];
    if (payment.providerReference) accountRows.splice(2, 0, ["Payment reference", printable(payment.providerReference), "", false, false]);
    accountRows.forEach((rowData, index) => {
      const h = 23;
      if (rowData[4]) doc.save().rect(L, y, W, h).fill("#fdf0d5").restore();
      else if (index % 2 === 0) doc.save().rect(L, y, W, h).fill("#ffffff").restore();
      else doc.save().rect(L, y, W, h).fill(PALE).restore();
      doc.save().lineWidth(0.6).strokeColor(LINE).rect(L, y, W, h).stroke().restore();
      text(rowData[0], c1, y + 7, { bold: rowData[3], size: 8.8, color: rowData[4] ? TEAL : INK, width: 272 });
      text(rowData[1] || " ", c2, y + 7, { size: 8.2, color: GREY, width: 96 });
      text(rowData[2] || " ", c3, y + 6, { bold: true, size: 9.2, color: rowData[4] ? "#9a6a00" : INK, width: c3w, align: "right" });
      y += h;
    });
    y += 7;
    text(d.balance > 0
      ? "Balance of " + money(d.balance) + " is payable at check-in on " + displayDate(d.checkIn) + " (cash / UPI / card)."
      : "No balance is due for this booking. Thank you - your stay is fully paid.", L, y, { bold: true, size: 8.8, color: d.balance > 0 ? "#9a6a00" : TEAL2, width: W });
    y += 20;

    y = section(y, "Terms & conditions / house rules");
    y += 6;
    TERMS.forEach((term, index) => {
      const colX = index < 4 ? L : L + W / 2 + 8;
      const rowIndex = index < 4 ? index : index - 4;
      const ty = y + rowIndex * 22;
      text(String(index + 1) + ".", colX, ty, { bold: true, size: 7.8, color: TEAL2, width: 16 });
      text(term, colX + 16, ty, { size: 7.8, color: GREY, width: W / 2 - 26, lineGap: 1 });
    });
    y += 4 * 22 + 8;

    // Thank-you note on the left; stamp and signature space on the right.
    text("Thank you for choosing Awara", L, y + 8, { bold: true, size: 10.5, color: TEAL, width: 300 });
    text("Please keep this receipt for your records and show it at check-in. For changes or help, WhatsApp " + HOTEL.whatsapp + " or email " + HOTEL.email + ".", L, y + 26, { size: 8.5, color: GREY, width: 300, lineGap: 2 });
    if (fs.existsSync(stamp)) doc.image(stamp, R - 128, y - 4, { fit: [104, 92], align: "center" });
    doc.save().lineWidth(0.8).strokeColor(GOLD).moveTo(R - 150, y + 92).lineTo(R - 6, y + 92).stroke().restore();
    text("Authorised signatory", R - 150, y + 97, { bold: true, size: 8, color: GREY, width: 144, align: "center" });
    text("For " + HOTEL.name, R - 150, y + 109, { size: 7.5, color: GREY, width: 144, align: "center" });
    y += 132;

    doc.save().lineWidth(0.7).strokeColor(LINE).moveTo(L, y).lineTo(R, y).stroke().restore();
    text("This is a payment receipt, not a tax invoice.  |  " + HOTEL.website + "  |  " + HOTEL.email + "  |  WhatsApp " + HOTEL.whatsapp, L, y + 7, { size: 7.5, color: GREY, width: W, align: "center" });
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
  const d = receiptData(booking, payment, paidTotal, balanceDue);
  const room = ROOM_LABELS[d.stayType] || d.stayType;
  const details = [
    ["Receipt number", payment.receiptNumber],
    ["Receipt date", displayDateTime(d.paymentDate)],
    ["Booking reference", booking.reference],
    ["Guest", d.guestName],
    ["Guest phone", booking.phone || "Not provided"],
    ["Booking source", sourceLabel(booking.source)],
    ["Room / bed type", room + (d.quantity > 1 ? " x " + d.quantity : "")],
    ["Guests", String(d.guestCount)],
    ["Check-in", displayDate(d.checkIn) + ", " + HOTEL.checkInTime],
    ["Check-out", displayDate(d.checkOut) + ", " + HOTEL.checkOutTime],
    ["Total stay", d.nights + (d.nights === 1 ? " night" : " nights")],
    ["Per-night tariff", money(d.perNight)],
    ["Stay total (" + money(d.perNight) + " x " + d.nights + " night(s))", money(d.total)],
    [d.paymentTitle + " via " + (PAYMENT_LABELS[payment.method] || payment.method) + " on " + displayDateTime(d.paymentDate), money(payment.amount)],
    ["Paid to date", money(d.paid)],
    ["Balance due" + (d.balance > 0 ? " (payable at check-in on " + displayDate(d.checkIn) + ")" : " (fully paid)"), money(d.balance)],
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
      from,
      to: guestEmail,
      replyTo,
      messageId,
      subject: (confirmed ? "Booking confirmed" : "Payment receipt") + " - Awara Hostels " + booking.reference,
      text: "Hello " + String(d.guestName || "Guest") + ",\n\n" + (confirmed ? "Your booking is confirmed." : "We recorded the payment shown below. Your booking still needs staff confirmation.") + "\n\n" + textRows + "\n\nTerms & conditions:\n" + termsText + "\n\nYour professional PDF receipt is attached. For changes, cancellations or refund requests, please contact Awara Hostels.\n\n" + HOTEL.name + "\n" + HOTEL.address + "\nPhone: " + HOTEL.phone + " | WhatsApp: " + HOTEL.whatsapp + "\nEmail: " + HOTEL.email + " | " + HOTEL.website,
      html: "<div style=\"font:15px/1.6 Arial,sans-serif;color:#1d2741;max-width:640px;margin:auto\"><div style=\"background:#0b4f4a;color:white;padding:20px 24px;border-bottom:4px solid #c9a227;border-radius:14px 14px 0 0\"><strong style=\"font-size:20px\">Awara Hostels &amp; Dormitory</strong><br>" + escapeHtml(HOTEL.address) + "<br>Phone: " + HOTEL.phone + " | WhatsApp: " + HOTEL.whatsapp + "<br>Email: " + HOTEL.email + " | " + HOTEL.website + "</div><div style=\"padding:22px;border:1px solid #d7dee8;border-top:0;border-radius:0 0 14px 14px\"><h2 style=\"color:#0b4f4a\">" + (confirmed ? "Booking confirmed" : "Payment received") + "</h2><p>Hello " + escapeHtml(d.guestName || "Guest") + ",</p><p>" + (confirmed ? "Your stay is confirmed. Your payment receipt is attached as a PDF." : "We recorded the payment below. Your booking still needs staff confirmation; Awara will contact you after checking availability.") + "</p><table style=\"width:100%;border-collapse:collapse\">" + htmlRows + "</table><h3 style=\"color:#0b4f4a\">Terms &amp; conditions</h3><ol style=\"color:#475467;font-size:13px\">" + termsHtml + "</ol><p>For booking changes, cancellation or refund requests, contact Awara directly at <a href=\"https://wa.me/918933013188\">WhatsApp +91 89330 13188</a>.</p><p>Regards,<br>Awara Hostels &amp; Dormitory</p></div></div>",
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
      subject: "Website booking request \u2014 " + (pending ? "payment pending" : "staff confirmation") + " \u2014 " + booking.reference,
      text: "Website se nayi booking request aayi hai.\n\n" + textRows + "\n\nGuest ko WhatsApp par follow up karein: https://wa.me/" + String(booking.phone || "").replace(/[^0-9]/g, ""),
    });
    return { sent: true, reason: "sent" };
  } finally {
    transporter.close();
  }
}

async function sendGuestEmail({ to, subject, text }) { const user = String(process.env.BOOKING_SMTP_USER || "").trim(); const password = String(process.env.BOOKING_SMTP_PASS || ""); if (!user || !password || !to) return { sent: false, reason: to ? "smtp_not_configured" : "missing_recipient" }; const host = String(process.env.BOOKING_SMTP_HOST || "smtp.hostinger.com").trim(); const port = Number(process.env.BOOKING_SMTP_PORT || 465); const from = String(process.env.BOOKING_EMAIL_FROM || ("Awara Hostels & Dormitory <" + user + ">")); const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password } }); try { await transporter.sendMail({ from, replyTo: String(process.env.BOOKING_EMAIL_REPLY_TO || "info@awarahostels.com"), to, subject, text }); } finally { transporter.close(); } return { sent: true }; }
module.exports = { ROOM_LABELS, buildReceiptPdf, sendPaymentReceiptEmail, sendBookingRequestAlert, sendGuestEmail };
