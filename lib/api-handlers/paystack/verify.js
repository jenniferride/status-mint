
const https = require("https");
const crypto = require("crypto");
const { promisify } = require("util");
const { saveActivatedUser } = require("../github/storage");

const scrypt = promisify(crypto.scrypt);

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const SESSION_SECRET = process.env.SESSION_SECRET;

const PLANS = {
  lite: 10000,
  pro: 550000,
  creator: 1050000,
  test: 10000
};

function createToken(user) {
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" })
  ).toString("base64url");

  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    email: user.email,
    username: user.username,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30
  })).toString("base64url");

  const input = `${header}.${payload}`;

  const signature = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(input)
    .digest("base64url");

  return `${input}.${signature}`;
}

function verifyWithPaystack(reference) {
  return new Promise((resolve, reject) => {
    const request = https.get({
      hostname: "api.paystack.co",
      path: `/transaction/verify/${encodeURIComponent(reference)}`,
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`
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

  if (!SESSION_SECRET) {
    return res.status(500).json({
      success: false,
      message: "Session service is not configured"
    });
  }

  const {
    reference,
    password,
    fullName,
    phone
  } = req.body || {};

  if (
    typeof reference !== "string" ||
    !/^SM-[a-zA-Z0-9-]+$/.test(reference)
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment reference"
    });
  }

  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 256
  ) {
    return res.status(400).json({
      success: false,
      message: "Your activation password is missing. Please return to your signup session."
    });
  }

  const cleanFullName = String(fullName || "").trim();
  const cleanPhone = String(phone || "").replace(/\D/g, "");

  if (cleanFullName.split(/\s+/).filter(Boolean).length < 2) {
    return res.status(400).json({
      success: false,
      message: "Your registered full name is missing. Please return to your signup session."
    });
  }

  if (!/^\d{11}$/.test(cleanPhone)) {
    return res.status(400).json({
      success: false,
      message: "Your registered phone number is missing or invalid."
    });
  }

  try {
    const result = await verifyWithPaystack(reference);

    if (!result.status || !result.data) {
      return res.status(400).json({
        success: false,
        message: "Unable to verify payment"
      });
    }

    const payment = result.data;
    const metadata = payment.metadata || {};
    const plan = metadata.plan;
    const expectedAmount = PLANS[plan];

    if (
      payment.status !== "success" ||
      payment.reference !== reference ||
      payment.currency !== "NGN" ||
      !expectedAmount ||
      payment.amount !== expectedAmount
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment could not be confirmed"
      });
    }

    if (plan === "test") {
      return res.status(200).json({
        success: true,
        test: true,
        activated: false,
        message: "₦100 test payment verified successfully"
      });
    }

    const email = String(
      payment.customer?.email || ""
    ).trim().toLowerCase();

    const username = String(
      metadata.username || ""
    ).trim().replace(/^@/, "");

    const referrerUsername = String(
      metadata.referrer_username || ""
    ).trim().replace(/^@/, "");

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Payment customer email is missing or invalid"
      });
    }

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({
        success: false,
        message: "Account username is missing or invalid"
      });
    }

    const passwordSalt = crypto.randomBytes(16).toString("hex");

    const passwordHash = (
      await scrypt(password, passwordSalt, 64)
    ).toString("hex");

    const user = {
      id: crypto.createHash("sha256").update(email).digest("hex"),
      fullName: cleanFullName,
      email,
      username,
      phone: cleanPhone,
      plan,
      amount: payment.amount / 100,
      paymentReference: reference,
      passwordSalt,
      passwordHash,
      activated: true,
      activatedAt: payment.paid_at || new Date().toISOString()
    };

    const saved = await saveActivatedUser(user, referrerUsername);
    const activatedUser = saved.user || user;

    const token = createToken(activatedUser);

    return res.status(200).json({
      success: true,
      message: "Payment verified and membership activated",
      activated: true,
      token,
      user: {
        id: activatedUser.id,
        fullName: activatedUser.fullName,
        email: activatedUser.email,
        username: activatedUser.username,
        phone: activatedUser.phone,
        plan: activatedUser.plan,
        amount: activatedUser.amount,
        paymentReference: activatedUser.paymentReference,
        activated: true,
        activatedAt: activatedUser.activatedAt
      },
      referral: {
        credited: saved.referralCredited === true,
        commission: Number(saved.commission || 0)
      }
    });

  } catch (error) {
    console.error("Paystack verification failed:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Payment verification failed"
    });
  }
};
