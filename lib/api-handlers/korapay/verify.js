
const https = require("https");
const crypto = require("crypto");
const { promisify } = require("util");

const { saveActivatedUser } = require("../github/storage");
const { readSettings } = require("../admin-settings");

const scrypt = promisify(crypto.scrypt);

const KORAPAY_SECRET_KEY = process.env.KORAPAY_SECRET_KEY;
const SESSION_SECRET = process.env.SESSION_SECRET;

const PLAN_NAMES = {
  lite: "Mint Lite",
  pro: "Mint Pro",
  creator: "Mint Creator"
};

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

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

function verifyWithKorapay(reference) {
  return new Promise((resolve, reject) => {
    const request = https.get({
      hostname: "api.korapay.com",
      path: `/merchant/api/v1/charges/${encodeURIComponent(reference)}`,
      headers: {
        Authorization: `Bearer ${KORAPAY_SECRET_KEY}`,
        Accept: "application/json"
      }
    }, response => {
      let result = "";

      response.on("data", chunk => result += chunk);

      response.on("end", () => {
        try {
          const parsed = JSON.parse(result);

          if (response.statusCode < 200 || response.statusCode >= 300) {
            return reject(new Error("Korapay verification request failed"));
          }

          resolve(parsed);
        } catch (error) {
          reject(new Error("Invalid Korapay response"));
        }
      });
    });

    request.setTimeout(15000, () => {
      request.destroy(new Error("Korapay verification timed out"));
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

  if (!KORAPAY_SECRET_KEY || !SESSION_SECRET) {
    return res.status(500).json({
      success: false,
      message: "Payment service is not configured"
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

  const cleanFullName = clean(fullName);
  const cleanPhone = clean(phone).replace(/\D/g, "");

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
    const result = await verifyWithKorapay(reference);

    if (!result.status || !result.data) {
      return res.status(400).json({
        success: false,
        message: "Unable to verify payment"
      });
    }

    const payment = result.data;
    const metadata = payment.metadata || {};
    const plan = clean(metadata.plan).toLowerCase();

    if (payment.status !== "success" || payment.reference !== reference) {
      return res.status(400).json({
        success: false,
        message: "Payment could not be confirmed"
      });
    }

    if (metadata.application !== "STATUSMINT") {
      return res.status(400).json({
        success: false,
        message: "Invalid payment application"
      });
    }

    if (!PLAN_NAMES[plan]) {
      return res.status(400).json({
        success: false,
        message: "Invalid membership plan in payment record"
      });
    }

    if (String(payment.currency || "").toUpperCase() !== "NGN") {
      return res.status(400).json({
        success: false,
        message: "Payment currency mismatch"
      });
    }

    const expectedPrice = Number(metadata.plan_price);
    const paidAmount = Number(payment.amount_paid ?? payment.amount);

    if (
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0 ||
      !Number.isFinite(paidAmount) ||
      paidAmount <= 0 ||
      Math.round(paidAmount * 100) !== Math.round(expectedPrice * 100)
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment amount mismatch"
      });
    }

    const { settings } = await readSettings();
    const currentPrice = Number(settings?.[`${plan}Price`]);

    if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
      return res.status(500).json({
        success: false,
        message: "Membership price settings are unavailable"
      });
    }

    const email = clean(payment.customer?.email).toLowerCase();

    const username = clean(metadata.username)
      .replace(/^@/, "")
      .toLowerCase();

    const referrerUsername = clean(metadata.referrer_username)
      .replace(/^@/, "")
      .toLowerCase();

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
      amount: paidAmount,
      paymentReference: reference,
      passwordSalt,
      passwordHash,
      activated: true,
      activatedAt: new Date().toISOString()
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
    console.error("Korapay verification failed:", error);

    return res.status(500).json({
      success: false,
      message: "Payment verification failed"
    });
  }
};
