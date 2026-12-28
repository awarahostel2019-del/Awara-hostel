/* Staff login: independent of staff.js so a failure there can never leave the form dead. */
(function () {
  var busy = false;
  function show(message, isError) {
    var el = document.getElementById("login-status");
    if (!el) return;
    el.textContent = message || "";
    el.classList.toggle("error", !!isError);
    el.hidden = !message;
  }
  function openDesk(){var s=document.getElementById("signin"),d=document.getElementById("desk"),l=document.getElementById("signed-label");if(s)s.classList.add("hidden");if(d)d.classList.remove("hidden");if(l)l.classList.remove("hidden");window.dispatchEvent(new Event("awara-staff-login"));} function autoOpen(){var k="";try{k=sessionStorage.getItem("awara_staff_key")||"";}catch(e){} if(!k||new URLSearchParams(window.location.search).get("reset"))return; fetch("/api/admin-bookings?action=whoami",{headers:{Authorization:"Bearer "+k}}).then(function(r){if(r.ok)openDesk();else{try{sessionStorage.removeItem("awara_staff_key");}catch(e){}}}).catch(function(){});} if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",autoOpen);else autoOpen(); document.addEventListener("submit", function (event) {
    if (!event.target || event.target.id !== "login-form") return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    var input = document.getElementById("staff-key");
    var key = input ? input.value.trim() : "";
    if (!key) { show("Pehle staff key dalo.", true); return; }
    var button = event.target.querySelector("button[type=submit], button");
    busy = true;
    if (button) button.disabled = true;
    show("Key check ho rahi hai...", false);
    fetch("/api/admin-bookings?action=whoami", { headers: { Authorization: "Bearer " + key } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
          return data;
        });
      })
      .then(function () {
        try { sessionStorage.setItem("awara_staff_key", key); } catch (e) {}
        show("", false);
        var signin = document.getElementById("signin");
        var desk = document.getElementById("desk");
        var label = document.getElementById("signed-label");
        if (signin) signin.classList.add("hidden");
        if (desk) desk.classList.remove("hidden");
        if (label) label.classList.remove("hidden");
        /* Reload so staff.js auto-opens the desk with the saved key and loads data. */
        openDesk();
      })
      .catch(function (error) {
        try { sessionStorage.removeItem("awara_staff_key"); } catch (e) {}
        var message = (error && error.message) || "Login nahi hua.";
        if (/unauthor|invalid|galat|401|403/i.test(message)) message = "Staff key galat hai. Sahi key dalo.";
        show(message, true);
      })
      .finally(function () { busy = false; if (button) button.disabled = false; });
  }, true);
})();


/* Password reset: "Password bhool gaye?" on the login card emails a
   one-time reset link to the owner address; opening staff.html?reset=TOKEN
   shows the set-new-key form below. The key itself is never emailed. */
(function () {
  function statusEl() { return document.getElementById("login-status"); }
  function show(message, isError) {
    var el = statusEl();
    if (!el) return;
    el.textContent = message || "";
    el.classList.toggle("error", !!isError);
    el.hidden = !message;
  }
  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
        return data;
      });
    });
  }
  function init() {
    var form = document.getElementById("login-form");
    if (!form || document.getElementById("forgot-key")) return;
    var token = new URLSearchParams(window.location.search).get("reset");
    if (token) {
      var wrap = document.createElement("div");
      wrap.id = "reset-key-box";
      wrap.style.marginTop = "14px";
      wrap.innerHTML =
        '<p style="margin:0 0 8px;font-weight:600">Nayi staff key set karo</p>' +
        '<input id="reset-new-key" type="password" autocomplete="new-password" placeholder="Nayi key (kam se kam 8 characters)" style="width:100%;box-sizing:border-box;margin-bottom:8px">' +
        '<input id="reset-confirm-key" type="password" autocomplete="new-password" placeholder="Nayi key dobara likho" style="width:100%;box-sizing:border-box;margin-bottom:8px">' +
        '<button id="reset-submit" type="button" style="width:100%">Nayi key save karo</button>';
      form.appendChild(wrap);
      show("Reset link khul gaya hai. Nayi key set karo; ye link ek hi baar chalega.", false);
      document.getElementById("reset-submit").addEventListener("click", function () {
        var next = document.getElementById("reset-new-key").value.trim();
        var confirm = document.getElementById("reset-confirm-key").value.trim();
        if (next.length < 8) { show("Nayi key kam se kam 8 characters ki honi chahiye.", true); return; }
        if (next !== confirm) { show("Dono jagah ek hi nayi key likho.", true); return; }
        var btn = this;
        btn.disabled = true;
        show("Nayi key save ho rahi hai...", false);
        postJson("/api/admin-bookings?action=reset-key", { token: token, newKey: next })
          .then(function () {
            try { sessionStorage.removeItem("awara_staff_key"); } catch (e) {}
            history.replaceState(null, "", window.location.pathname);
            wrap.remove();
            show("Nayi key save ho gayi. Ab nayi key se login karo.", false);
          })
          .catch(function (error) {
            btn.disabled = false;
            show(error.message || "Reset link kaam nahi kiya. Naya link maango.", true);
          });
      });
    }
    var forgot = document.createElement("button");
    forgot.id = "forgot-key";
    forgot.type = "button";
    forgot.textContent = "Password bhool gaye? Reset link email karo";
    forgot.style.cssText = "display:block;margin:12px auto 0;background:none;border:none;color:inherit;text-decoration:underline;cursor:pointer;font:inherit";
    forgot.addEventListener("click", function () {
      forgot.disabled = true;
      show("Reset link email ho raha hai...", false);
      postJson("/api/admin-bookings?action=request-reset", {})
        .then(function (data) {
          show(data.message || "Agar reset mumkin hai to link owner ke email par bhej diya gaya hai. Link 30 minute mein expire ho jayega.", false);
        })
        .catch(function (error) {
          show(error.message || "Reset link nahi bheja ja saka. Thodi der baad phir try karo.", true);
        })
        .then(function () { forgot.disabled = false; });
    });
    form.appendChild(forgot);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
(() => { const $ = (id) => document.getElementById(id); const money = (v) => "₹" + Number(v || 0).toLocaleString("en-IN"); const iso = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; function defaults(){ const t = iso(new Date()); const plus = (n) => { const d = new Date(); d.setDate(d.getDate()+n); return iso(d); }; const set = (id,v) => { const el = $(id); if (el && !el.value) el.value = v; }; set("from-date",plus(-60)); set("to-date",plus(30)); set("inventory-from",t); set("inventory-to",plus(1)); set("manual-in",t); set("manual-out",plus(1)); set("report-date",t); } async function loadDash(){ const key = sessionStorage.getItem("awara_staff_key") || ""; if (!key) return; defaults(); const st = $("dashboard-status"); if (st) st.textContent = "Dashboard load ho raha hai…"; try { const r = await fetch("/api/admin-bookings?action=dashboard", { cache: "no-store", headers: { Authorization: `Bearer ${key}` } }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "Dashboard load nahi hua."); const show = (id,v) => { const el = $(id); if (el) el.textContent = v; }; show("dash-checkins", d.checkInsToday); show("dash-checkouts", d.checkOutsToday); show("dash-inhouse", d.guestsInHouse); if (d.availability) show("dash-availability", "Hall " + d.availability.hall + " · 8-Bed " + d.availability.eightBed + " · Family " + d.availability.familyDormitory + " · 1BHK " + d.availability.oneBhk); show("dash-revenue-today", money(d.revenueToday)); show("dash-revenue-month", money(d.revenueThisMonth)); show("dash-total-bookings", d.totalBookings); show("dash-balance", money(d.balanceDue)); const list = (id, rows, empty) => { const box = $(id); if (!box) return; box.replaceChildren(); if (!rows || !rows.length) { const p = document.createElement("p"); p.className = "help"; p.textContent = empty; box.appendChild(p); return; } for (const row of rows) { const p = document.createElement("p"); p.textContent = (row.guest_name || "Guest") + " · " + (row.stay_type || "") + " · " + (row.guest_count || 1) + " guest" + (row.phone ? " · " + row.phone : ""); box.appendChild(p); } }; list("arrivals-list", d.arrivals, "Aaj koi check-in nahi hai."); list("departures-list", d.departures, "Aaj koi check-out nahi hai."); if (st) st.textContent = ""; } catch (e) { if (st) st.textContent = e.message; } } window.addEventListener("awara-staff-login", loadDash); defaults(); if (sessionStorage.getItem("awara_staff_key")) loadDash(); })();

(() => { let seen = ""; setInterval(() => { const k = sessionStorage.getItem("awara_staff_key") || ""; const desk = document.getElementById("desk"); const open = desk && !desk.hidden && desk.offsetParent !== null; if (k && open && k !== seen) { seen = k; window.dispatchEvent(new Event("awara-staff-login")); } if (!k) seen = ""; }, 1000); })();

(()=>{const $=(id)=>document.getElementById(id);const esc=(v)=>String(v??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));const plus=(days)=>{const d=new Date();d.setDate(d.getDate()+days);return d.toISOString().slice(0,10);};async function loadList(){if(window.__awaraStaffReady)return;const key=sessionStorage.getItem("awara_staff_key");if(!key)return;const fromEl=$("from-date"),toEl=$("to-date");if(fromEl&&!fromEl.value)fromEl.value=plus(-60);if(toEl&&!toEl.value)toEl.value=plus(30);const from=fromEl?fromEl.value:plus(-60),to=toEl?toEl.value:plus(30);try{const r=await fetch("/api/admin-bookings?from="+encodeURIComponent(from)+"&to="+encodeURIComponent(to),{headers:{Authorization:"Bearer "+key}});const data=await r.json();if(!r.ok||!Array.isArray(data.bookings))return;const rows=$("booking-rows");if(!rows)return;const list=data.bookings;if($("booking-count"))$("booking-count").textContent=String(list.length);if($("confirmed-count"))$("confirmed-count").textContent=String(list.filter((b)=>b.status==="confirmed").length);if($("pending-count"))$("pending-count").textContent=String(list.filter((b)=>b.status!=="confirmed"&&b.status!=="cancelled").length);rows.innerHTML=list.length?list.map((b)=>"<tr><td><strong>"+esc(b.reference)+"</strong><br>"+esc(String(b.checkIn).slice(0,10))+" to "+esc(String(b.checkOut).slice(0,10))+"</td><td>"+esc(b.stayType||"")+"</td><td>"+esc(b.guestName||"")+"<br>"+esc(b.phone||"")+"</td><td>"+esc(b.source||"")+"</td><td>"+esc(b.paymentMethod||"")+"</td><td>"+esc(b.amountInr??"")+"</td><td>"+esc(b.status||"")+"</td><td>"+(b.status==="cancelled"?"Cancelled":'<button type="button" class="button secondary" data-cancel-booking="'+esc(b.reference)+'">Cancel</button>')+"</td></tr>").join(""):"<tr><td colspan=\"8\">No bookings in this date range.</td></tr>";}catch(e){}}
const form=$("range-form");if(form)form.addEventListener("submit",(e)=>{e.preventDefault();loadList();});
window.addEventListener("awara-staff-login",()=>setTimeout(loadList,800));setTimeout(loadList,1200);})();document.addEventListener('click',function(e){var btn=e.target.closest&&e.target.closest('[data-cancel-booking]');if(!btn||btn.disabled)return;e.stopImmediatePropagation();var reference=btn.getAttribute('data-cancel-booking');var box=document.createElement('div');box.setAttribute('role','dialog');box.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:9999';box.innerHTML='<div style="background:#fff;padding:24px;border-radius:12px;max-width:90vw"><p>Cancel booking '+reference+'?</p><button type="button" data-cancel-yes>Yes, cancel booking</button> <button type="button" data-cancel-no>No</button></div>';document.body.appendChild(box);box.querySelector('[data-cancel-no]').onclick=function(){box.remove()};box.querySelector('[data-cancel-yes]').onclick=function(){box.remove();btn.disabled=true;fetch('/api/admin-bookings',{method:'PATCH',headers:{Authorization:'Bearer '+sessionStorage.getItem('awara_staff_key'),'Content-Type':'application/json'},body:JSON.stringify({action:'cancel',reference:reference})}).then(function(r){return r.json().catch(function(){return{}}).then(function(data){if(!r.ok)throw new Error(data.error||'Booking cancel nahi ho payi.');window.alert('Booking '+reference+' cancelled.');window.location.reload();});}).catch(function(err){var eb=document.createElement('div');eb.setAttribute('role','alertdialog');eb.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:9999';eb.innerHTML='<div style="background:#fff;padding:24px;border-radius:12px;max-width:90vw"><p></p><button type="button">OK</button></div>';eb.querySelector('p').textContent=err.message||'Booking cancel nahi ho payi.';eb.querySelector('button').onclick=function(){eb.remove()};document.body.appendChild(eb);btn.disabled=false;});};});

/* Resilient manual booking submit: OTA phone/ID optional; capture phase so a broken staff.js cannot reload the form. */
document.addEventListener("submit", async function (e) {
  if (!e.target || e.target.id !== "manual-form") return;
  if (window.__awaraStaffReady) return; /* staff.js ka poora handler chalega (edit/receipt/ID resize) */
  e.preventDefault(); e.stopImmediatePropagation();
  var f = e.target; if (f.dataset.saving) return; f.dataset.saving = "1";
  var v = function (id) { var el = document.getElementById(id); return el ? el.value : ""; };
  var st = document.getElementById("manual-status");
  var say = function (m) { if (st) st.textContent = m; };
  if (["booking.com","makemytrip","goibibo","agoda","hostelworld"].indexOf(v("source")) === -1 && !v("manual-phone").trim()) { var phoneError = document.getElementById("manual-phone-error"); if (phoneError) { phoneError.textContent = "Phone number zaroori hai. Guest ka mobile number dalo."; phoneError.classList.remove("hidden"); } say("Phone number zaroori hai. Guest ka mobile number dalo."); var phoneEl = document.getElementById("manual-phone"); if (phoneEl) { phoneEl.scrollIntoView({ behavior: "smooth", block: "center" }); phoneEl.focus(); } delete f.dataset.saving; return; } say("Recording booking...");
  try {
    var body = { action: "manual-booking", guestName: v("manual-name"), phone: v("manual-phone"), guestEmail: v("manual-email"), dateOfBirth: v("manual-dob") || null, guestAddress: v("manual-address"), guestCity: v("manual-city"), guestState: v("manual-state"), guestPin: v("manual-pin"), emergencyName: v("manual-emergency-name"), emergencyPhone: v("manual-emergency-phone"), promoOptIn: !!(document.getElementById("manual-promo-optin") || {}).checked, idType: v("manual-id-type"), idNumberLast4: v("manual-id-last4"), source: v("source"), stayType: v("manual-type"), bedNumber: v("manual-bed"), checkIn: v("manual-in"), checkOut: v("manual-out"), quantity: Number(v("manual-quantity") || 1), guestCount: Number(v("manual-guests") || 1), note: v("manual-note"), discountAmount: Number(v("manual-discount") || 0), totalAmount: Number(v("manual-total") || 0), amountPaid: Number(v("manual-paid") || 0), paymentMethod: v("manual-payment-mode") };
    var fileEl = document.getElementById("manual-id-photo");
    var file = fileEl && fileEl.files && fileEl.files[0];
    if (file) {
      var dataUrl = await new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsDataURL(file); });
      body.idPhoto = { fileName: file.name, mimeType: file.type || "image/jpeg", imageBase64: String(dataUrl).split(",")[1] || "" };
    }
    var key = sessionStorage.getItem("awara_staff_key") || "";
    var r = await fetch("/api/admin-bookings", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body) });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(d.error || "Booking save nahi hua");
    say("Booking recorded " + (d.reference || ""));
    f.reset();
    setTimeout(function () { location.reload(); }, 1200);
  } catch (err) { say(err.message || "Booking save nahi hua"); }
  finally { delete f.dataset.saving; }
}, true);
