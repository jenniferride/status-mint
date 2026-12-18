
const https = require("https");
const crypto = require("crypto");
const { readSettings } = require("../admin-settings");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

const CALLBACK_URL =
  process.env.PAYSTACK_CALLBACK_URL ||
  "https://YOUR-DOMAIN.com/dashboard.html";

const PLAN_NAMES = {
  lite: "Mint Lite",
  pro: "Mint Pro",
  creator: "Mint Creator"
};

function paystackRequest(data) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);

    const request = https.request({
      hostname: "api.paystack.co",
      path: "/transaction/initialize",
      method: "POST",
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body)
      }
    }, response => {
      let result = "";

      response.on("data", chunk => result += chunk);

      response.on("end", () => {
        try {
          resolve(JSON.parse(result));
        } catch {
          reject(new Error("Invalid Paystack response"));
        }
      });
    });

    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  if (!PAYSTACK_SECRET_KEY) {
    return res.status(500).json({
      success: false,
      message: "Payment service is not configured"
    });
  }

  const {
    plan,
    email,
    username,
    referrerUsername
  } = req.body || {};

  if (!PLAN_NAMES[plan]) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment option"
    });
  }

  if (
    typeof email !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid email address is required"
    });
  }

  if (
    typeof username !== "string" ||
    !/^[a-zA-Z0-9_]{3,20}$/.test(username.trim())
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid account username is required"
    });
  }

  const normalizedUsername = username.trim();
  const normalizedReferrer = String(referrerUsername || "")
    .trim()
    .replace(/^@/, "");

  if (
    normalizedReferrer &&
    !/^[a-zA-Z0-9_]{3,20}$/.test(normalizedReferrer)
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid referral username"
    });
  }

  if (
    normalizedReferrer.toLowerCase() === normalizedUsername.toLowerCase()
  ) {
    return res.status(400).json({
      success: false,
      message: "You cannot refer your own account"
    });
  }

  if (
    !CALLBACK_URL.startsWith("https://") ||
    CALLBACK_URL.includes("YOUR-DOMAIN.com")
  ) {
    return res.status(500).json({
      success: false,
      message: "Paystack callback URL is not configured"
    });
  }

  try {
    const { settings } = await readSettings();

    const priceKey = `${plan}Price`;
    const price = Number(settings[priceKey]);

    if (!Number.isFinite(price) || price <= 0) {
      return res.status(500).json({
        success: false,
        message: "The selected membership price is not configured correctly"
      });
    }

    const amount = Math.round(price * 100);

    const reference =
      `SM-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;

    const payment = await paystackRequest({
      email: email.trim().toLowerCase(),
      amount,
      reference,
      currency: "NGN",
      callback_url: CALLBACK_URL,
      metadata: {
        application: "STATUSMINT",
        plan,
        plan_name: PLAN_NAMES[plan],
        plan_price: price,
        username: normalizedUsername,
        referrer_username: normalizedReferrer
      }
    });

    if (!payment.status || !payment.data) {
      return res.status(400).json({
        success: false,
        message: payment.message || "Unable to initialize payment"
      });
    }

    return res.status(200).json({
      success: true,
      authorization_url: payment.data.authorization_url,
      access_code: payment.data.access_code,
      reference: payment.data.reference,
      plan,
      amount: price
    });

  } catch (error) {
    console.error("Paystack initialization failed:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to initialize payment"
    });
  }
};
