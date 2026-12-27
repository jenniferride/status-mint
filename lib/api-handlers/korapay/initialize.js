
const https = require("https");
const crypto = require("crypto");
const { readSettings } = require("../admin-settings");

const SECRET_KEY = process.env.KORAPAY_SECRET_KEY;
const REDIRECT_URL = process.env.KORAPAY_REDIRECT_URL;
const NOTIFICATION_URL = process.env.KORAPAY_WEBHOOK_URL;

const PLAN_NAMES = {
  lite: "Mint Lite",
  pro: "Mint Pro",
  creator: "Mint Creator"
};

function korapayRequest(payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);

    const request = https.request({
      hostname: "api.korapay.com",
      path: "/merchant/api/v1/charges/initialize",
      method: "POST",
      headers: {
        Authorization: `Bearer ${SECRET_KEY}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body)
      }
    }, response => {
      let data = "";

      response.on("data", chunk => data += chunk);

      response.on("end", () => {
        try {
          resolve({
            statusCode: response.statusCode,
            body: JSON.parse(data)
          });
        } catch {
          reject(new Error("Invalid Korapay response"));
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

  if (!SECRET_KEY || !REDIRECT_URL || !NOTIFICATION_URL) {
    return res.status(500).json({
      success: false,
      message: "Korapay payment configuration is incomplete"
    });
  }

  if (
    !/^https:\/\/.+/i.test(REDIRECT_URL) ||
    !/^https:\/\/.+/i.test(NOTIFICATION_URL)
  ) {
    return res.status(500).json({
      success: false,
      message: "Invalid Korapay callback configuration"
    });
  }

  const {
    plan,
    email,
    name,
    username,
    referrerUsername
  } = req.body || {};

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

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      message: "A valid email address is required"
    });
  }

  if (cleanName.split(/\s+/).filter(Boolean).length < 2) {
    return res.status(400).json({
      success: false,
      message: "A valid full name is required"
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

  try {
    const { settings } = await readSettings();
    const amount = Number(settings[`${plan}Price`]);

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > 1000000
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid membership price"
      });
    }

    const reference =
      "SM-" + Date.now() + "-" +
      crypto.randomBytes(6).toString("hex");

    const payment = await korapayRequest({
      amount,
      currency: "NGN",
      reference,
      narration: `STATUSMINT ${PLAN_NAMES[plan]} Membership`,
      redirect_url: REDIRECT_URL,
      notification_url: NOTIFICATION_URL,
      merchant_bears_cost: true,
      customer: {
        name: cleanName,
        email: cleanEmail
      },
      metadata: {
        application: "STATUSMINT",
        plan,
        plan_price: String(amount),
        username: cleanUsername,
        referrer_username: cleanReferrer || "none"
      }
    });

    const result = payment.body;
    const checkout = result.data || {};

    if (
      payment.statusCode < 200 ||
      payment.statusCode >= 300 ||
      result.status !== true ||
      checkout.reference !== reference ||
      !checkout.checkout_url ||
      !/^https:\/\/.+/i.test(checkout.checkout_url)
    ) {
      return res.status(400).json({
        success: false,
        message: result.message || "Unable to initialize Korapay payment"
      });
    }

    return res.status(200).json({
      success: true,
      gateway: "Korapay",
      reference: checkout.reference,
      checkout_url: checkout.checkout_url,
      plan,
      amount,
      currency: "NGN"
    });

  } catch (error) {
    console.error("STATUSMINT Korapay initialization error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to initialize payment"
    });
  }
};
