
const { Bachs } = require("@bachs/sdk");
const crypto = require("crypto");

const bachs = new Bachs({
  apiKey: process.env.BACHS_API_KEY
});

const PLAN_NAMES = {
  lite: "Mint Lite",
  pro: "Mint Pro",
  creator: "Mint Creator"
};

const CALLBACK_URL = process.env.PAYSTACK_CALLBACK_URL;

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

module.exports = async (req, res) => {
  setCors(res);

  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    if (!process.env.BACHS_API_KEY) {
      throw new Error("Bachs API key is not configured");
    }

    if (
      !CALLBACK_URL ||
      !/^https:\/\//i.test(CALLBACK_URL) ||
      CALLBACK_URL.includes("YOUR-DOMAIN")
    ) {
      throw new Error("A valid PAYSTACK_CALLBACK_URL is required");
    }

    const {
      amount,
      email,
      name,
      reference,
      plan,
      username,
      referrerUsername
    } = req.body || {};

    const numericAmount = Number(amount);
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanName = String(name || "").trim();
    const cleanUsername = String(username || "").trim().replace(/^@/, "");
    const cleanReferrer = String(referrerUsername || "").trim().replace(/^@/, "");

    if (!PLAN_NAMES[plan]) {
      return res.status(400).json({
        success: false,
        message: "Invalid membership plan"
      });
    }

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

    if (cleanName.split(/\s+/).filter(Boolean).length < 2) {
      return res.status(400).json({
        success: false,
        message: "A valid full name is required"
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: "A valid email address is required"
      });
    }

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(cleanUsername)) {
      return res.status(400).json({
        success: false,
        message: "A valid username is required"
      });
    }

    if (
      cleanReferrer &&
      !/^[a-zA-Z0-9_]{3,20}$/.test(cleanReferrer)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid referral username"
      });
    }

    if (cleanReferrer.toLowerCase() === cleanUsername.toLowerCase()) {
      return res.status(400).json({
        success: false,
        message: "You cannot use your own referral link"
      });
    }

    const paymentReference =
      reference ||
      "SM-" + Date.now() + "-" + crypto.randomBytes(6).toString("hex");

    if (
      typeof paymentReference !== "string" ||
      !/^SM-[a-zA-Z0-9-]+$/.test(paymentReference)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment reference"
      });
    }

    const successURL = new URL(CALLBACK_URL);
    successURL.searchParams.set("payment", "bachs");

    const checkout = await bachs.checkoutSessions.create(
      {
        pricing: {
          currency: "NGN",
          amount: numericAmount.toFixed(2)
        },
        customer: {
          email: cleanEmail,
          name: cleanName
        },
        reference: paymentReference,
        metadata: {
          application: "STATUSMINT",
          plan,
          plan_name: PLAN_NAMES[plan],
          plan_price: numericAmount,
          username: cleanUsername,
          referrer_username: cleanReferrer
        },
        success_url: successURL.toString()
      },
      {
        idempotencyKey: `checkout-${paymentReference}`
      }
    );

    return res.status(200).json({
      success: true,
      gateway: "Bachs",
      reference: paymentReference,
      checkout_id: checkout.checkout_id,
      checkout_url: checkout.checkout_url,
      amount: numericAmount.toFixed(2),
      currency: "NGN"
    });

  } catch (error) {
    console.error("STATUSMINT Bachs checkout error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Payment initialization failed"
    });
  }
};
