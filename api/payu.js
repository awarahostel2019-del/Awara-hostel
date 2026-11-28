const { isConfigured } = require("../lib/payu");
const handlePayUReturn = require("../lib/payu-return");

module.exports = function handler(req, res) {
  const action = String(req.query && req.query.action || "");
  if (action === "config") {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed." });
    }
    return res.status(200).json({ domesticCheckoutConfigured: isConfigured({ liveOnly: true }) });
  }
  if (action === "return") return handlePayUReturn(req, res);
  res.setHeader("Cache-Control", "no-store");
  return res.status(404).json({ error: "PayU route not found." });
};
