const crypto = require("node:crypto");

function configuration() {
  const clientId = String(process.env.PAYU_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.PAYU_CLIENT_SECRET || "").trim();
  const merchantId = String(process.env.PAYU_MERCHANT_ID || "").trim();
  const env = String(process.env.PAYU_ENV || "").trim().toLowerCase();
  if (!clientId || !clientSecret || !merchantId || !["test", "live"].includes(env)) {
    throw new Error("PayU Payment Links credentials are not configured.");
  }
  return { clientId, clientSecret, merchantId, env };
}

function isConfigured({ liveOnly = false } = {}) {
  const clientId = String(process.env.PAYU_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.PAYU_CLIENT_SECRET || "").trim();
  const merchantId = String(process.env.PAYU_MERCHANT_ID || "").trim();
  const env = String(process.env.PAYU_ENV || "").trim().toLowerCase();
  const accountActive = String(process.env.PAYU_ACCOUNT_ACTIVE || "").trim().toLowerCase() === "true";
  return Boolean(clientId && clientSecret && merchantId && ["test", "live"].includes(env) && (!liveOnly || env === "live") && accountActive);
}

let tokenCache = null;

async function accessToken(config) {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 30000 && tokenCache.env === config.env) return tokenCache.token;
  const authBase = config.env === "live" ? "https://accounts.payu.in" : "https://uat-accounts.payu.in";
  const form = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "client_credentials",
    scope: "create_payment_links read_payment_links",
  });
  const response = await fetch(authBase + "/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    console.error("[payu-token] OAuth request failed", response.status);
    throw new Error("PayU authentication is unavailable.");
  }
  const expiresIn = Number(data.expires_in) || 300;
  tokenCache = { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000, env: config.env };
  return tokenCache.token;
}

async function payuRequest(path, { method = "GET", body, config } = {}) {
  const settings = config || configuration();
  const token = await accessToken(settings);
  const apiBase = settings.env === "live" ? "https://oneapi.payu.in" : "https://uatoneapi.payu.in";
  const headers = {
    authorization: "Bearer " + token,
    merchantId: settings.merchantId,
    accept: "application/json",
  };
  const options = { method, headers, signal: AbortSignal.timeout(15000) };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(apiBase + path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || Number(data.status) === -1) {
    const providerMessage = String(data.message || (data.error && data.error.message) || "")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email redacted]")
      .replace(/\+?\d[\d ()-]{8,}\d/g, "[phone redacted]")
      .slice(0, 200);
    console.error("[payu-api] request failed", response.status, String(data.errorCode || "provider error"), providerMessage, String(data.guid || "").slice(0, 64));
    throw new Error("PayU could not process the payment request.");
  }
  return data;
}

function invoiceNumber() {
  return "AWR" + crypto.randomBytes(11).toString("hex").toUpperCase();
}

function payuDateTime(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type)?.value || "00";
  return part("year") + "-" + part("month") + "-" + part("day") + " " + part("hour") + ":" + part("minute") + ":" + part("second");
}

async function createCheckout({ booking, siteUrl, expiresAt }) {
  const config = configuration();
  const invoice = invoiceNumber();
  const fullAmount = Math.round(Number(booking.amount_inr));
  const minAmount = Math.max(1, Math.ceil(fullAmount * 0.25));
  const phone = String(booking.phone || "").replace(/\D/g, "");
  if (!Number.isSafeInteger(fullAmount) || fullAmount < 1 || phone.length < 10) {
    throw new Error("PayU booking details are incomplete.");
  }
  const returnUrl = new URL("/api/payu", siteUrl || "https://www.awarahostels.com");
  returnUrl.searchParams.set("action", "return");
  returnUrl.searchParams.set("invoiceNumber", invoice);
  const failureUrl = new URL(returnUrl);
  failureUrl.searchParams.set("payment", "not-completed");
  const payload = {
    subAmount: fullAmount,
    description: "Awara Hostels stay " + booking.reference,
    source: "API",
    invoiceNumber: invoice,
    expiryDate: payuDateTime(expiresAt instanceof Date ? expiresAt : new Date(expiresAt)),
    currency: "INR",
    maxPaymentsAllowed: 4,
    isPartialPaymentAllowed: true,
    minAmountForCustomer: minAmount,
    successURL: returnUrl.toString(),
    failureURL: failureUrl.toString(),
    customer: {
      name: String(booking.guest_name || "Guest").slice(0, 100),
      email: String(booking.guest_email || "").slice(0, 254),
      phone,
    },
    udf: { udf1: String(booking.reference || "").slice(0, 50) },
    viaEmail: false,
    viaSms: false,
    viaWhatsapp: false,
  };
  const response = await payuRequest("/payment-links", { method: "POST", body: payload, config });
  const result = response && response.result;
  const returnedInvoice = String(result && result.invoiceNumber || "");
  const paymentUrlRaw = String(result && result.paymentLink || "");
  let parsed;
  try { parsed = new URL(paymentUrlRaw); } catch {}
  const allowedHost = parsed && parsed.protocol === "https:" &&
    (parsed.hostname === "pmny.in" || parsed.hostname.endsWith(".pmny.in") ||
     parsed.hostname === "payu.in" || parsed.hostname.endsWith(".payu.in"));
  if (Number(response.status) !== 0 || returnedInvoice !== invoice || !allowedHost) {
    console.error("[payu-link] provider response was incomplete or unexpected");
    throw new Error("PayU did not return a valid payment link.");
  }
  return { invoiceNumber: invoice, paymentUrl: parsed.toString(), minimumPaymentInr: minAmount };
}

async function fetchPaymentLink(invoice) {
  const config = configuration();
  const safeInvoice = String(invoice || "");
  if (!/^AWR[A-F0-9]{22}$/.test(safeInvoice)) throw new Error("Invalid PayU payment reference.");
  return payuRequest("/payment-links/" + encodeURIComponent(safeInvoice), { config });
}

module.exports = { createCheckout, fetchPaymentLink, isConfigured };
