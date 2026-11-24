(() => {
  const status = document.getElementById("status");
  const params = new URLSearchParams(location.search);
  const quoteToken = params.get("q") || "";
  let receiptUrl = "";

  function message(text, isError = false) {
    status.textContent = text;
    status.classList.toggle("error", isError);
  }

  async function post(path, data) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Could not complete the payment.");
    return result;
  }

  function showReceipt(result) {
    if (result.status === "COMPLETED" && result.bookingConfirmed && !window.__awaraPurchaseTracked) {
      window.__awaraPurchaseTracked = true;
      if (typeof window.gtag === "function") window.gtag("event", "purchase");
    }
    const reference = result.reference || "your booking";
    const receiptNumber = result.receiptNumber || "";
    document.getElementById("success").hidden = false;
    document.getElementById("receipt").textContent = "Booking reference " + reference + " · " + result.amount + " " + result.currency + (receiptNumber ? " · Receipt " + receiptNumber : "") + " · PayPal capture " + result.captureId;
    document.getElementById("paypal-buttons").hidden = true;

    const note = document.getElementById("confirmation-note");
    const emailStatus = document.getElementById("email-status");
    if (result.bookingConfirmed) {
      note.textContent = "Your stay is confirmed. Keep booking reference " + reference + " for your records.";
      emailStatus.textContent = result.emailSent
        ? "Your confirmation and PDF receipt have been emailed to the address entered with this booking."
        : "The payment and booking are confirmed. The receipt email could not be sent, so download or print the PDF below. Please do not pay again.";
    } else {
      note.textContent = result.message || "PayPal received the payment, but the booking still needs Awara staff review.";
      emailStatus.textContent = "Please contact Awara with booking reference " + reference + " before travelling. Do not make another payment while this payment is being checked.";
    }

    if (result.receiptPdfBase64) {
      try {
        const binary = atob(result.receiptPdfBase64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        if (receiptUrl) URL.revokeObjectURL(receiptUrl);
        receiptUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        const download = document.getElementById("download-receipt");
        download.href = receiptUrl;
        download.download = "Awara-Receipt-" + (receiptNumber || reference).replace(/[^A-Za-z0-9-]/g, "-") + ".pdf";
        document.getElementById("receipt-actions").hidden = false;
        document.getElementById("print-receipt").onclick = () => {
          const printWindow = window.open(receiptUrl, "_blank");
          if (!printWindow) {
            emailStatus.textContent = "Allow pop-ups to open the PDF for printing, or use Download PDF receipt.";
            return;
          }
          setTimeout(() => { try { printWindow.focus(); printWindow.print(); } catch {} }, 700);
        };
      } catch {
        emailStatus.textContent += " The PDF could not be opened here; contact Awara with your booking reference.";
      }
    } else if (result.bookingConfirmed) {
      emailStatus.textContent += " The PDF could not be prepared on this page; contact Awara with your receipt number.";
    }
    message(result.bookingConfirmed ? "Payment verified and booking confirmed." : "Payment verified; Awara is checking the booking record.");
  }

  async function start() {
    if (!quoteToken || quoteToken.length > 1800) {
      message("This payment link is missing or invalid. Please ask Awara for a fresh link.", true);
      return;
    }
    try {
      const quoteResponse = await fetch("/api/paypal/verify-quote?token=" + encodeURIComponent(quoteToken), { cache: "no-store" });
      const quote = await quoteResponse.json().catch(() => ({}));
      if (!quoteResponse.ok) throw new Error(quote.error || "This payment quote is invalid. Ask Awara for a new link.");
      document.getElementById("reference").textContent = quote.reference;
      document.getElementById("amount").textContent = `${quote.amount} ${quote.currency}`;
      if (quote.amountInr) {
        document.getElementById("amount-inr").textContent = `INR ${Number(quote.amountInr).toLocaleString("en-IN")}`;
        document.getElementById("inr-row").hidden = false;
        document.getElementById("fx-note").hidden = false;
      }
      document.getElementById("expires").textContent = new Date(quote.expiresAt).toLocaleString();
      document.getElementById("quote").hidden = false;
      const response = await fetch("/api/paypal/config", { cache: "no-store" });
      const config = await response.json().catch(() => ({}));
      if (!response.ok || !config.enabled || !config.clientId) throw new Error(config.error || "PayPal checkout is not available yet. Contact Awara.");
      const sdk = document.createElement("script");
      sdk.src = "https://www.paypal.com/sdk/js?" + new URLSearchParams([["client-id", config.clientId], ["currency", "USD"], ["intent", "capture"], ["components", "buttons"]]);
      sdk.onload = () => {
        if (!window.paypal) { message("PayPal checkout could not load. Please contact Awara.", true); return; }
        window.paypal.Buttons({
          style: { layout: "vertical", shape: "rect", color: "gold", label: "paypal" },
          createOrder: () => post("/api/paypal/create-order", { token: quoteToken }).then((result) => result.id),
          onApprove: (data) => {
            message("Verifying payment with PayPal…");
            return post("/api/paypal/capture-order", { token: quoteToken, orderId: data.orderID }).then(showReceipt);
          },
          onCancel: () => message("Payment cancelled. No payment was captured."),
          onError: (error) => { console.error("[paypal-checkout]", error); message("PayPal could not complete this payment. Please contact Awara.", true); },
        }).render("#paypal-buttons").catch((error) => { console.error("[paypal-render]", error); message("PayPal checkout could not load. Please contact Awara.", true); });
      };
      sdk.onerror = () => message("PayPal checkout could not load. Please contact Awara.", true);
      document.head.appendChild(sdk);
      message("PayPal checkout is ready. Confirm the amount above before continuing.");
    } catch (error) {
      message(error.message || "PayPal checkout is unavailable. Please contact Awara.", true);
    }
  }

  window.addEventListener("beforeunload", () => { if (receiptUrl) URL.revokeObjectURL(receiptUrl); });
  start();
})();
