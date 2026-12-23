// Awara Register app (PWA): service worker + "App install karo" button.
(() => {
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !reloaded) { reloaded = true; window.location.reload(); }
    });
  }
  const banner = document.getElementById("pwa-install");
  const button = document.getElementById("pwa-install-btn");
  const iosHelp = document.getElementById("pwa-ios-help");
  if (!banner || !button || isStandalone) return;
  const ua = window.navigator.userAgent || "";
  const isIos = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let deferredPrompt = null;
  const show = () => banner.classList.remove("hidden");
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    show();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    banner.classList.add("hidden");
  });
  if (isIos) show();
  button.addEventListener("click", async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (e) { /* user ne band kar diya */ }
      deferredPrompt = null;
      return;
    }
    if (iosHelp) iosHelp.classList.toggle("hidden");
  });
})();
