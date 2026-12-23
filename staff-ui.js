/* Awara Hostels staff page: module navigation + housekeeping board.
   Presentation layer only — booking, rates and payment logic stay in staff.js. */
(function () {
  'use strict';
  var MODULES = [
    ['dashboard', '▦', 'Dashboard'],
    ['bookings', '▤', 'Bookings'],
    ['guests', '☺', 'Guests'],
    ['rooms', '⌂', 'Rooms / Housekeeping'],
    ['reports', '▥', 'Reports']
  ];
  var UNITS = [];
  function addUnits(prefix, label, type, count) {
    for (var i = 1; i <= count; i++) UNITS.push({ key: prefix + '-' + i, label: count > 1 ? label + ' ' + i : label, type: type });
  }
  addUnits('hall', 'Hall Bed', 'Hall Dormitory', 4);
  addUnits('fourBed', 'Family Dormitory (Full)', 'Family dormitory', 1);
  addUnits('eightBed', '8-Bed Dorm Bed', '8-Bed Mixed Dormitory', 8);
  addUnits('cooler', '1BHK Cooler Room', 'Private room', 1);
  addUnits('ac', '1BHK AC Room', 'Private room', 1);
  addUnits('twoBhk', '2BHK Entire Room', 'Private flat', 1);
  var STATUSES = ['clean', 'dirty', 'occupied', 'maintenance'];
  var LABELS = { clean: 'Clean', dirty: 'Dirty', occupied: 'Occupied', maintenance: 'Maintenance' };
  var state = {};
  var filter = 'all';
  function $(id) { return document.getElementById(id); }
  function staffKey() {
    var el = $('staff-key');
    return sessionStorage.getItem('awara_staff_key') || (el && el.value.trim()) || '';
  }
  function closestCard(el) { return el ? el.closest('section,details,.card') : null; }
  function tag(el, moduleName) { if (el) el.setAttribute('data-module', moduleName); }
  function buildChrome() {
    var side = document.createElement('aside');
    side.className = 'aw-sidebar';
    var nav = MODULES.map(function (m) {
      return '<button type="button" data-nav="' + m[0] + '"><span>' + m[1] + '</span>' + m[2] + '</button>';
    }).join('');
    side.innerHTML = '<div class="aw-brand"><img src="awara-logo.jpg" alt="Awara Hostels logo"><div><b>Awara Hostels</b><span>Hotel Management</span></div></div>' +
      '<nav class="aw-nav">' + nav + '</nav>' +
      '<div class="aw-side-foot">Staff console<br>Bookings · Guests · Housekeeping</div>';
    document.body.appendChild(side);
    var top = document.createElement('header');
    top.className = 'aw-topbar';
    var today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    top.innerHTML = '<span class="aw-title" id="awModuleTitle">Dashboard</span><span class="aw-sub">Awara Hostels, Lucknow</span><span class="aw-date">' + today + '</span>';
    document.body.appendChild(top);
    side.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-nav]');
      if (btn) showModule(btn.getAttribute('data-nav'));
    });
  }
  function assignModules() {
    tag(document.querySelector('section[aria-label="Today at Awara"]'), 'dashboard');
    tag(closestCard($('range-form')), 'bookings');
    tag($('guests-section'), 'guests');
    tag($('reports-section'), 'reports');
    tag(document.querySelector('details.inventory-settings'), 'rooms');
    tag(closestCard($('manual-form')), 'bookings');
    tag(closestCard($('booking-rows')), 'bookings');
    [$('guests-section'), $('reports-section'), document.querySelector('details.inventory-settings')].forEach(function (d) {
      if (d) d.open = true;
    });
  }
  function showModule(name) {
    document.querySelectorAll('[data-module]').forEach(function (el) {
      el.hidden = el.getAttribute('data-module') !== name;
    });
    document.querySelectorAll('[data-nav]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-nav') === name);
    });
    var found = MODULES.filter(function (m) { return m[0] === name; })[0];
    if (found && $('awModuleTitle')) $('awModuleTitle').textContent = found[2];
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    window.scrollTo(0, 0);
  }
  function buildHousekeeping() {
    var section = document.createElement('section');
    section.className = 'card';
    section.setAttribute('data-module', 'rooms');
    section.innerHTML = '<div class="hk-head"><h2>Housekeeping — Room &amp; Bed Status</h2>' +
      '<button type="button" class="secondary" id="hkRefresh">Refresh status</button></div>' +
      '<p class="muted">Mark every bed and room Clean, Dirty, Occupied or Maintenance. Status saves for all staff as soon as you change it; add a note for repairs or cleaning tasks.</p>' +
      '<div class="hk-counts" id="hkCounts"></div><div class="hk-grid" id="hkGrid"></div>' +
      '<p id="hkMessage" role="status"></p>';
    var inventory = document.querySelector('details.inventory-settings');
    var desk = $('desk');
    if (inventory && inventory.parentNode) inventory.parentNode.insertBefore(section, inventory);
    else if (desk) desk.appendChild(section);
    $('hkRefresh').addEventListener('click', loadHousekeeping);
    $('hkCounts').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-filter]');
      if (chip) { filter = chip.getAttribute('data-filter'); renderHousekeeping(); }
    });
    $('hkGrid').addEventListener('change', function (e) {
      var card = e.target.closest('[data-unit]');
      if (card) saveUnit(card.getAttribute('data-unit'), card);
    });
  }
  function counts() {
    var c = { clean: 0, dirty: 0, occupied: 0, maintenance: 0 };
    UNITS.forEach(function (u) { c[(state[u.key] || {}).status || 'clean']++; });
    return c;
  }
  function renderHousekeeping() {
    var c = counts();
    $('hkCounts').innerHTML = '<button type="button" class="hk-chip" data-filter="all">All ' + UNITS.length + '</button>' +
      STATUSES.map(function (s) {
        return '<button type="button" class="hk-chip" data-filter="' + s + '">' + LABELS[s] + ' ' + c[s] + '</button>';
      }).join('');
    $('hkGrid').innerHTML = UNITS.filter(function (u) {
      return filter === 'all' || ((state[u.key] || {}).status || 'clean') === filter;
    }).map(function (u) {
      var s = state[u.key] || { status: 'clean', note: '' };
      var options = STATUSES.map(function (st) {
        return '<option value="' + st + '"' + (st === s.status ? ' selected' : '') + '>' + LABELS[st] + '</option>';
      }).join('');
      var when = s.updated_at ? 'Updated ' + new Date(s.updated_at).toLocaleString('en-IN') : 'Not marked yet';
      return '<article class="hk-card hk-' + s.status + '" data-unit="' + u.key + '"><h3>' + u.label + '</h3>' +
        '<div class="hk-type">' + u.type + '</div>' +
        '<select aria-label="Housekeeping status for ' + u.label + '">' + options + '</select>' +
        '<input aria-label="Housekeeping note for ' + u.label + '" placeholder="Note (e.g. tap leaking)" maxlength="200" value="' + String(s.note || '').replace(/"/g, '&quot;') + '">' +
        '<div class="hk-when">' + when + '</div></article>';
    }).join('') || '<p class="muted">No beds or rooms with this status.</p>';
  }
  function localLoad() {
    try { state = JSON.parse(localStorage.getItem('awaraHousekeeping') || '{}'); } catch (e) { state = {}; }
  }
  function localSave() { localStorage.setItem('awaraHousekeeping', JSON.stringify(state)); }
  function loadHousekeeping() {
    var key = staffKey();
    if (!key) { localLoad(); renderHousekeeping(); $('hkMessage').textContent = 'Sign in with the staff key to load and save housekeeping status for all staff.'; return; }
    fetch('/api/admin-bookings?action=housekeeping', { headers: { Authorization: 'Bearer ' + key }, cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('load'); return r.json(); })
      .then(function (data) {
        state = {};
        (data.units || []).forEach(function (u) { state[u.unit_key] = u; });
        localSave(); renderHousekeeping();
        $('hkMessage').textContent = 'Housekeeping status loaded.';
      })
      .catch(function () { localLoad(); renderHousekeeping(); $('hkMessage').textContent = 'Could not reach the server — showing status saved on this device.'; });
  }
  function saveUnit(key, card) {
    var status = card.querySelector('select').value;
    var note = card.querySelector('input').value.trim();
    state[key] = { status: status, note: note, updated_at: new Date().toISOString() };
    localSave(); renderHousekeeping();
    var auth = staffKey();
    if (!auth) { $('hkMessage').textContent = 'Saved on this device. Sign in with the staff key to share it with all staff.'; return; }
    fetch('/api/admin-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
      body: JSON.stringify({ action: 'set-housekeeping', unit_key: key, status: status, note: note })
    }).then(function (r) { if (!r.ok) throw new Error('save'); return r.json(); })
      .then(function () { $('hkMessage').textContent = 'Saved — visible to all staff.'; })
      .catch(function () { $('hkMessage').textContent = 'Saved on this device; server save failed, please retry.'; });
  }
  function init() {
    buildChrome();
    assignModules();
    buildHousekeeping();
    localLoad();
    renderHousekeeping();
    var start = (location.hash || '').replace('#', '');
    showModule(MODULES.some(function (m) { return m[0] === start; }) ? start : 'dashboard');
    loadHousekeeping();
    var form = $('login-form');
    if (form) form.addEventListener('submit', function () { setTimeout(loadHousekeeping, 800); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
