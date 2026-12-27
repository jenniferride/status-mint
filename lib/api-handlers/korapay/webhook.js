
const crypto = require("crypto");

const KORAPAY_SECRET_KEY = process.env.KORAPAY_SECRET_KEY;

function safeCompare(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    a.length !== b.length
  ) {
    return false;
  }

  return crypto.timingSafeEqual(
    Buffer.from(a, "utf8"),
    Buffer.from(b, "utf8")
  );
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  if (!KORAPAY_SECRET_KEY) {
    console.error("Korapay webhook: secret key is not configured");

    return res.status(500).json({
      success: false,
      message: "Webhook is not configured"
    });
  }

  try {
    const body = req.body || {};
    const data = body.data;
    const signature = req.headers["x-korapay-signature"];

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return res.status(400).json({
        success: false,
        message: "Invalid webhook payload"
      });
    }

    const expectedSignature = crypto
      .createHmac("sha256", KORAPAY_SECRET_KEY)
      .update(JSON.stringify(data))
      .digest("hex");

    if (!safeCompare(expectedSignature, signature)) {
      console.warn("Korapay webhook: invalid signature");

      return res.status(401).json({
        success: false,
        message: "Invalid webhook signature"
      });
    }

    const event = String(body.event || "").trim();
    const reference = String(data.reference || "").trim();
    const status = String(data.status || "").trim().toLowerCase();
    const currency = String(data.currency || "").trim().toUpperCase();
    const amount = Number(data.amount);

    if (!reference) {
      return res.status(400).json({
        success: false,
        message: "Missing transaction reference"
      });
    }

    if (event === "charge.success") {
      if (
        status !== "success" ||
        currency !== "NGN" ||
        !Number.isFinite(amount) ||
        amount <= 0
      ) {
        console.warn("Korapay webhook: invalid successful charge", {
          reference,
          status,
          currency,
          amount
        });

        return res.status(400).json({
          success: false,
          message: "Invalid charge notification"
        });
      }

      console.log("Korapay successful charge notification:", reference);
    } else if (event === "charge.failed") {
      console.log("Korapay failed charge notification:", reference);
    } else {
      console.log("Korapay event received:", event, reference);
    }

    return res.status(200).json({
      success: true,
      received: true
    });

  } catch (error) {
    console.error("Korapay webhook error:", error);

    return res.status(500).json({
      success: false,
      message: "Webhook processing failed"
    });
  }
};
