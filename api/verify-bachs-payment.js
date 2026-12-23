
const crypto = require("crypto");
const { promisify } = require("util");
const { Bachs } = require("@bachs/sdk");

const { saveActivatedUser } = require("../lib/api-handlers/github/storage");
const { readSettings } = require("../lib/api-handlers/admin-settings");

const scrypt = promisify(crypto.scrypt);

const bachs = new Bachs({
  apiKey: process.env.BACHS_API_KEY
});

const PLAN_NAMES = {
  lite: "Mint Lite",
  pro: "Mint Pro",
  creator: "Mint Creator"
};

function createToken(user) {
  const secret = process.env.SESSION_SECRET;

  if (!secret) {
    throw new Error("SESSION_SECRET is not configured");
  }

  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" })
  ).toString("base64url");

  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      username: user.username,
      exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60
    })
  ).toString("base64url");

  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");

  return `${header}.${payload}.${signature}`;
}

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getSessionData(result) {
  if (result && result.data && typeof result.data === "object") {
    return result.data;
  }

  return result;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    if (!process.env.BACHS_API_KEY || !process.env.SESSION_SECRET) {
      throw new Error("Payment verification is not configured");
    }

    const {
      checkout_id,
      reference,
      password,
      fullName,
      phone
    } = req.body || {};

    const checkoutId = clean(checkout_id);
    const paymentReference = clean(reference);
    const cleanFullName = clean(fullName);
    const cleanPhone = clean(phone);

    if (!checkoutId || !paymentReference) {
      return res.status(400).json({
        success: false,
        message: "Missing payment information"
      });
    }

    if (!/^SM-[a-zA-Z0-9-]+$/.test(paymentReference)) {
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
        message: "Password must be between 8 and 256 characters"
      });
    }

    if (cleanFullName.split(/\s+/).filter(Boolean).length < 2) {
      return res.status(400).json({
        success: false,
        message: "Enter your full name"
      });
    }

    if (!/^\d{11}$/.test(cleanPhone)) {
      return res.status(400).json({
        success: false,
        message: "Phone number must contain exactly 11 digits"
      });
    }

    const result = await bachs.checkoutSessions.get(checkoutId);
    const session = getSessionData(result);

    if (!session || typeof session !== "object") {
      throw new Error("Unable to retrieve checkout session");
    }

    const metadata = session.metadata || session.charge?.meta || {};
    const customer = session.customer || session.charge?.customer || {};

    const sessionReference = clean(
      session.reference || session.charge?.reference
    );

    const sessionCurrency = clean(
      session.currency || session.charge?.currency
    ).toUpperCase();

    const paymentStatus = clean(
      session.payment_status ||
      session.charge?.status ||
      session.status
    ).toLowerCase();

    const paid =
      paymentStatus === "paid" ||
      paymentStatus === "succeeded" ||
      paymentStatus === "completed";

    if (!paid) {
      return res.status(402).json({
        success: false,
        message: "Payment has not been confirmed"
      });
    }

    if (sessionReference !== paymentReference) {
      return res.status(400).json({
        success: false,
        message: "Payment reference mismatch"
      });
    }

    if (metadata.application !== "STATUSMINT") {
      return res.status(400).json({
        success: false,
        message: "Invalid payment application"
      });
    }

    const plan = clean(metadata.plan).toLowerCase();

    if (!PLAN_NAMES[plan]) {
      return res.status(400).json({
        success: false,
        message: "Invalid membership plan"
      });
    }

    if (sessionCurrency !== "NGN") {
      return res.status(400).json({
        success: false,
        message: "Payment currency mismatch"
      });
    }

    // Bachs returns amount at the top level, not pricing.amount.
    const amount = Number(
      session.amount ??
      session.subtotal ??
      session.charge?.amount_paid ??
      session.charge?.amount
    );

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment amount"
      });
    }

    const expectedAmount = Number(metadata.plan_price);

    if (
      !Number.isFinite(expectedAmount) ||
      expectedAmount <= 0 ||
      Math.round(amount * 100) !== Math.round(expectedAmount * 100)
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment amount mismatch"
      });
    }

    const email = clean(customer.email).toLowerCase();
    const username = clean(metadata.username).toLowerCase();
    const referrerUsername = clean(
      metadata.referrer_username
    ).toLowerCase();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Invalid customer email"
      });
    }

    if (!username) {
      return res.status(400).json({
        success: false,
        message: "Missing account username"
      });
    }

    const settings = await readSettings();

    const currentPrice = Number(
      settings?.[`${plan}Price`]
    );

    if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
      return res.status(500).json({
        success: false,
        message: "Membership pricing is unavailable"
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
      amount,
      paymentReference,
      passwordSalt,
      passwordHash,
      activated: true,
      activatedAt: new Date().toISOString()
    };

    const saved = await saveActivatedUser(
      user,
      referrerUsername
    );

    const activatedUser = saved.user;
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
        activated: true
      },
      referral: {
        credited: saved.referralCredited,
        commission: saved.commission
      }
    });

  } catch (error) {
    console.error("Bachs verification error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to verify payment and activate account"
    });
  }
};
