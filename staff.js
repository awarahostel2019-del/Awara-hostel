(() => {
  const $ = (id) => document.getElementById(id);
  const KEY_NAME = "awara_staff_key";
  const labels = { hall: "Hall Dormitory", fourBed: "Family Dormitory (Full)", eightBed: "8-Bed Mixed Dormitory", cooler: "1BHK Cooler Room", ac: "1BHK AC Room", twoBhk: "2BHK Entire Room" };
  const paymentLabels = { cash: "Cash", card: "Card", upi: "UPI", ota: "Collected through OTA", pending: "Not collected yet", paypal: "PayPal", payu: "PayU", manual: "Manual payment" };
  const caps = { hall: 4, fourBed: 1, eightBed: 8, cooler: 1, ac: 1, twoBhk: 1 };
  const defaultCaps = { hall: 2, fourBed: 1, eightBed: 4, cooler: 1, ac: 1, twoBhk: 1 };
  const rates = { hall: 250, fourBed: 1499, eightBed: 400, cooler: 999, ac: 1500, twoBhk: 2999 };
  let staffKey = sessionStorage.getItem(KEY_NAME) || "";
  let bookings = [];
  let loading = false;

  function localIso(date) { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`; }
  function addDays(value, amount) { const d = new Date(`${value}T12:00:00`); d.setDate(d.getDate()+amount); return localIso(d); }
  function show(id, value) { $(id).textContent = value; }
  function status(id, message, error = false) { show(id, message); $(id).classList.toggle("error", error); }
  function td(row, value) { const cell = document.createElement("td"); cell.textContent = value == null ? "" : String(value); row.appendChild(cell); return cell; }
  function pill(row, value) { const cell = document.createElement("td"); const tag = document.createElement("span"); tag.className = `pill ${String(value || "").replace(/[^a-z_]/g,"")}`; tag.textContent = value || "—"; cell.appendChild(tag); row.appendChild(cell); return cell; }
  async function api(path, options = {}) {
    let response;
    try { response = await fetch(path, { cache: "no-store", ...options, headers: { Authorization: `Bearer ${staffKey}`, ...(options.headers || {}) } }); }
    catch { throw Object.assign(new Error("Internet/server se connection nahi ho paya. Connection check karke dobara try karo."), { status: 0 }); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || "The booking desk could not complete that action."), { status: response.status, retryAfterSeconds: data.retryAfterSeconds });
    return data;
  }
  function loginErrorText(error) {
    if (error && error.status === 429) { const mins = Math.max(1, Math.ceil(Number(error.retryAfterSeconds || 900) / 60)); return "Bahut baar galat staff key try ho gayi hai, isliye login kuch der ke liye band hai. Kareeb " + mins + " minute baad sahi key se dobara try karo."; }
    if (error && error.status === 401) return "Staff key galat hai. Key dobara check karke dalo — aage-peeche space na ho.";
    return (error && error.message) || "Login nahi ho paya. Dobara try karo.";
  }
  function setDefaults() {
    const today = localIso(new Date());
    $("from-date").value = addDays(today, -60); $("to-date").value = addDays(today, 30);
    $("inventory-from").value = today; $("inventory-to").value = addDays(today, 1);
    $("manual-in").value = today; $("manual-out").value = addDays(today, 1);
      $("report-date").value = today; $("capacity").value = defaultCaps[$("inventory-type").value];
  }
  let savedGuestHasId = false; let lastReport = null; let birthdayGuests = [];
  const money = (value) => "₹" + Number(value || 0).toLocaleString("en-IN");
  const fmtDate = (value) => { if (!value) return "—"; const d = new Date(String(value).slice(0,10) + "T12:00:00"); return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }); };
  let userRole = "staff"; let editingReference = ""; let totalEdited = false;
  const waLink = (guest, message) => { const phone = String(guest.phone || "").replace(/\D/g, ""); const full = phone.length === 10 ? "91" + phone : phone.replace(/^0/, "91"); const a = document.createElement("a"); a.href = "https://wa.me/" + full + "?text=" + encodeURIComponent(message); a.target = "_blank"; a.rel = "noopener"; a.textContent = "WhatsApp"; return a; };
  async function loadDashboard() { try { const d = await api("/api/admin-bookings?action=dashboard"); userRole = d.role || userRole; show("dash-checkins", d.checkInsToday); show("dash-checkouts", d.checkOutsToday); show("dash-inhouse", d.guestsInHouse); show("dash-availability", "Hall " + d.availability.hall + " · 8-Bed " + d.availability.eightBed + " · Family " + d.availability.familyDormitory + " · 1BHK " + d.availability.oneBhk); show("dash-revenue-today", money(d.revenueToday)); show("dash-revenue-month", money(d.revenueThisMonth)); show("dash-total-bookings", d.totalBookings); show("dash-balance", money(d.balanceDue)); status("dashboard-status", "Revenue = paisa jo asal me mila (refund ghata kar). Occupancy aaj: " + (d.occupancyPercent ?? "-") + "%");
    const renderList = (id, rows, empty) => { const box = $(id); if (!box) return; box.replaceChildren(); if (!rows || !rows.length) { const p = document.createElement("p"); p.className = "help"; p.textContent = empty; box.appendChild(p); return; } for (const r of rows) { const p = document.createElement("p"); p.textContent = (r.guest_name || "Guest") + " · " + (labels[r.stay_type] || r.stay_type) + " · " + r.guest_count + " guest · " + (r.phone || ""); box.appendChild(p); } };
    renderList("arrivals-list", d.arrivals, "Aaj koi check-in nahi hai."); renderList("departures-list", d.departures, "Aaj koi check-out nahi hai.");
    const low = $("low-occupancy"); if (low) { low.classList.toggle("hidden", !d.lowOccupancy); if (d.lowOccupancy) $("low-occupancy-text").textContent = "Aaj occupancy sirf " + d.occupancyPercent + "% hai. Permission diye hue past guests ko WhatsApp par offer bhej sakte ho."; }
    try { const pc = await api("/api/admin-bookings?action=promo-count"); if ($("promo-count")) $("promo-count").textContent = pc.emailRecipients + " email / " + pc.optedInGuests + " permission wale guest"; } catch {}
  } catch (error) { status("dashboard-status", error.message, true); } }
  async function loadGuests() { try { const data = await api("/api/admin-bookings?action=birthdays"); show("guests-total", data.totalGuests); birthdayGuests = data.guests || []; const box = $("birthday-list"); box.replaceChildren(); if (!birthdayGuests.length) { const p = document.createElement("p"); p.textContent = "No birthdays today or in the next 7 days."; box.appendChild(p); } for (const guest of birthdayGuests) { const row = document.createElement("p"); row.textContent = (guest.name || "Guest") + " - " + guest.phone + " - " + (guest.isToday ? "Birthday today" : "Birthday in " + guest.daysUntilBirthday + " day(s)") + " - " + guest.totalStays + " stay(s) "; row.appendChild(waLink(guest, "Happy Birthday from Awara Hostels, " + (guest.name || "") + "! We hope you have a wonderful day.")); box.appendChild(row); } } catch (error) { $("birthday-list").textContent = error.message; } }
  function renderReport(report) { lastReport = report; const box = $("report-output"); box.replaceChildren(); const lines = [["Period", report.period + " (" + fmtDate(report.startDate) + " to " + fmtDate(report.endDate) + ")"], ["Total bookings", report.totalBookings], ["Total guests", report.totalGuests], ["Occupancy %", report.occupancyPercent], ["Total revenue", money(report.totalRevenue)], ["Advance received", money(report.advanceReceived)], ["Refunds", money(report.refunds || 0)], ["Balance due", money(report.balanceDue)], ["Cancellations", report.cancellations]]; const grid = document.createElement("div"); grid.className = "dashboard-grid"; for (const line of lines) { const card = document.createElement("div"); card.className = "dashboard-card"; const strong = document.createElement("strong"); strong.textContent = line[1]; const span = document.createElement("span"); span.textContent = line[0]; card.append(strong, span); grid.appendChild(card); } box.appendChild(grid); const sourceTitle = document.createElement("h3"); sourceTitle.textContent = "Bookings by source"; box.appendChild(sourceTitle); for (const entry of Object.entries(report.bookingsBySource || {})) { const p = document.createElement("p"); p.textContent = entry[0] + ": " + entry[1]; box.appendChild(p); } const roomTitle = document.createElement("h3"); roomTitle.textContent = "Revenue by room type"; box.appendChild(roomTitle); for (const entry of Object.entries(report.revenueByRoomType || {})) { const p = document.createElement("p"); p.textContent = (labels[entry[0]] || entry[0]) + ": " + money(entry[1]); box.appendChild(p); } }
  async function loadReport() { const period = $("report-period").value; const date = $("report-date").value || localIso(new Date()); status("report-status", "Loading report..."); try { const report = await api("/api/admin-bookings?action=report&period=" + encodeURIComponent(period) + "&date=" + encodeURIComponent(date)); renderReport(report); status("report-status", ""); } catch (error) { status("report-status", error.message, true); } }
  async function lookupGuest() { const phone = $("manual-phone").value.replace(/\D/g, "").slice(-10); const note = $("guest-lookup-note"); if (phone.length !== 10) { savedGuestHasId = false; note.textContent = ""; return; } try { const data = await api("/api/admin-bookings?action=guest&phone=" + encodeURIComponent(phone)); const guest = data.guest; savedGuestHasId = Boolean(guest && guest.hasIdPhoto); if (!guest) { note.textContent = isOtaSource() ? "New guest - ID photo can be collected at check-in." : "New guest - ID photo is required."; return; } if (guest.name) $("manual-name").value = guest.name; if (guest.email) $("manual-email").value = guest.email; if (guest.dateOfBirth) $("manual-dob").value = guest.dateOfBirth; if (guest.address) $("manual-address").value = guest.address; if (guest.city) $("manual-city").value = guest.city; if ($("manual-promo-optin")) $("manual-promo-optin").checked = Boolean(guest.promoOptIn); note.textContent = "Returning guest - stayed " + guest.totalStays + " time(s)" + (guest.hasIdPhoto ? ", ID saved." : ", ID photo is required."); } catch (error) { note.textContent = error.message; } }
  function readIdPhoto(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve({ fileName: file.name, mimeType: file.type, imageBase64: String(reader.result || "").split(",")[1] || "" }); reader.onerror = reject; reader.readAsDataURL(file); }); }
  async function load() {
    if (!staffKey || loading) return;
    loading = true;
    status("main-status", "Loading bookings and availability…");
    try {
      loadDashboard(); loadGuests(); const query = new URLSearchParams({ from: $("from-date").value, to: $("to-date").value });
      const data = await api(`/api/admin-bookings?${query}`);
      bookings = data.bookings || [];
      renderInventory(data.inventory || []);
      renderBookings(bookings);
      const pending = bookings.filter((b) => ["awaiting_staff","pending_payment"].includes(b.status)).length;
      const confirmed = bookings.filter((b) => b.status === "confirmed").length;
      show("pending-count", pending); show("confirmed-count", confirmed); show("booking-count", bookings.length);
      status("main-status", `Updated just now · ${data.inventory.length} night/type rows`);
    } catch (error) {
      if (error.status === 401 || error.status === 429 || /staff sign-in/i.test(error.message)) { signOut(loginErrorText(error)); }
      else status("main-status", error.message, true);
    } finally { loading = false; }
  }
  function renderInventory(rows) {
    const body = $("inventory-rows"); body.replaceChildren();
    for (const item of rows) {
      const row = document.createElement("tr");
      td(row, fmtDate(item.date)); td(row, labels[item.stayType] || item.stayType);
      td(row, `${item.capacity} ${["hall","eightBed"].includes(item.stayType) ? "beds" : "room"}`);
      td(row, item.blocked); td(row, item.booked); td(row, item.remaining);
      body.appendChild(row);
    }
  }
  function actionButton(cell, text, action, className = "secondary") {
    const button = document.createElement("button"); button.type = "button"; button.textContent = text; button.className = className; button.addEventListener("click", action); cell.appendChild(button);
  }
  function receiptWhatsAppText(booking) {
    const total = Number(booking.amountInr || 0); const paid = Number(booking.paidTotal || 0);
    const last = (booking.payments || []).filter((p) => p.kind !== "refund").slice(-1)[0];
    return "Namaste " + (booking.guestName || "") + " ji, Awara Hostels & Dormitory se aapka " + (booking.stayStatus === "checked_out" ? "final invoice / receipt" : "receipt") + ":\n" +
      (last ? "Bill No: " + last.receiptNumber + "\n" : "") + "Booking ID: " + booking.reference + "\n" +
      (labels[booking.stayType] || booking.stayType) + (booking.bedNumber ? " - Bed/Room " + booking.bedNumber : "") + " · Check-in " + fmtDate(booking.checkIn) + " (1:00 PM se) · Check-out " + fmtDate(booking.checkOut) + " (11:00 AM tak)\n" +
      (Number(booking.discountAmount) > 0 ? "Discount: -" + money(booking.discountAmount) + "\n" : "") + "Rate: " + money(Math.round((total + (Number(booking.discountAmount) || 0)) / Math.max(1, Math.round((Date.parse(booking.checkOut) - Date.parse(booking.checkIn)) / 86400000) || 1) / Math.max(1, Number(booking.quantity) || 1))) + " per night\nTotal: " + money(total) + " · Paid: " + money(paid) + " · Balance: " + money(Math.max(0, total - paid)) + "\n" +
      "PDF receipt ke liye reply karein, hum bhej denge. Dhanyavaad! — Team Awara, Chowk, Lucknow";
  }
  function printReceipt(booking, payment, invoice = false, existingWindow = null) {
    const paid = Number(booking.paidTotal || 0);
    const total = Number(booking.amountInr || 0);
    const balance = Math.max(0, total - paid);
    const isFinal = invoice || balance <= 0;
    const safe = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" })[c]);
    const nights = Math.max(1, Math.round((Date.parse(booking.checkOut + "T00:00:00Z") - Date.parse(booking.checkIn + "T00:00:00Z")) / 86400000) || 1);
    const qty = Math.max(1, Number(booking.quantity) || 1);
    const unit = ["hall","eightBed"].includes(booking.stayType) ? "bed(s)" : "room(s)";
    const discount = Math.max(0, Number(booking.discountAmount) || 0); const gross = total + discount; const rate = gross / (nights * qty);
    const history = (booking.payments || []).filter((p) => p.kind !== "refund");
    const advance = history.length ? Number(history[0].amount) || 0 : paid;
    const paidLater = Math.max(0, paid - advance);
    const receiptNo = payment ? payment.receiptNumber : (history.slice(-1)[0] || {}).receiptNumber || booking.reference;
    const method = payment ? (paymentLabels[payment.method] || payment.method) : "";
    const pct = total > 0 ? Math.round(paid * 100 / total) : 0;
    const terms = "Check-in: 1:00 PM to 11:00 PM. Check-out: 11:00 AM. Valid government ID is required at check-in. PAN card and local Lucknow ID are not accepted. Foreign guests must present passport and visa. Free cancellation until 24 hours before check-in. After that, the first night charge applies, including no-show. " + (isFinal ? "" : "Balance payment is due at check-in. ") + "Dormitory beds are for guests aged 18 and above. Children may stay with parents in private rooms. Please keep your belongings in the locker provided. The hostel is not responsible for unattended valuables. Thank you for " + (isFinal ? "staying with" : "choosing") + " Awara Hostels.";
    const win = existingWindow || window.open("", "_blank", "width=820,height=1000");
    if (!win) { status("main-status", "Allow pop-ups for this site to print a receipt or invoice.", true); return; }
    const col = (h, v, sub) => `<div class="col"><div class="ch">${safe(h)}</div><div class="cv"><b>${safe(v)}</b>${sub ? `<div class="sub">${safe(sub)}</div>` : ""}</div></div>`;
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${isFinal ? "Final Checkout Receipt" : "Advance Booking Receipt"} ${safe(receiptNo)}</title><style>
      body{font:14px/1.5 Arial,sans-serif;color:#1d2741;background:#fbf3df;margin:0;padding:22px}
      .page{max-width:760px;margin:auto;background:#fffaf0;border:2px solid #c9a227;outline:1px solid #c9a227;outline-offset:4px;padding:22px}
      header{background:#14213d;color:#fff;border:1px solid #c9a227;padding:16px;display:flex;gap:16px;align-items:center}
      header img{width:76px;height:76px;object-fit:contain;background:#fff;border-radius:8px}
      h1{margin:0;font-size:30px;letter-spacing:1px}.sub2{color:#c9a227;font-weight:700}.tag{color:#f3e5bd;font-size:12px}
      h2{text-align:center;color:#0d1830;margin:16px 0 4px}.rule{width:160px;height:3px;background:#c9a227;margin:6px auto 14px}
      .cols{display:grid;grid-auto-flow:column;grid-auto-columns:1fr}.col{border:1px solid #d9c48f}.ch{background:#14213d;color:#fff;font-size:11px;font-weight:700;padding:6px 9px}.cv{padding:8px 9px;background:#fffaf0}.sub{color:#5b6472;font-size:12px}
      .sec{background:#0d1830;color:#fff;font-weight:700;padding:7px 10px;margin-top:14px;border:1px solid #c9a227}
      table{width:100%;border-collapse:collapse}td,th{border:1px solid #d9c48f;padding:8px 10px;text-align:left}th{background:#14213d;color:#fff;font-size:12px}.r{text-align:right}
      .boxes{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:14px}.box{border:2px solid #c9a227;text-align:center;padding:12px;background:#e7f0ec}.box.b{background:#fdf3e3}.box .amt{font-size:24px;font-weight:800;color:#0d1830}.box .lab{color:#14213d;font-weight:700;font-size:12px}
      .terms{border:1px solid #d9c48f;background:#fffaf0;padding:12px;font-size:13px}
      .sign{display:flex;justify-content:flex-end;align-items:flex-end;gap:14px;margin-top:14px;text-align:right}.sign img{width:170px;max-height:90px;object-fit:contain}
      footer{text-align:center;color:#14213d;font-weight:700;border-top:2px solid #c9a227;margin-top:16px;padding-top:10px}
      .actions{text-align:center;margin:14px}.actions button,.actions a{padding:10px 16px;margin:4px;border-radius:8px;border:0;background:#14213d;color:#fff;font-weight:700;text-decoration:none;cursor:pointer}
      @media print{body{background:#fff;padding:0}.actions{display:none}.page{border:0;outline:0}}
    </style></head><body><div class="actions"><button onclick="window.print()">Print / PDF save karo</button>${booking.phone ? `<a target="_blank" rel="noopener" href="https://wa.me/${String(booking.phone).replace(/\D/g,"").length===10?"91"+String(booking.phone).replace(/\D/g,""):String(booking.phone).replace(/\D/g,"")}?text=${encodeURIComponent(receiptWhatsAppText(booking))}">WhatsApp par receipt bhejo</a>` : ""}<button onclick="window.close()">Band karo</button></div>
    <div class="page">
      <header><img src="${location.origin}/awara-receipt-logo.jpeg" alt="Awara logo"><div><h1>AWARA HOSTELS</h1><div class="sub2">&amp; DORMITORY-CHOWK, LUCKNOW</div><div class="tag">Born Free. Stay Awara.</div><div>2nd Floor, Akbar Mansion, Opp. Mazar, Imambara Agha Baqar, Chowk, Lucknow 226003</div><div><b>Call: +91 91253 13888 | WhatsApp: +91 89330 13188 | info@awarahostels.com</b></div></div></header>
      <h2>${isFinal ? "Final Checkout Receipt" : "Advance Booking Receipt"}</h2><div class="rule"></div>
      <div class="cols">${col("RECEIPT NO.", receiptNo)}${col("GUEST", booking.guestName || "Guest")}${col(isFinal ? "PAYMENT STATUS" : "BOOKING SOURCE", isFinal ? (balance > 0 ? "Balance Due" : "Fully Paid") : (booking.source || "Direct"))}</div>
      <div class="cols">${col("BOOKING ID", booking.reference)}${col("PHONE", booking.phone || "-")}${col(isFinal ? "CHECKOUT DATE" : "RECEIPT DATE", fmtDate(isFinal ? booking.checkOut : new Date().toISOString().slice(0,10)))}${col("GUESTS", booking.guestCount || qty)}</div>
      <div class="sec">STAY DETAILS</div>
      <div class="cols">${col("Accommodation", labels[booking.stayType] || booking.stayType, qty + " " + unit)}${col("Check-in", fmtDate(booking.checkIn), "from 1:00 PM")}${col("Check-out", fmtDate(booking.checkOut), "by 11:00 AM")}${col("Nights", nights)}</div>
      <div class="sec">${isFinal ? "CHARGES &amp; PAYMENTS" : "CHARGES"}</div>
      <table><tr><th>Description</th><th class="r">Rate</th><th class="r">Qty</th><th class="r">Amount</th></tr>
      <tr><td>${safe(labels[booking.stayType] || booking.stayType)} ${safe(unit)}</td><td class="r">${money(rate)}.00</td><td class="r">${qty} x ${nights} night(s)</td><td class="r">${money(gross)}.00</td></tr>
      ${discount > 0 ? `<tr><td>Discount</td><td class="r">-</td><td class="r">-</td><td class="r">-${money(discount)}.00</td></tr>` : ""}<tr><td>Taxes</td><td class="r">-</td><td class="r">-</td><td class="r">₹0.00</td></tr>
      <tr><td><b>Total Payable</b></td><td></td><td></td><td class="r"><b>${money(total)}.00</b></td></tr>
      ${isFinal ? `<tr><td>Advance paid</td><td></td><td></td><td class="r">${money(advance)}.00</td></tr><tr><td>Paid at check-in / checkout</td><td></td><td></td><td class="r">${money(paidLater)}.00</td></tr>` : ""}
      </table>
      <div class="boxes">
        ${isFinal ? `<div class="box"><div class="lab">TOTAL PAID</div><div class="amt">${money(paid)}.00</div><div>Advance ${money(advance)} · Baad me ${money(paidLater)}</div></div><div class="box b"><div class="lab">BALANCE DUE</div><div class="amt">${money(balance)}.00</div><div><b>STATUS: ${balance > 0 ? "BALANCE DUE" : "PAID"}</b></div></div>`
        : `<div class="box"><div class="lab">ADVANCE PAID</div><div class="amt">${money(paid)}.00</div><div>${safe(method)} · ${pct}% of total amount</div></div><div class="box b"><div class="lab">BALANCE AT CHECK-IN</div><div class="amt">${money(balance)}.00</div><div>Cash / UPI / Card</div></div>`}
      </div>
      <div class="sec">RULES &amp; TERMS</div><div class="terms">${safe(terms)}</div>
      <div class="sign"><div>Authorised Signatory<br><span class="sub">For Awara Hostels &amp; Dormitory</span></div><img src="${location.origin}/awara-receipt-stamp-signature.png" alt="Signature and RECEIVED stamp"></div>
      <footer>awarahostels.com | Near KGMU, Chowk, Lucknow</footer>
    </div></body></html>`);
    win.document.close();
  }
  function startEdit(booking) {
    editingReference = booking.reference;
    $("manual-phone").value = booking.phone || ""; $("manual-name").value = booking.guestName || "";
    $("manual-email").value = booking.guestEmail || ""; $("manual-address").value = booking.guestAddress || "";
    $("manual-city").value = booking.guestCity || ""; $("manual-state").value = booking.guestState || "";
    $("manual-pin").value = booking.guestPin || ""; $("manual-emergency-name").value = booking.emergencyName || "";
    $("manual-emergency-phone").value = booking.emergencyPhone || ""; $("manual-id-last4").value = booking.idNumberLast4 || "";
    if (booking.idType) $("manual-id-type").value = booking.idType;
    $("manual-type").value = booking.stayType; $("manual-bed").value = booking.bedNumber || "";
    $("manual-in").value = booking.checkIn; $("manual-out").value = booking.checkOut;
    $("manual-quantity").value = booking.quantity; $("manual-guests").value = booking.guestCount;
    $("manual-note").value = booking.note || ""; $("manual-discount").value = booking.discountAmount || 0; $("manual-total").value = booking.amountInr; totalEdited = true;
    $("manual-submit").textContent = "Booking update karo (" + booking.reference + ")";
    $("manual-cancel-edit").classList.remove("hidden");
    document.getElementById("manual-form").scrollIntoView({ behavior: "smooth" });
    if ($("source")) { const sv = booking.source === "website" ? "other" : booking.source; if ([...$("source").options].some((o) => o.value === sv)) $("source").value = sv; } status("manual-status", "Edit mode: " + booking.reference + " — badlav karke update dabao.");
  }
  async function deleteBooking(reference) {
    if (!confirm("Ye cancelled/expired booking hamesha ke liye delete ho jayegi: " + reference + ". Pakka?")) return;
    try { await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete-booking", reference }) }); status("main-status", reference + " delete ho gayi."); await load(); }
    catch (error) { status("main-status", error.message, true); }
  }
  async function recordRefund(booking) {
    const amount = Number(prompt("Refund kitna diya? (₹) Balance refund due: " + money(booking.refundDue), String(booking.refundDue || "")));
    if (!Number.isFinite(amount) || amount <= 0) return;
    const modeNumber = prompt("Refund mode: 1 Cash, 2 Card, 3 UPI, 4 OTA, 5 Other", "3");
    const modes = {"1":"cash","2":"card","3":"upi","4":"ota","5":"other"};
    if (!modes[modeNumber]) return;
    try { await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "record-refund", reference: booking.reference, amount, method: modes[modeNumber] }) }); status("main-status", "Refund record ho gaya: " + money(amount)); await load(); }
    catch (error) { status("main-status", error.message, true); }
  }
  async function updateStay(booking, action) {
    let payload = { action: "update-stay", reference: booking.reference, stayAction: action };
    if (action === "check-in") {
      const idType = prompt("Select photo ID type by entering number:\n1 Aadhaar card\n2 Driving licence\n3 Voter ID card\n4 Passport\n5 Other government photo ID", "1");
      const types = { "1":"Aadhaar card", "2":"Driving licence", "3":"Voter ID card", "4":"Passport", "5":"Other government photo ID" };
      if (!types[idType]) return;
      if (!confirm(`Confirm staff physically checked the guest’s ${types[idType]}? Only the ID type and verification status are saved here; use the ID photo button to save the photo privately.`)) return;
      payload.idType = types[idType]; payload.idVerified = true;
    }
    try { const data = await api("/api/admin-bookings", { method: "POST", headers: {"Content-Type":"application/json"}, body:JSON.stringify(payload) }); await load(); if (action === "check-out") status("main-status", data.checkoutEmailSent ? "Guest checked out. Final invoice / receipt email guest ko bhej diya gaya." : booking.guestEmail ? "Guest checked out, lekin invoice email nahi gaya. WhatsApp final invoice / receipt button se bhej dein." : "Guest checked out. Guest ka email nahi hai — WhatsApp final invoice / receipt button se bhej dein."); }
    catch (error) { status("main-status", error.message, true); }
  }
  async function recordPayment(booking) {
    const minimumAdvance = Math.ceil(Number(booking.amountInr || 0) * 0.25);
    const amount = Number(prompt(`Balance due: ₹${Number(booking.balanceDue).toLocaleString("en-IN")}\nMinimum advance to confirm: ₹${minimumAdvance.toLocaleString("en-IN")}\nEnter amount actually received`, String(booking.balanceDue || "")));
    if (!Number.isFinite(amount) || amount <= 0) return;
    const modeNumber = prompt("Payment mode: 1 Cash, 2 Card, 3 UPI, 4 OTA collected, 5 Other", "1");
    const modes = {"1":"cash","2":"card","3":"upi","4":"ota","5":"other"};
    if (!modes[modeNumber]) return;
    const printWindow = window.open("", "_blank", "width=760,height=850");
    try {
      const data = await api("/api/admin-bookings", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ action:"record-payment", reference:booking.reference, amount, method:modes[modeNumber] }) });
      await load();
      const refreshed = bookings.find((b) => b.reference === booking.reference) || booking;
      const emailNote = data.emailSent ? " Receipt PDF emailed to the guest." : booking.guestEmail ? " Guest receipt email was not sent; check the booking email setup." : " No guest email is on file; print or save the receipt for the guest.";
      status("main-status", (data.status === "confirmed" ? `Advance verified and booking ${booking.reference} is confirmed. Receipt shows the amount received.` : `Payment recorded. ₹${Number(data.minimumAdvance).toLocaleString("en-IN")} advance is needed before confirmation.`) + emailNote);
      if (printWindow) printReceipt({ ...refreshed, paidTotal:Number(booking.paidTotal||0)+amount }, data.receipt, false, printWindow);
      else status("main-status", `Payment saved (${data.receipt.receiptNumber}). Allow pop-ups to print its receipt.`);
    } catch (error) { if (printWindow) printWindow.close(); status("main-status", error.message, true); }
  }
  function renderBookings(allRows) {
    const q = ($("booking-search") && $("booking-search").value || "").trim().toLowerCase();
    const rows = q ? allRows.filter((b) => [b.reference, b.guestName, b.phone, b.guestEmail, b.stayType, labels[b.stayType], b.source, b.status, b.checkIn, b.checkOut].join(" ").toLowerCase().includes(q)) : allRows;
    const body = $("booking-rows"); body.replaceChildren();
    if (!rows.length) { const row = document.createElement("tr"); td(row, "No bookings in this date range."); body.appendChild(row); return; }
    for (const booking of rows) {
      const row = document.createElement("tr");
      td(row, `${booking.reference}\n${fmtDate(booking.checkIn)} → ${fmtDate(booking.checkOut)}`);
      td(row, `${labels[booking.stayType] || booking.stayType}${booking.bedNumber ? " · " + booking.bedNumber : ""}\n${booking.quantity} · ${booking.guestCount} guests${booking.guestCity ? " · " + booking.guestCity : ""}`);
      td(row, `${booking.guestName || ""}${booking.phone ? `\n${booking.phone}` : ""}${booking.guestEmail ? `\n${booking.guestEmail}` : ""}`);
      td(row, booking.source);
      td(row, paymentLabels[booking.paymentMethod] || paymentLabels[booking.paymentProvider] || "Not recorded");
      td(row, Number(booking.amountInr) > 0 ? `₹${Number(booking.amountInr).toLocaleString("en-IN")}${booking.amountUsd ? ` / $${Number(booking.amountUsd).toFixed(2)}` : ""}` : "—");
      pill(row, booking.status);
      const cell = document.createElement("td");
      if (booking.status === "awaiting_staff" && booking.payerCountry === "IN") {
        actionButton(cell, "Record verified payment", () => recordPayment(booking));
      } else if (booking.status === "awaiting_staff" && booking.stayType === "twoBhk") {
        actionButton(cell, "Approve & prepare PayPal link", () => approveTwoBhk(booking.reference));
      } else if (booking.status === "pending_payment") {
        cell.textContent = "Payment link expires soon; payment confirms stay.";
      } else if (booking.status === "confirmed" && booking.source !== "website") {
        /* Cancel button is added below for current/upcoming confirmed bookings. */
      } else if (booking.status === "confirmed" && ["paypal", "payu"].includes(booking.paymentProvider)) {
        cell.textContent = `Paid · ${booking.captureId || (booking.paymentProvider === "payu" ? "PayU" : "PayPal")}`;
      }
      if (booking.status === "confirmed") {
        const stay = document.createElement("div"); stay.className = "help"; stay.textContent = `Stay: ${booking.stayStatus || "booked"} · ID: ${booking.idType ? `${booking.idType}${booking.idVerified ? " (verified)" : ""}` : "not recorded"}`; cell.appendChild(stay);
        if (booking.stayStatus === "booked" && String(booking.checkIn || "").slice(0, 10) <= localIso(new Date())) actionButton(cell, "Check in · verify ID", () => updateStay(booking,"check-in"));
        if (booking.stayStatus === "checked_in") {
          actionButton(cell, "Mark checked out", () => updateStay(booking,"check-out"));
          if (booking.phone) { const wa = document.createElement("a"); wa.className = "pill"; wa.target = "_blank"; wa.rel = "noopener"; const digits = String(booking.phone).replace(/\D/g, ""); wa.href = `https://wa.me/${digits.length===10?"91"+digits:digits}?text=${encodeURIComponent(`Hello ${booking.guestName || ""}, this is Awara Hostels. A reminder that your scheduled checkout date is ${fmtDate(booking.checkOut)}. Please contact reception if you need assistance.`)}`; wa.textContent = `Prepare checkout reminder · ${fmtDate(booking.checkOut)}`; cell.appendChild(wa); }
        }
        if (Number(booking.balanceDue) > 0) actionButton(cell, `Collect balance · ₹${Number(booking.balanceDue).toLocaleString("en-IN")}`, () => recordPayment(booking));
        if ((booking.payments || []).length) for (const payment of booking.payments) actionButton(cell, `Print ${payment.kind} receipt`, () => printReceipt(booking,payment));
        if (booking.stayStatus === "checked_out") actionButton(cell, "Print final invoice", () => printReceipt(booking,null,true));
      }
      if (booking.phone && ((booking.payments || []).length || booking.stayStatus === "checked_out")) { const wa = waLink(booking, receiptWhatsAppText(booking)); wa.className = "pill"; wa.textContent = booking.stayStatus === "checked_out" ? "WhatsApp final invoice / receipt" : "WhatsApp receipt"; cell.appendChild(wa); }
      if (!["cancelled","expired"].includes(booking.status) && booking.status === "confirmed" && String(booking.checkOut || "").slice(0, 10) >= localIso(new Date()) && booking.stayStatus !== "checked_out") actionButton(cell, "Edit", () => startEdit(booking)); if (booking.status === "confirmed" && String(booking.checkOut || "").slice(0, 10) >= localIso(new Date()) && booking.stayStatus !== "checked_out") actionButton(cell, "Cancel", (event) => confirmCancelBooking(booking, event.currentTarget), "danger");
      if (["cancelled","expired"].includes(booking.status)) actionButton(cell, "Delete", () => deleteBooking(booking.reference), "danger");
      if (Number(booking.refundDue) > 0) actionButton(cell, "Refund " + money(booking.refundDue), () => recordRefund(booking));
      actionButton(cell, booking.hasIdPhoto ? "ID ✓" : "ID photo", () => handleIdPhoto(booking));
      row.appendChild(cell); body.appendChild(row);
    }
  }
  async function approveTwoBhk(reference) {
    status("main-status", "Checking the 2BHK request and preparing a PayPal link…");
    try {
      const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve-2bhk", reference }) });
      let copied = false;
      try { if (navigator.clipboard) { await navigator.clipboard.writeText(data.paymentUrl); copied = true; } } catch {}
      status("main-status", copied
        ? `2BHK availability approved. PayPal link copied for ${reference}; share it with that guest.`
        : `2BHK availability approved for ${reference}. Copy this payment link and send it to the guest: ${data.paymentUrl}`);
      await load();
    } catch (error) { status("main-status", error.message, true); }
  }
  async function confirmManual(reference) {
    if (!confirm(`Only continue after checking the dates and verifying the guest’s manual payment in your bank or UPI app. Mark ${reference} as confirmed?`)) return;
    const printWindow = window.open("", "_blank", "width=760,height=850");
    status("main-status", "Checking availability and confirming the manually paid booking…");
    try {
      const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm-manual", reference }) });
      status("main-status", `Booking ${data.reference} is confirmed and counted in inventory.`);
      await load();
      const booking = bookings.find((b) => b.reference === reference);
      if (data.receipt && booking && printWindow) printReceipt(booking, data.receipt, false, printWindow);
      else if (printWindow) printWindow.close();
    } catch (error) { if (printWindow) printWindow.close(); status("main-status", error.message, true); }
  }
  function confirmCancelBooking(booking, button) { const cell = button && button.parentElement; if (!cell || cell.querySelector(".cancel-confirm")) return; const box = document.createElement("span"); box.className = "cancel-confirm"; const text = document.createElement("span"); text.textContent = `Pakka cancel karein? ${booking.reference} (${booking.guestName || "Guest"}) cancel ho jayegi. `; text.style.color = "var(--red)"; text.style.fontWeight = "700"; const yes = document.createElement("button"); yes.type = "button"; yes.className = "danger"; yes.textContent = "Haan, cancel karo"; yes.onclick = () => { yes.disabled = true; no.disabled = true; cancelBooking(booking.reference); }; const no = document.createElement("button"); no.type = "button"; no.textContent = "Nahi, rehne do"; no.onclick = () => { box.remove(); button.classList.remove("hidden"); button.focus(); }; box.append(text, yes, no); button.classList.add("hidden"); cell.appendChild(box); yes.focus(); }
    async function cancelBooking(reference) { status("main-status", `Cancelling ${reference}...`);
    try {
      await api("/api/admin-bookings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", reference }) });
      status("main-status", `Booking ${reference} cancelled ho gayi.`); await load();
    } catch (error) { status("main-status", error.message, true); }
  }
  let idPhotoReference = "";
  function pickIdPhoto(reference) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp";
    input.setAttribute("capture", "environment");
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        status("main-status", "Saving ID photo...");
        await uploadIdPhoto(reference, file);
        $("id-photo-modal").hidden = true;
        status("main-status", `ID photo saved for ${reference}.`);
        await load();
      } catch (error) { status("main-status", error.message, true); }
    });
    input.click();
  }
  async function uploadIdPhoto(reference, file) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("ID photo must be a JPEG, PNG or WebP image.");
    const imageBase64 = await resizeIdPhoto(file);
    if (imageBase64.length > 3000000) throw new Error("ID photo is too large. Please use a smaller photo.");
    await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload-id", reference, fileName: file.name || "guest-id.jpg", mimeType: "image/jpeg", imageBase64 }) });
  }
  function resizeIdPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        try {
          const scale = Math.min(1, 1600 / image.naturalWidth);
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL("image/jpeg", 0.8).split(",")[1]);
        } catch (error) { URL.revokeObjectURL(url); reject(error); }
      };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read that photo. Please try another image.")); };
      image.src = url;
    });
  }
  async function handleIdPhoto(booking) {
    if (!booking.hasIdPhoto) { pickIdPhoto(booking.reference); return; }
    try {
      status("main-status", "Opening ID photo...");
      const photo = await api(`/api/admin-bookings?action=id-photo&reference=${encodeURIComponent(booking.reference)}`);
      idPhotoReference = booking.reference;
      $("id-photo-img").src = `data:${photo.mimeType};base64,${photo.imageBase64}`;
      $("id-photo-meta").textContent = booking.reference + " · " + (photo.fileName || "ID photo") + (photo.uploadedAt ? " · uploaded " + new Date(photo.uploadedAt).toLocaleString("en-IN") : "");
      $("id-photo-modal").hidden = false;
      status("main-status", "");
    } catch (error) { status("main-status", error.message, true); }
  }
  $("id-photo-close").addEventListener("click", () => { $("id-photo-modal").hidden = true; $("id-photo-img").removeAttribute("src"); });
  $("id-photo-reupload").addEventListener("click", () => { if (idPhotoReference) pickIdPhoto(idPhotoReference); });
  $("id-photo-modal").addEventListener("click", (event) => { if (event.target === $("id-photo-modal")) $("id-photo-close").click(); });
  function signOut(message) { staffKey = ""; sessionStorage.removeItem(KEY_NAME); $("desk").classList.add("hidden"); $("signed-label").classList.add("hidden"); $("signin").classList.remove("hidden"); $("staff-key").value = ""; if (message) status("login-status", message, true); }
  $("inventory-type").addEventListener("change", () => { $("capacity").max = caps[$("inventory-type").value]; $("blocked").max = caps[$("inventory-type").value]; $("capacity").value = defaultCaps[$("inventory-type").value]; $("blocked").value = 0; });
  document.addEventListener("submit", async (event) => { if (!event.target || event.target.id !== "login-form") return; event.stopPropagation();
    event.preventDefault();
    const entered = $("staff-key").value.trim();
    if (!entered) { status("login-status", "Pehle staff key dalo.", true); return; }
    staffKey = entered;
    const button = event.target.querySelector("button[type=submit], button");
    if (button) button.disabled = true;
    status("login-status", "Key check ho rahi hai…");
    try {
      await api("/api/admin-bookings?action=whoami");
      sessionStorage.setItem(KEY_NAME, staffKey);
      status("login-status", "");
      $("signin").classList.add("hidden"); $("desk").classList.remove("hidden"); $("signed-label").classList.remove("hidden");
      await load();
    } catch (error) {
      staffKey = ""; sessionStorage.removeItem(KEY_NAME);
      status("login-status", loginErrorText(error), true);
    } finally { if (button) button.disabled = false; }
  });
  $("logout").addEventListener("click", signOut);
  $("range-form").addEventListener("submit", (event) => { event.preventDefault(); load(); });
  $("inventory-form").addEventListener("submit", async (event) => {
    event.preventDefault(); status("inventory-status", "Saving inventory…");
    try {
      const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set-inventory", from: $("inventory-from").value, to: $("inventory-to").value, stayType: $("inventory-type").value, capacity: Number($("capacity").value), blocked: Number($("blocked").value) }) });
      status("inventory-status", `Saved ${data.updated} nights.`); $("from-date").value = $("inventory-from").value; $("to-date").value = $("inventory-to").value; await load();
    } catch (error) { status("inventory-status", error.message, true); }
  });
  const OTA_SOURCES = new Set(["booking.com", "makemytrip", "goibibo", "agoda", "hostelworld"]); function isOtaSource() { return OTA_SOURCES.has($("source").value); } function syncManualRequirements() { const ota = isOtaSource(); $("manual-phone").required = false; $("manual-phone-label").firstChild.textContent = ota ? "Phone / WhatsApp (OTA ke liye optional) " : "Phone / WhatsApp * (pehle ye bharo — purana guest auto-fill hoga) "; $("manual-id-label").firstChild.textContent = ota ? "Guest ID photo (OTA: check-in par le sakte ho) " : "Guest ID photo * (required) "; } $("source").addEventListener("change", () => { try { syncManualRequirements(); } catch (e) {} }); try { syncManualRequirements(); } catch (e) {} ["input", "change"].forEach((evName) => $("manual-form").addEventListener(evName, () => { const s = $("manual-status"); if (s && s.classList.contains("error")) status("manual-status", ""); const pe = $("manual-phone-error"); if (pe) pe.classList.add("hidden"); })); $("manual-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (editingReference && !isOtaSource() && !$("manual-phone").value.trim()) { const phoneError = $("manual-phone-error"); if (phoneError) { phoneError.textContent = "Phone number zaroori hai. Guest ka mobile number dalo."; phoneError.classList.remove("hidden"); } status("manual-status", "Phone number zaroori hai. Guest ka mobile number dalo.", true); $("manual-phone").scrollIntoView({ behavior: "smooth", block: "center" }); $("manual-phone").focus(); return; } if (editingReference) {
      status("manual-status", "Booking update ho rahi hai…");
      try {
        await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "update-booking", reference: editingReference, stayType: $("manual-type").value, checkIn: $("manual-in").value, checkOut: $("manual-out").value, quantity: Number($("manual-quantity").value), guestCount: Number($("manual-guests").value), guestName: $("manual-name").value, guestEmail: $("manual-email").value.trim(), phone: $("manual-phone").value, note: $("manual-note").value, totalAmount: Number($("manual-total").value), discountAmount: Math.max(0, Number($("manual-discount").value) || 0), guestAddress: $("manual-address").value, guestCity: $("manual-city").value, bedNumber: $("manual-bed").value, idNumberLast4: $("manual-id-last4").value, guestState: $("manual-state").value, guestPin: $("manual-pin").value, emergencyName: $("manual-emergency-name").value, emergencyPhone: $("manual-emergency-phone").value, idType: $("manual-id-type").value }) });
        status("manual-status", editingReference + " update ho gayi."); editingReference = ""; totalEdited = false; $("manual-submit").textContent = "Record this confirmed booking"; $("manual-cancel-edit").classList.add("hidden"); await load();
      } catch (error) { status("manual-status", error.message, true); }
      return;
    }
    status("manual-status", "Recording the reservation…");
    let printWindow = null; // Receipt tab sirf booking save hone ke baad khulega; failed submit par blank tab nahi khulega.
    try {
      const isOta = isOtaSource(); if (!isOta && !$("manual-phone").value.trim()) { const phoneError = $("manual-phone-error"); if (phoneError) { phoneError.textContent = "Phone number zaroori hai. Guest ka mobile number dalo."; phoneError.classList.remove("hidden"); } status("manual-status", "Phone number zaroori hai. Guest ka mobile number dalo.", true); $("manual-phone").scrollIntoView({ behavior: "smooth", block: "center" }); $("manual-phone").focus(); if (printWindow) printWindow.close(); return; } const phoneErrorOk = $("manual-phone-error"); if (phoneErrorOk) phoneErrorOk.classList.add("hidden"); const idFile = $("manual-id-photo").files[0]; if (!idFile && !savedGuestHasId && !isOta) { status("manual-status", "ID photo is required. Please add the guest ID photo before saving.", true); if (printWindow) printWindow.close(); return; } const idPhoto = idFile ? { fileName: idFile.name, mimeType: "image/jpeg", imageBase64: await resizeIdPhoto(idFile) } : null; const amountPaid = Number($("manual-paid").value || 0);
      const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "manual-booking", guestEmail: $("manual-email").value.trim(), dateOfBirth: $("manual-dob").value || null, idPhoto, source: $("source").value, paymentMethod: $("manual-payment-mode").value, totalAmount: Number($("manual-total").value), discountAmount: Math.max(0, Number($("manual-discount").value) || 0), amountPaid, stayType: $("manual-type").value, checkIn: $("manual-in").value, checkOut: $("manual-out").value, quantity: Number($("manual-quantity").value), guestCount: Number($("manual-guests").value), guestName: $("manual-name").value, phone: $("manual-phone").value, note: $("manual-note").value, guestAddress: $("manual-address").value, guestCity: $("manual-city").value, guestState: $("manual-state").value, guestPin: $("manual-pin").value, emergencyName: $("manual-emergency-name").value, emergencyPhone: $("manual-emergency-phone").value, idType: $("manual-id-type").value, idNumberLast4: $("manual-id-last4").value, bedNumber: $("manual-bed").value, promoOptIn: $("manual-promo-optin").checked }) });
      status("manual-status", `Saved as ${data.reference}; dates are reserved${data.receipt ? ` and receipt ${data.receipt.receiptNumber} is ready` : ""}.`); $("from-date").value = $("manual-in").value; $("to-date").value = $("manual-out").value; await load();
      if ($("manual-id-photo").files[0]) { $("manual-id-photo").value = ""; $("manual-id-preview").classList.add("hidden"); }
      if (data.receipt) { const booking = bookings.find((b) => b.reference === data.reference) || { reference:data.reference, guestName:$("manual-name").value, phone:$("manual-phone").value, stayType:$("manual-type").value, checkIn:$("manual-in").value, checkOut:$("manual-out").value, guestCount:Number($("manual-guests").value), source:$("source").value, amountInr:Number($("manual-total").value), paidTotal:Number($("manual-paid").value), payments:[] }; printWindow = window.open("", "_blank", "width=760,height=850"); if (printWindow) printReceipt(booking, data.receipt, false, printWindow); else status("manual-status", "Booking saved. Allow pop-ups to print the receipt."); }
    } catch (error) { if (printWindow) printWindow.close(); status("manual-status", error.message, true); }
  });

  $("manual-type").addEventListener("change", () => { totalEdited = false;
    const type = $("manual-type").value;
    $("manual-quantity").max = caps[type];
    $("manual-quantity").value = 1;
    $("manual-guests").max = ({ hall: 4, fourBed: 4, eightBed: 8, cooler: 2, ac: 3, twoBhk: 8 })[type];
    $("manual-guests").value = Math.min(Number($("manual-guests").value) || 1, Number($("manual-guests").max));
    updateEstimate();
  });
  $("manual-total").addEventListener("input", () => { totalEdited = true; });
  function updateEstimate() {
    const nights = Math.max(1, Math.round((Date.parse(`${$("manual-out").value}T00:00:00Z`) - Date.parse(`${$("manual-in").value}T00:00:00Z`))/86400000));
    const type = $("manual-type").value;
    const nightly = type === "twoBhk" && Number($("manual-guests").value) > 5 ? 3500 : rates[type];
    const quantity = ["hall","eightBed"].includes(type) ? Number($("manual-quantity").value || 1) : 1;
    const gross = nightly * nights * quantity; const discount = Math.min(gross, Math.max(0, Number($("manual-discount").value) || 0)); if (!totalEdited) $("manual-total").value = String(gross - discount); const hint = $("manual-estimate"); if (hint) hint.textContent = money(nightly) + " × " + quantity + " × " + nights + " night(s) = " + money(gross) + (discount > 0 ? " − discount " + money(discount) + " = " + money(gross - discount) : "");
  }
  ["manual-in","manual-out","manual-quantity","manual-guests", "manual-discount"].forEach((id) => { $(id).addEventListener("change", updateEstimate); $(id).addEventListener("input", updateEstimate); });

  $("inventory-type").dispatchEvent(new Event("change"));
  $("manual-type").dispatchEvent(new Event("change"));
  $("manual-phone").addEventListener("input", lookupGuest); const promoPayload = () => ({ action: "send-promo", subject: $("promo-subject").value.trim(), message: $("promo-message").value.trim(), discount: $("promo-discount").value.trim(), code: $("promo-code").value.trim(), validity: $("promo-validity").value.trim() });
  const updatePromoPreview = () => { const d = promoPayload(); const lines = [d.discount ? "Offer: " + d.discount : "", d.code ? "Promo code: " + d.code : "", d.validity ? "Valid: " + d.validity : ""].filter(Boolean); $("promo-preview").textContent = (d.subject || "(subject)") + "\n\nHi Guest,\n\n" + (d.message || "(message)") + (lines.length ? "\n\n" + lines.join("\n") : "") + "\n\n- Awara Hostels"; };
  ["promo-subject","promo-message","promo-discount","promo-code","promo-validity"].forEach((id) => $(id).addEventListener("input", updatePromoPreview));
  $("promo-test").addEventListener("click", async () => { const to = $("promo-test-email").value.trim(); if (!to) { status("promo-status", "Pehle test email likho.", true); return; } status("promo-status", "Test email bhej rahe hain…"); try { const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...promoPayload(), testEmail: to }) }); status("promo-status", data.sent ? "Test email gaya: " + to : "Test email nahi gaya — email setup check karo.", !data.sent); } catch (error) { status("promo-status", error.message, true); } });
  $("promo-form").addEventListener("submit", async (event) => { event.preventDefault(); if (!confirm("Promotion email permission wale sab guests ko jayega. Pakka bhejein?")) return; $("promo-send").disabled = true; status("promo-status", "Sending promotion email..."); try { const data = await api("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(promoPayload()) }); status("promo-status", "Promotion email sent to " + data.sent + " guest(s). Failed: " + data.failed + "."); const box = $("promo-whatsapp"); box.replaceChildren(); const title = document.createElement("p"); title.textContent = "WhatsApp links (birthday guests):"; box.appendChild(title); for (const guest of birthdayGuests) { const row = document.createElement("p"); row.textContent = (guest.name || "Guest") + " - " + guest.phone + " "; row.appendChild(waLink(guest, promoPayload().subject + "\n\n" + promoPayload().message)); box.appendChild(row); } } catch (error) { status("promo-status", error.message, true); } finally { $("promo-send").disabled = false; } });
  const downloadCsv = (name, rows) => { const csv = rows.map((row) => row.map((cell) => '"' + String(cell ?? "").replace(/"/g, '""') + '"').join(",")).join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = name; a.click(); URL.revokeObjectURL(a.href); };
  $("bookings-csv").addEventListener("click", () => { if (userRole !== "owner") { status("report-status", "CSV download owner-only hai.", true); return; } if (!confirm("Bookings CSV me guest naam, phone aur email hoga. Surakshit jagah rakho. Download karein?")) return; downloadCsv("awara-bookings.csv", [["Reference","Guest","Phone","Email","City","Stay","Bed","Check-in","Check-out","Guests","Source","Status","Total INR","Paid INR","Balance INR"], ...bookings.map((b) => [b.reference,b.guestName,b.phone,b.guestEmail,b.guestCity,labels[b.stayType]||b.stayType,b.bedNumber,b.checkIn,b.checkOut,b.guestCount,b.source,b.status,b.amountInr,b.paidTotal,b.balanceDue])]); });
  $("guests-csv").addEventListener("click", async () => { if (userRole !== "owner") { status("report-status", "CSV download owner-only hai.", true); return; } if (!confirm("Guests CSV me guest naam, phone aur email hoga. Surakshit jagah rakho. Download karein?")) return; try { const data = await api("/api/admin-bookings?action=guests&q="); downloadCsv("awara-guests.csv", [["Guest","Phone","Email","Stays","Last check-out","Total spent INR"], ...(data.guests||[]).map((g) => [g.name,g.phone,g.email,g.totalStays,g.lastCheckOut,g.totalSpent])]); } catch (error) { status("report-status", error.message, true); } });
  $("report-form").addEventListener("submit", (event) => { event.preventDefault(); loadReport(); }); $("report-csv").addEventListener("click", async () => { if (!lastReport) await loadReport(); if (!lastReport) return; const rows = [["Metric", "Value"], ["Period", lastReport.period], ["Start", lastReport.startDate], ["End", lastReport.endDate], ["Total bookings", lastReport.totalBookings], ["Total guests", lastReport.totalGuests], ["Occupancy %", lastReport.occupancyPercent], ["Total revenue", lastReport.totalRevenue], ["Advance received", lastReport.advanceReceived], ["Refunds", lastReport.refunds || 0], ["Balance due", lastReport.balanceDue], ["Cancellations", lastReport.cancellations]]; for (const entry of Object.entries(lastReport.bookingsBySource || {})) rows.push(["Bookings - " + entry[0], entry[1]]); for (const entry of Object.entries(lastReport.revenueByRoomType || {})) rows.push(["Revenue - " + (labels[entry[0]] || entry[0]), entry[1]]); const csv = rows.map((row) => row.map((cell) => "\"" + String(cell).replace(/"/g, "\"\"") + "\"").join(",")).join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "awara-report-" + lastReport.period + "-" + (lastReport.startDate || lastReport.date) + ".csv"; a.click(); URL.revokeObjectURL(a.href); }); $("manual-cancel-edit").addEventListener("click", () => { editingReference = ""; totalEdited = false; totalEdited = false; $("manual-submit").textContent = "Record this confirmed booking"; $("manual-cancel-edit").classList.add("hidden"); status("manual-status", "Edit cancel ho gaya."); });
  $("manual-id-photo").addEventListener("change", () => { const f = $("manual-id-photo").files[0]; const img = $("manual-id-preview"); if (!f) { img.classList.add("hidden"); return; } if (!["image/jpeg","image/png","image/webp"].includes(f.type)) { status("manual-status", "ID photo JPEG, PNG ya WebP honi chahiye.", true); $("manual-id-photo").value = ""; return; } img.src = URL.createObjectURL(f); img.classList.remove("hidden"); });
  if ($("booking-search")) $("booking-search").addEventListener("input", () => renderBookings(bookings));
  const goModule = (name) => { const b = document.querySelector('[data-nav="' + name + '"]'); if (b) b.click(); };
  if ($("qa-new")) $("qa-new").addEventListener("click", () => { goModule("bookings"); document.getElementById("manual-form").scrollIntoView({ behavior: "smooth" }); $("manual-phone").focus(); });
  if ($("qa-arrivals")) $("qa-arrivals").addEventListener("click", () => { goModule("dashboard"); $("arrivals-list").scrollIntoView({ behavior: "smooth" }); });
  if ($("qa-dues")) $("qa-dues").addEventListener("click", () => { goModule("bookings"); const due = bookings.filter((b) => Number(b.balanceDue) > 0 && b.status === "confirmed"); status("main-status", due.length ? due.length + " booking par balance due hai: " + due.map((b) => b.guestName + " " + money(b.balanceDue)).join(", ") : "Koi balance due nahi hai."); });
  if ($("offer-whatsapp-load")) $("offer-whatsapp-load").addEventListener("click", async () => {
    const box = $("offer-whatsapp-list"); box.textContent = "Loading…";
    try { const data = await api("/api/admin-bookings?action=offer-guests"); box.replaceChildren();
      if (!data.guests.length) { box.textContent = "Abhi kisi past guest ne offer ki permission nahi di hai. Entry ke time permission wala tick lagao."; return; }
      const msg = "Namaste! Awara Hostels, Chowk Lucknow se special offer — " + ($("promo-discount").value || "discount") + ($("promo-code").value ? " code " + $("promo-code").value : "") + ". Booking ke liye reply karein.";
      for (const g of data.guests) { const p = document.createElement("p"); p.textContent = (g.name || "Guest") + " · " + g.phone + " "; p.appendChild(waLink(g, msg)); box.appendChild(p); }
    } catch (error) { box.textContent = error.message; }
  });
  setDefaults();
  if (staffKey) { $("staff-key").value = staffKey; $("signin").classList.add("hidden"); $("desk").classList.remove("hidden"); $("signed-label").classList.remove("hidden"); load(); }
  window.addEventListener("awara-staff-login",()=>{staffKey=sessionStorage.getItem(KEY_NAME)||staffKey;load();});
  window.setInterval(() => { if (staffKey) load(); }, 60000);
  window.__awaraStaffReady = true;
})();
(() => { const $ = (id) => document.getElementById(id); const money = (v) => "₹" + Number(v || 0).toLocaleString("en-IN"); const iso = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; function defaults(){ const t = iso(new Date()); const plus = (n) => { const d = new Date(); d.setDate(d.getDate()+n); return iso(d); }; const set = (id,v) => { const el = $(id); if (el && !el.value) el.value = v; }; set("from-date",plus(-60)); set("to-date",plus(30)); set("inventory-from",t); set("inventory-to",plus(1)); set("manual-in",t); set("manual-out",plus(1)); set("report-date",t); } async function loadDash(){ const key = sessionStorage.getItem("awara_staff_key") || ""; if (!key) return; defaults(); const st = $("dashboard-status"); if (st) st.textContent = "Dashboard load ho raha hai…"; try { const r = await fetch("/api/admin-bookings?action=dashboard", { cache: "no-store", headers: { Authorization: `Bearer ${key}` } }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "Dashboard load nahi hua."); const show = (id,v) => { const el = $(id); if (el) el.textContent = v; }; show("dash-checkins", d.checkInsToday); show("dash-checkouts", d.checkOutsToday); show("dash-inhouse", d.guestsInHouse); if (d.availability) show("dash-availability", "Hall " + d.availability.hall + " · 8-Bed " + d.availability.eightBed + " · Family " + d.availability.familyDormitory + " · 1BHK " + d.availability.oneBhk); show("dash-revenue-today", money(d.revenueToday)); show("dash-revenue-month", money(d.revenueThisMonth)); show("dash-total-bookings", d.totalBookings); show("dash-balance", money(d.balanceDue)); const list = (id, rows, empty) => { const box = $(id); if (!box) return; box.replaceChildren(); if (!rows || !rows.length) { const p = document.createElement("p"); p.className = "help"; p.textContent = empty; box.appendChild(p); return; } for (const row of rows) { const p = document.createElement("p"); p.textContent = (row.guest_name || "Guest") + " · " + (row.stay_type || "") + " · " + (row.guest_count || 1) + " guest" + (row.phone ? " · " + row.phone : ""); box.appendChild(p); } }; list("arrivals-list", d.arrivals, "Aaj koi check-in nahi hai."); list("departures-list", d.departures, "Aaj koi check-out nahi hai."); if (st) st.textContent = ""; } catch (e) { if (st) st.textContent = e.message; } } window.addEventListener("awara-staff-login", loadDash); defaults(); if (sessionStorage.getItem("awara_staff_key")) loadDash(); })();

(()=>{const $=(id)=>document.getElementById(id);const esc=(v)=>String(v??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));const plus=(days)=>{const d=new Date();d.setDate(d.getDate()+days);return d.toISOString().slice(0,10);};async function loadList(){if(window.__awaraStaffReady)return;const key=sessionStorage.getItem("awara_staff_key");if(!key)return;const fromEl=$("from-date"),toEl=$("to-date");if(fromEl&&!fromEl.value)fromEl.value=plus(-60);if(toEl&&!toEl.value)toEl.value=plus(30);const from=fromEl?fromEl.value:plus(-60),to=toEl?toEl.value:plus(30);try{const r=await fetch("/api/admin-bookings?from="+encodeURIComponent(from)+"&to="+encodeURIComponent(to),{headers:{Authorization:"Bearer "+key}});const data=await r.json();if(!r.ok||!Array.isArray(data.bookings))return;const rows=$("booking-rows");if(!rows)return;const list=data.bookings;if($("booking-count"))$("booking-count").textContent=String(list.length);if($("confirmed-count"))$("confirmed-count").textContent=String(list.filter((b)=>b.status==="confirmed").length);if($("pending-count"))$("pending-count").textContent=String(list.filter((b)=>b.status!=="confirmed"&&b.status!=="cancelled").length);rows.innerHTML=list.length?list.map((b)=>"<tr><td><strong>"+esc(b.reference)+"</strong><br>"+esc(String(b.checkIn).slice(0,10))+" to "+esc(String(b.checkOut).slice(0,10))+"</td><td>"+esc(b.stayType||"")+"</td><td>"+esc(b.guestName||"")+"<br>"+esc(b.phone||"")+"</td><td>"+esc(b.source||"")+"</td><td>"+esc(b.paymentMethod||"")+"</td><td>"+esc(b.amountInr??"")+"</td><td>"+esc(b.status||"")+"</td><td>"+(b.status==="cancelled"?"<span>Cancelled</span>":'<button type="button" class="button secondary" data-cancel-booking="'+esc(b.reference)+'">Cancel</button>')+"</td></tr>").join(""):"<tr><td colspan=\"8\">No bookings in this date range.</td></tr>";}catch(e){}}
const form=$("range-form");if(form)form.addEventListener("submit",(e)=>{e.preventDefault();setTimeout(()=>{const rows=$("booking-rows");if(!rows||!rows.children.length||($("booking-count")&&$("booking-count").textContent==="0"))loadList();},800);});
window.addEventListener("awara-staff-login",()=>setTimeout(loadList,1200));const addCancelButtons=()=>{return;document.querySelectorAll("#booking-rows tr").forEach((row)=>{const cells=row.querySelectorAll("td");if(cells.length<8||cells[cells.length-1].querySelector("[data-cancel-booking]")||/cancel/i.test(cells[cells.length-1].textContent))return;const status=(cells[cells.length-2].textContent||"").trim().toLowerCase();if(status==="cancelled"){cells[cells.length-1].textContent="Cancelled";return;}const reference=(((cells[0].querySelector("strong")||{}).textContent||cells[0].textContent||"").trim().split(/\s+/)[0]||"");if(!reference)return;const btn=document.createElement("button");btn.type="button";btn.className="button secondary";btn.textContent="Cancel";btn.setAttribute("data-cancel-booking",reference);cells[cells.length-1].appendChild(btn);});};const rowsEl=document.getElementById("booking-rows");if(rowsEl)new MutationObserver(addCancelButtons).observe(rowsEl,{childList:true,subtree:true});addCancelButtons();document.addEventListener("click",async(e)=>{const btn=e.target.closest("[data-cancel-booking]");if(!btn)return;const reference=btn.getAttribute("data-cancel-booking");if(!window.confirm("Cancel booking "+reference+"?"))return;btn.disabled=true;try{const key=sessionStorage.getItem("awara_staff_key");const r=await fetch("/api/admin-bookings",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({action:"cancel",reference})});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error||"Booking cancel nahi ho payi.");window.alert("Booking "+reference+" cancelled.");await loadList();}catch(err){window.alert(err.message||"Booking cancel nahi ho payi.");btn.disabled=false;}});setTimeout(()=>{const rows=$("booking-rows");if(!rows||!rows.children.length)loadList();},1500);})();
