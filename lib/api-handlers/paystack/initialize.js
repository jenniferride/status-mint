
const https = require("https");
const crypto = require("crypto");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

// Use your deployed dashboard URL.
const CALLBACK_URL =
  process.env.PAYSTACK_CALLBACK_URL ||
  "https://YOUR-DOMAIN.com/dashboard.html";

const PLANS = {
  lite: { name: "Mint Lite", amount: 30000 },
  pro: { name: "Mint Pro", amount: 550000 },
  creator: { name: "Mint Creator", amount: 1050000 },
  test: { name: "STATUSMINT Test Payment", amount: 10000 }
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

      response.on("data", chunk => {
        result += chunk;
      });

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

  const { plan, email } = req.body || {};
  const selectedPlan = PLANS[plan];

  if (!selectedPlan) {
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
    !CALLBACK_URL.startsWith("https://") ||
    CALLBACK_URL.includes("YOUR-DOMAIN.com")
  ) {
    return res.status(500).json({
      success: false,
      message: "Paystack callback URL is not configured"
    });
  }

  try {
    const reference =
      `SM-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;

    const payment = await paystackRequest({
      email: email.trim().toLowerCase(),
      amount: selectedPlan.amount,
      reference,
      currency: "NGN",
      callback_url: CALLBACK_URL,
      metadata: {
        application: "STATUSMINT",
        plan,
        plan_name: selectedPlan.name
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
      amount: selectedPlan.amount / 100
    });

  } catch (error) {
    console.error("Paystack initialization failed:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to initialize payment"
    });
  }
};
