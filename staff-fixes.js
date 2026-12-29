/* Awara staff fixes (2026-12-27): reports, manual tariff, booking search,
   guests retry, housekeeping occupancy, cancel visibility, dashboard match.
   Loaded last; overrides broken handlers without touching booking data. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var money = function (n) { return '₹' + Number(n || 0).toLocaleString('en-IN'); };
  function todayIST() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
  function addDays(iso, d) { var t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); }
  function key() { return sessionStorage.getItem('awara_staff_key') || localStorage.getItem('awara_staff_key') || (($('staff-key') || {}).value || ''); }
  function api(path) {
    return fetch(path, { headers: { Authorization: 'Bearer ' + key() } }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
        return d;
      });
    });
  }
  var listCache = {}, listInflight = {};
  function fetchList(from, to) {
    var k = from + '|' + to;
    if (listCache[k] && Date.now() - (listCache[k].__at || 0) < 10000) return Promise.resolve(listCache[k]);
    if (!listInflight[k]) listInflight[k] = api('/api/admin-bookings?action=list&from=' + from + '&to=' + to).then(function (d) {
      listCache[k] = d.bookings || d.items || []; listCache[k].__at = Date.now();
      return listCache[k];
    }).finally(function () { delete listInflight[k]; });
    return listInflight[k];
  }
  function statusOf(b) { return String(b.status || '').toLowerCase(); }
  function amountOf(b) { return Number(b.amountInr != null ? b.amountInr : (b.totalAmount != null ? b.totalAmount : (b.total || 0))) || 0; }
  function paidOf(b) { return Number(b.paidTotal != null ? b.paidTotal : (b.amountPaid != null ? b.amountPaid : (b.paid || 0))) || 0; }
  function currentBookings(list) {
    var t = todayIST();
    return list.filter(function (b) { return statusOf(b) === 'confirmed' && b.checkIn <= t && b.checkOut > t; });
  }

  /* 2. Manual booking: tariff x quantity x nights - discount */
  var RATES = { hall: 250, eightBed: 400, fourBed: 1499, family: 1499, familyDormitory: 1499, cooler: 999, oneBhkCooler: 999, ac: 1500, oneBhkAc: 1500, oneBhk: 999, twoBhk: 2999 };
  var lastManualSig = '';
  function updateManual(force) {
    var typeEl = $('manual-type'), totalEl = $('manual-total');
    if (!typeEl || !totalEl) return;
    var type = typeEl.value;
    var qty = Math.max(1, Number(($('manual-quantity') || {}).value) || 1);
    var guests = Math.max(1, Number(($('manual-guests') || {}).value) || 1);
    var inD = ($('manual-in') || {}).value, outD = ($('manual-out') || {}).value;
    var discount = Math.max(0, Number(($('manual-discount') || {}).value) || 0);
    var sig = [type, qty, guests, inD, outD, discount].join('|');
    if (!force && sig === lastManualSig) return;
    lastManualSig = sig;
    var nights = 1;
    if (inD && outD) nights = Math.max(1, Math.round((new Date(outD) - new Date(inD)) / 86400000));
    var rate = RATES[type] || 0;
    if (type === 'twoBhk' && guests > 5) rate = 3500;
    var gross = rate * qty * nights;
    var finalTotal = Math.max(0, gross - discount);
    /* Staff-entered final total is kept as-is (can exceed tariff); staff.js auto-calculates only until staff edits it. */
    var est = $('manual-estimate');
    if (est) est.textContent = money(rate) + ' × ' + qty + ' × ' + nights + (nights === 1 ? ' night' : ' nights') + ' = ' + money(gross) + (discount ? ' − discount ' + money(discount) : '') + ' → Final total ' + money(finalTotal);
  }
  ['manual-type', 'manual-quantity', 'manual-guests', 'manual-in', 'manual-out', 'manual-discount'].forEach(function (id) {
    var el = $(id);
    if (el) { el.addEventListener('input', function () { updateManual(true); }); el.addEventListener('change', function () { updateManual(true); }); }
  });
  setInterval(function () { updateManual(false); }, 800);
  updateManual(true);

  /* 1. Reports: prevent reload, render in page */
  var reportForm = $('report-form');
  if (reportForm) reportForm.addEventListener('submit', function (e) {
    e.preventDefault(); e.stopPropagation();
    var period = ($('report-period') || {}).value || 'daily';
    var date = ($('report-date') || {}).value || todayIST();
    var start = date, end = date;
    if (period === 'weekly') start = addDays(date, -6);
    if (period === 'monthly') { start = date.slice(0, 8) + '01'; end = addDays(date.slice(0, 8) + '01', 32).slice(0, 8) + '01'; end = addDays(end, -1); }
    var out = $('report-output') || $('report-results');
    if (!out) { out = document.createElement('div'); out.id = 'report-output'; reportForm.parentNode.appendChild(out); }
    out.innerHTML = '<p>Loading report…</p>';
    fetchList(addDays(start, -14), end).then(function (list) {
      var rows = list.filter(function (b) { return b.checkIn <= end && b.checkOut > start; });
      var confirmed = rows.filter(function (b) { return statusOf(b) === 'confirmed'; });
      var cancelled = rows.filter(function (b) { return statusOf(b) === 'cancelled'; });
      var revenue = confirmed.reduce(function (s, b) { return s + amountOf(b); }, 0);
      var collected = confirmed.reduce(function (s, b) { return s + paidOf(b); }, 0);
      var html = '<h3>' + esc(period) + ' report: ' + esc(start) + (start !== end ? ' to ' + esc(end) : '') + '</h3>'
        + '<p><strong>' + rows.length + '</strong> bookings · <strong>' + confirmed.length + '</strong> confirmed · <strong>' + cancelled.length + '</strong> cancelled · Revenue <strong>' + money(revenue) + '</strong> · Collected <strong>' + money(collected) + '</strong> · Balance <strong>' + money(revenue - collected) + '</strong></p>';
      if (!rows.length) html += '<p>No bookings in this period.</p>';
      else {
        html += '<table><thead><tr><th>Reference</th><th>Guest</th><th>Stay</th><th>Check-in</th><th>Check-out</th><th>Status</th><th>Total</th><th>Paid</th><th>Balance</th></tr></thead><tbody>'
          + rows.map(function (b) { return '<tr><td>' + esc(b.reference) + '</td><td>' + esc(b.guestName) + '</td><td>' + esc(b.stayType) + '</td><td>' + esc(b.checkIn) + '</td><td>' + esc(b.checkOut) + '</td><td>' + esc(b.status) + '</td><td>' + money(amountOf(b)) + '</td><td>' + money(paidOf(b)) + '</td><td>' + money(amountOf(b) - paidOf(b)) + '</td></tr>'; }).join('')
          + '</tbody></table>';
      }
      out.innerHTML = html;
    }).catch(function (err) { out.innerHTML = '<p>Could not load report: ' + esc(err.message) + '</p>'; });
  }, true);

  /* 3 + 6. Bookings search filter and cancel visibility */
  var searchBookings = [];
  function refreshSearchData() {
    var from = ($('from-date') || {}).value || addDays(todayIST(), -30);
    var to = ($('to-date') || {}).value || addDays(todayIST(), 60);
    if (!key()) return;
    fetchList(from, to).then(function (list) { searchBookings = list; applyBookingRows(); }).catch(function () {});
  }
  function applyBookingRows() {
    var tbody = $('booking-rows'); if (!tbody) return;
    var q = (($('booking-search') || {}).value || '').trim().toLowerCase();
    var byRef = {};
    searchBookings.forEach(function (b) { byRef[b.reference] = b; });
    var today = todayIST(), visible = 0;
    Array.prototype.forEach.call(tbody.querySelectorAll('tr'), function (row) {
      var text = row.textContent || '';
      var dates = text.match(/\d{4}-\d{2}-\d{2}/g) || [];
      var checkOut = dates[1] || dates[0] || '';
      var isConfirmed = /confirmed/i.test(text) && !/cancelled|expired/i.test(text);
      row.querySelectorAll('button').forEach(function (btn) {
        /* Cancel visibility is decided by the main render in staff.js; do not hide it here. */
      });
      var ref = (row.querySelector('td') || {}).textContent || '';
      var b = byRef[ref.trim()] || {};
      var hay = (text + ' ' + (b.guestName || '') + ' ' + (b.phone || '') + ' ' + (b.reference || '')).toLowerCase();
      var show = !q || hay.indexOf(q) !== -1 || hay.replace(/\D/g, '').indexOf(q.replace(/\D/g, '')) !== -1 && q.replace(/\D/g, '').length >= 4;
      row.style.display = show ? '' : 'none';
      if (show) visible++;
    });
    var note = $('fixes-no-match');
    if (q && !visible) {
      if (!note) { note = document.createElement('p'); note.id = 'fixes-no-match'; tbody.closest('table').parentNode.appendChild(note); }
      note.textContent = 'No bookings match “' + q + '”.'; note.style.display = '';
    } else if (note) note.style.display = 'none';
  }
  var searchEl = $('booking-search');
  if (searchEl) { searchEl.addEventListener('input', applyBookingRows); searchEl.addEventListener('keyup', applyBookingRows); }
  var tbodyEl = $('booking-rows');
  if (tbodyEl) new MutationObserver(function () { applyBookingRows(); }).observe(tbodyEl, { childList: true });
  setInterval(function () { applyBookingRows(); }, 2000);
  refreshSearchData();

  /* 4. Guests: retry on first open, fall back to bookings-derived register */
  var guestsBusy = false, guestsDoneAt = 0;
  function renderGuests(guests, birthdays) {
    var list = $('guest-list');
    if (list) {
      list.innerHTML = guests.length ? '<table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>City</th><th>Stays</th><th>Last stay</th></tr></thead><tbody>'
        + guests.map(function (g) { return '<tr><td>' + esc(g.name || g.guestName) + '</td><td>' + esc(g.phone) + '</td><td>' + esc(g.email) + '</td><td>' + esc(g.city || g.guestCity) + '</td><td>' + esc(g.stays || g.bookingCount || '') + '</td><td>' + esc(g.lastStay || g.checkIn || '') + '</td></tr>'; }).join('')
        + '</tbody></table>' : '<p>No guests yet.</p>';
    }
    var total = $('guests-total'); if (total) total.textContent = guests.length + ' guests';
    var bEl = $('birthday-list') || $('birthdays-list');
    if (bEl) bEl.innerHTML = birthdays.length ? '<ul>' + birthdays.map(function (g) { return '<li>' + esc(g.name || g.guestName) + ' — ' + esc(g.dateOfBirth || g.birthday || '') + '</li>'; }).join('') + '</ul>' : '<p>No birthdays in the next 7 days.</p>';
    var recipients = guests.filter(function (g) { return g.email || g.phone; });
    ['promo-recipients', 'promotion-recipients', 'recipients-list', 'promo-list'].forEach(function (id) {
      var el = $(id);
      if (el) el.innerHTML = '<p><strong>' + recipients.length + '</strong> recipients</p><ul>' + recipients.slice(0, 50).map(function (g) { return '<li>' + esc(g.name || g.guestName) + ' — ' + esc(g.email || g.phone) + '</li>'; }).join('') + '</ul>';
    });
  }
  function loadGuestsFix() {
    if (guestsBusy || !key() || Date.now() - guestsDoneAt < 15000) return;
    var section = $('guests-section');
    var list = $('guest-list');
    if (!section || !list) return;
    var broken = /could not load|loading guests/i.test(list.textContent || '') || !list.querySelector('table');
    var bEl = $('birthday-list');
    if (!broken && bEl && bEl.textContent.trim() && !/loading/i.test(bEl.textContent)) return;
    guestsBusy = true;
    var attempt = function (n) {
      return api('/api/admin-bookings?action=guests&q=').then(function (d) {
        var guests = d.guests || [];
        var birthdays = d.birthdays || guests.filter(function (g) { return g.dateOfBirth; });
        renderGuests(guests, birthdays);
      }).catch(function (err) {
        if (n < 2) return new Promise(function (res) { setTimeout(res, 1200); }).then(function () { return attempt(n + 1); });
        return fetchList(addDays(todayIST(), -730), addDays(todayIST(), 365)).then(function (bookings) {
          var seen = {}, guests = [];
          bookings.forEach(function (b) {
            var k = (b.phone || b.guestName || '').toLowerCase();
            if (!k || seen[k]) { if (seen[k]) seen[k].stays++; return; }
            seen[k] = { name: b.guestName, phone: b.phone, email: b.email, city: b.guestCity, stays: 1, lastStay: b.checkIn, dateOfBirth: b.dateOfBirth };
            guests.push(seen[k]);
          });
          renderGuests(guests, guests.filter(function (g) { return g.dateOfBirth; }));
        });
      });
    };
    attempt(0).finally(function () { guestsBusy = false; guestsDoneAt = Date.now(); });
  }
  setInterval(loadGuestsFix, 2500);

  /* 5 + dashboard. Occupancy from today's confirmed bookings */
  var UNIT_TYPE = { H: 'hall', B: 'eightBed', F: 'family', C: 'cooler', A: 'ac', T: 'twoBhk' };
  function typeMatches(bookingType, unitType) {
    if (bookingType === unitType) return true;
    if (unitType === 'family' && (bookingType === 'fourBed' || bookingType === 'familyDormitory')) return true;
    if (unitType === 'cooler' && bookingType === 'oneBhkCooler') return true;
    if (unitType === 'ac' && bookingType === 'oneBhkAc') return true;
    return false;
  }
  function applyOccupancy() {
    if (!key()) return;
    fetchList(addDays(todayIST(), -30), addDays(todayIST(), 30)).then(function (list) {
      var current = currentBookings(list);
      var today = todayIST();
      /* Dashboard cards by label */
      var inHouse = current.reduce(function (s, b) { return s + (Number(b.guestCount) || 1); }, 0);
      var arrivals = list.filter(function (b) { return statusOf(b) === 'confirmed' && b.checkIn === today; }).length;
      var departures = list.filter(function (b) { return statusOf(b) === 'confirmed' && b.checkOut === today; }).length;
      var perType = {};
      current.forEach(function (b) { var q = (b.stayType === 'hall' || b.stayType === 'eightBed') ? (Number(b.quantity) || 1) : 1; perType[b.stayType] = (perType[b.stayType] || 0) + q; });
      document.querySelectorAll('.dashboard-card, .stat-card, .card').forEach(function (card) {
        var label = (card.textContent || '').toLowerCase();
        var strong = card.querySelector('strong'); if (!strong) return;
        if (label.indexOf('in-house') !== -1 || label.indexOf('in house') !== -1) strong.textContent = inHouse;
        else if (label.indexOf('arrival') !== -1) strong.textContent = arrivals;
        else if (label.indexOf('departure') !== -1) strong.textContent = departures;
      });
      document.querySelectorAll('.occupancy-row, .occ-row, li, tr').forEach(function (row) {
        var label = (row.textContent || '').toLowerCase();
        var target = row.querySelector('strong, .occ-value, td:last-child');
        if (!target || row.closest('#booking-rows')) return;
        if (/hall/.test(label) && /occupied|occupancy/.test(label)) target.textContent = perType.hall || 0;
        else if (/8-bed|eight/.test(label) && /occupied|occupancy/.test(label)) target.textContent = perType.eightBed || 0;
        else if (/family/.test(label) && /occupied|occupancy/.test(label)) target.textContent = (perType.family || 0) + (perType.fourBed || 0) + (perType.familyDormitory || 0);
        else if (/1bhk|1 bhk/.test(label) && /occupied|occupancy/.test(label)) target.textContent = (perType.cooler || 0) + (perType.ac || 0) + (perType.oneBhkCooler || 0) + (perType.oneBhkAc || 0);
        else if (/2bhk|2 bhk/.test(label) && /occupied|occupancy/.test(label)) target.textContent = perType.twoBhk || 0;
      });
      /* Housekeeping grid */
      var grid = $('hkGrid'); if (!grid) return;
      var cards = Array.prototype.slice.call(grid.querySelectorAll('[data-unit]'));
      if (!cards.length) return;
      var assigned = {};
      current.forEach(function (b) {
        var qty = (b.stayType === 'hall' || b.stayType === 'eightBed') ? (Number(b.quantity) || 1) : 1;
        var free = cards.filter(function (c) { return typeMatches(b.stayType, UNIT_TYPE[c.getAttribute('data-unit').charAt(0)]) && !assigned[c.getAttribute('data-unit')]; });
        free.slice(0, qty).forEach(function (c) { assigned[c.getAttribute('data-unit')] = b; });
      });
      var counts = { clean: 0, occupied: 0, dirty: 0, notMarked: 0 };
      cards.forEach(function (card) {
        var unit = card.getAttribute('data-unit');
        var b = assigned[unit];
        var badge = card.querySelector('.fixes-occ');
        if (b) {
          counts.occupied++;
          var label = 'Occupied · ' + (b.guestName || '') + ' (' + (b.reference || '') + ', out ' + (b.checkOut || '') + ')';
          if (!badge) { badge = document.createElement('div'); badge.className = 'fixes-occ'; badge.style.cssText = 'font-weight:700;color:#b45309;margin:4px 0'; card.appendChild(badge); }
          if (badge.textContent !== label) badge.textContent = label;
          card.querySelectorAll('*').forEach(function (el) { if (el.children.length === 0 && /^not marked$/i.test(el.textContent.trim())) el.textContent = 'Occupied'; });
        } else {
          if (badge) badge.remove();
          var txt = card.textContent || '';
          if (/\bdirty\b/i.test(txt) && !/mark dirty/i.test(txt.replace(/dirty/gi, ''))) counts.dirty++;
          else if (/not marked/i.test(txt)) counts.notMarked++;
          else if (/\bclean\b/i.test(txt)) counts.clean++;
          else counts.notMarked++;
        }
      });
      var countsEl = $('hkCounts');
      if (countsEl) {
        var countsText = 'Clean ' + counts.clean + ' · Occupied ' + counts.occupied + ' · Dirty ' + counts.dirty + ' · Not marked ' + counts.notMarked;
        /* counts written by housekeeping patch below */
      }
      var occList = $('fixes-hk-occupied');
      if (!occList) { occList = document.createElement('div'); occList.id = 'fixes-hk-occupied'; grid.parentNode.insertBefore(occList, grid); }
      var occHtml = '<h3>Occupied today</h3>' + (current.length ? '<ul>' + current.map(function (b) { return '<li>' + esc(b.stayType) + ' — ' + esc(b.guestName) + ' (' + esc(b.reference) + ', ' + esc(b.checkIn) + ' → ' + esc(b.checkOut) + ', ' + esc(b.guestCount || 1) + ' guest(s))</li>'; }).join('') + '</ul>' : '<p>No occupied beds/rooms today.</p>');
      if (occList.innerHTML !== occHtml) occList.innerHTML = occHtml;
    }).catch(function () {});
  }
  setInterval(applyOccupancy, 3000);
  applyOccupancy();
})();

/* Housekeeping cards have no data-unit; map by heading and recount. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  function todayIST() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
  function addDays(iso, d) { var t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); }
  function cardType(card) {
    var h = ((card.querySelector('h3') || {}).textContent || '').toLowerCase();
    if (h.indexOf('hall') === 0) return 'hall';
    if (h.indexOf('family') === 0) return 'family';
    if (h.indexOf('8-bed') === 0) return 'eightBed';
    if (h.indexOf('1bhk cooler') === 0) return 'cooler';
    if (h.indexOf('1bhk ac') === 0) return 'ac';
    if (h.indexOf('2bhk') === 0) return 'twoBhk';
    return '';
  }
  function matches(bt, ct) { return bt === ct || (ct === 'family' && (bt === 'fourBed' || bt === 'familyDormitory')) || (ct === 'cooler' && bt === 'oneBhkCooler') || (ct === 'ac' && bt === 'oneBhkAc'); }
  function run() {
    var grid = $('hkGrid'); if (!grid) return;
    var key = sessionStorage.getItem('awara_staff_key') || localStorage.getItem('awara_staff_key');
    if (!key) return;
    var today = todayIST();
    fetch('/api/admin-bookings?action=list&from=' + addDays(today, -30) + '&to=' + addDays(today, 30), { headers: { Authorization: 'Bearer ' + key } })
      .then(function (r) { return r.json(); }).then(function (d) {
        var current = (d.bookings || []).filter(function (b) { return String(b.status).toLowerCase() === 'confirmed' && b.checkIn <= today && b.checkOut > today; });
        var cards = Array.prototype.slice.call(grid.querySelectorAll('article'));
        if (!cards.length) return;
        var assigned = new Map();
        current.forEach(function (b) {
          var qty = (b.stayType === 'hall' || b.stayType === 'eightBed') ? (Number(b.quantity) || 1) : 1;
          var free = cards.filter(function (c) { return matches(b.stayType, cardType(c)) && !assigned.has(c); });
          free.sort(function (a, c) { return (/not marked yet/i.test(a.textContent) ? 0 : 1) - (/not marked yet/i.test(c.textContent) ? 0 : 1); });
          free.slice(0, qty).forEach(function (c) { assigned.set(c, b); });
        });
        var counts = { clean: 0, occupied: 0, dirty: 0, notMarked: 0 };
        cards.forEach(function (card) {
          var b = assigned.get(card);
          var badge = card.querySelector('.fixes-occ2');
          if (b) {
            counts.occupied++;
            var label = 'Occupied · ' + (b.guestName || '') + ' (' + (b.reference || '') + ', out ' + (b.checkOut || '') + ')';
            if (!badge) { badge = document.createElement('div'); badge.className = 'fixes-occ2'; badge.style.cssText = 'font-weight:700;color:#b45309;margin:4px 0'; card.appendChild(badge); }
            if (badge.textContent !== label) badge.textContent = label;
          } else {
            if (badge) badge.remove();
            if (/not marked yet/i.test(card.textContent)) counts.notMarked++;
            else {
              var sel = card.querySelector('select');
              var v = sel ? sel.value.toLowerCase() : '';
              if (v === 'clean') counts.clean++; else if (v === 'dirty') counts.dirty++; else if (v === 'occupied') counts.occupied++; else counts.notMarked++;
            }
          }
        });
        var countsEl = $('hkCounts');
        if (countsEl) countsEl.textContent = 'Clean ' + counts.clean + ' · Occupied ' + counts.occupied + ' · Dirty ' + counts.dirty + ' · Not marked ' + counts.notMarked;
        var occ = $('fixes-hk-occupied');
        if (occ) { var h = occ.querySelector('h3'); if (h) h.textContent = 'Occupied today'; }
      }).catch(function () {});
  }
  setInterval(run, 3000); run();
})();

/* Reports: intercept Show click (original handler hangs); recipients count. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var money = function (n) { return '₹' + Number(n || 0).toLocaleString('en-IN'); };
  function todayIST() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
  function addDays(iso, d) { var t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); }
  function key() { return sessionStorage.getItem('awara_staff_key') || localStorage.getItem('awara_staff_key'); }
  function showReport() {
    var period = ($('report-period') || {}).value || 'daily';
    var date = ($('report-date') || {}).value || todayIST();
    var y = date.slice(0, 4), m = Number(date.slice(5, 7));
    var start = date, end = date;
    if (period === 'weekly') { start = addDays(date, -6); end = date; } if (period === 'monthly') { start = date.slice(0, 8) + '01'; end = addDays(addDays(start, 32).slice(0, 8) + '01', -1); }
    if (period === 'quarterly') { var qm = Math.floor((m - 1) / 3) * 3 + 1; start = y + '-' + String(qm).padStart(2, '0') + '-01'; end = addDays(addDays(start, 95).slice(0, 8) + '01', -1); }
    if (period === 'yearly') { start = y + '-01-01'; end = y + '-12-31'; }
    var form = $('report-form');
    var out = $('report-output');
    if (!out) { out = document.createElement('div'); out.id = 'report-output'; (form ? form.parentNode : document.body).appendChild(out); }
    out.innerHTML = '<p>Loading report…</p>';
    fetch('/api/admin-bookings?action=list&from=' + addDays(start, -14) + '&to=' + end, { headers: { Authorization: 'Bearer ' + key() } })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || r.status); return d; }); })
      .then(function (d) {
        var rows = (d.bookings || []).filter(function (b) { return b.checkIn <= end && b.checkOut > start; });
        var confirmed = rows.filter(function (b) { return String(b.status).toLowerCase() === 'confirmed'; });
        var cancelled = rows.filter(function (b) { return String(b.status).toLowerCase() === 'cancelled'; });
        var amt = function (b) { return Number(b.amountInr != null ? b.amountInr : (b.totalAmount || b.total || 0)) || 0; };
        var paid = function (b) { return Number(b.paidTotal != null ? b.paidTotal : (b.amountPaid || b.paid || 0)) || 0; };
        var revenue = confirmed.reduce(function (s, b) { return s + amt(b); }, 0);
        var collected = confirmed.reduce(function (s, b) { return s + paid(b); }, 0);
        out.innerHTML = '<h3>' + esc(period) + ' report: ' + esc(start) + (start !== end ? ' to ' + esc(end) : '') + '</h3>'
          + '<p><strong>' + rows.length + '</strong> bookings · <strong>' + confirmed.length + '</strong> confirmed · <strong>' + cancelled.length + '</strong> cancelled · Revenue <strong>' + money(revenue) + '</strong> · Collected <strong>' + money(collected) + '</strong> · Balance <strong>' + money(revenue - collected) + '</strong></p>'
          + (rows.length ? '<table><thead><tr><th>Reference</th><th>Guest</th><th>Stay</th><th>Check-in</th><th>Check-out</th><th>Status</th><th>Total</th><th>Paid</th><th>Balance</th></tr></thead><tbody>' + rows.map(function (b) { return '<tr><td>' + esc(b.reference) + '</td><td>' + esc(b.guestName) + '</td><td>' + esc(b.stayType) + '</td><td>' + esc(b.checkIn) + '</td><td>' + esc(b.checkOut) + '</td><td>' + esc(b.status) + '</td><td>' + money(amt(b)) + '</td><td>' + money(paid(b)) + '</td><td>' + money(amt(b) - paid(b)) + '</td></tr>'; }).join('') + '</tbody></table>' : '<p>No bookings in this period.</p>');
      }).catch(function (err) { out.innerHTML = '<p>Could not load report: ' + esc(err.message) + '</p>'; });
  }
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('button');
    if (btn && /^show report$/i.test(btn.textContent.trim())) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); showReport(); }
  }, true);
  var form = $('report-form');
  if (form) form.addEventListener('submit', function (e) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); showReport(); }, true);
  function recipients() {
    if (!key()) return;
    fetch('/api/admin-bookings?action=guests&q=', { headers: { Authorization: 'Bearer ' + key() } }).then(function (r) { return r.json(); }).then(function (d) {
      var guests = d.guests || [];
      var count = (d.recipients && d.recipients.length != null) ? d.recipients.length : guests.filter(function (g) { return g.email && g.promoOptIn !== false && g.optIn !== false; }).length;
      document.querySelectorAll('strong, span').forEach(function (el) {
        var p = el.parentElement;
        if (p && /recipients:/i.test(p.textContent) && p.textContent.length < 80) el.textContent = count;
      });
    }).catch(function () {});
  }
  setInterval(recipients, 8000); recipients();
})();
