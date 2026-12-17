const initializePayment = require("../lib/api-handlers/paystack/initialize");
const verifyPayment = require("../lib/api-handlers/paystack/verify");

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  const { action } = req.body || {};

  try {
    if (action === "initialize") {
      return await initializePayment(req, res);
    }

    if (action === "verify") {
      return await verifyPayment(req, res);
    }

    return res.status(400).json({
      success: false,
      message: "Invalid payment action"
    });

  } catch (error) {
    console.error("Paystack API error:", error);

    return res.status(500).json({
      success: false,
      message: "Payment request failed"
    });
  }
};
