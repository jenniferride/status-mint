
const https = require("https");
const crypto = require("crypto");
const { saveUser } = require("../github/storage");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

const PLANS = {
  lite: 350000,
  pro: 550000,
  creator: 1050000,
  test: 10000
};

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
  if (!PAYSTACK_SECRET_KEY) {
    return res.status(500).json({
      success: false,
      message: "Payment service is not configured"
    });
  }

  const { reference } = req.body || {};

  if (
    typeof reference !== "string" ||
    !/^SM-[a-zA-Z0-9-]+$/.test(reference)
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment reference"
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
    const plan = payment.metadata?.plan;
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

    const email = payment.customer?.email;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Payment customer email is missing"
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const user = {
      id: crypto.createHash("sha256")
        .update(normalizedEmail)
        .digest("hex"),
      email: normalizedEmail,
      plan,
      amount: payment.amount / 100,
      paymentReference: reference,
      activated: true,
      activatedAt: payment.paid_at || new Date().toISOString()
    };

    await saveUser(user);

    return res.status(200).json({
      success: true,
      message: "Payment verified and membership activated",
      user
    });

  } catch (error) {
    console.error("Paystack verification failed:", error);

    return res.status(500).json({
      success: false,
      message: "Payment verification failed"
    });
  }
};
