
const { Bachs } = require("@bachs/sdk");

const bachs = new Bachs({
  apiKey: process.env.BACHS_API_KEY
});

const ALLOWED_ORIGIN = "*";

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");
}

module.exports = async (req, res) => {
  setCors(res);

  // Handle browser preflight requests
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const {
      amount,
      email,
      name,
      reference
    } = req.body || {};

    const numericAmount = Number(amount);

    if (
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0 ||
      numericAmount > 1000000
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment amount"
      });
    }

    if (
      !name ||
      typeof name !== "string" ||
      name.trim().split(/\s+/).length < 2
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid full name is required"
      });
    }

    if (
      !email ||
      typeof email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid email address is required"
      });
    }

    if (
      !reference ||
      typeof reference !== "string" ||
      reference.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(reference)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid unique payment reference is required"
      });
    }

    const amountString = numericAmount.toFixed(2);

    const checkout = await bachs.checkoutSessions.create(
      {
        pricing: {
          currency: "NGN",
          amount: amountString
        },

        customer: {
          email: email.trim(),
          name: name.trim()
        },

        reference,

        success_url:
          "https://bachsfor-first.vercel.app/"
      },
      {
        idempotencyKey: `checkout-${reference}`
      }
    );

    return res.status(200).json({
      success: true,
      gateway: "Bachs",
      reference,
      checkout_id: checkout.checkout_id,
      checkout_url: checkout.checkout_url,
      amount: amountString,
      currency: "NGN"
    });

  } catch (error) {
    console.error("Bachs checkout error:", {
      message: error.message,
      statusCode: error.statusCode,
      errorCode: error.errorCode
    });

    return res.status(error.statusCode || 500).json({
      success: false,
      message: "Payment initialization failed",
      error: error.errorCode || "INTERNAL_ERROR"
    });
  }
};
