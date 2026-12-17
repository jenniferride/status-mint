
const initializePayment = require("../lib/api-handlers/paystack/initialize");
const verifyPayment = require("../lib/api-handlers/paystack/verify");
const loginHandler = require("../lib/api-handlers/login");
const referralsHandler = require("../lib/api-handlers/referrals");

module.exports = async (req, res) => {
  try {
    // GET: Referral data
    if (req.method === "GET") {
      const action = req.query?.action;

      if (action === "referrals") {
        return await referralsHandler(req, res);
      }

      return res.status(400).json({
        success: false,
        message: "Invalid API action"
      });
    }

    // POST: Login and Paystack operations
    if (req.method === "POST") {
      const { action } = req.body || {};

      if (action === "login") {
        return await loginHandler(req, res);
      }

      if (action === "initialize") {
        return await initializePayment(req, res);
      }

      if (action === "verify") {
        return await verifyPayment(req, res);
      }

      return res.status(400).json({
        success: false,
        message: "Invalid API action"
      });
    }

    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });

  } catch (error) {
    console.error("STATUSMINT API error:", error);

    return res.status(500).json({
      success: false,
      message: "API request failed"
    });
  }
};
