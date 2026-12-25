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
