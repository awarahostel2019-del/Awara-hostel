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
  document.addEventListener("submit", function (event) {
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
        window.location.reload();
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
