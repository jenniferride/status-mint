
const initializeHandler = require("../lib/api-handlers/korapay/initialize");
const verifyHandler = require("../lib/api-handlers/korapay/verify");
const webhookHandler = require("../lib/api-handlers/korapay/webhook");

module.exports = async (req, res) => {
  try {
    const action = String(req.query?.action || "").toLowerCase();

    // Korapay webhook notifications
    if (action === "webhook") {
      return await webhookHandler(req, res);
    }

    if (req.method !== "POST") {
      return res.status(405).json({
        success: false,
        message: "Method not allowed"
      });
    }

    const bodyAction = String(req.body?.action || "").toLowerCase();

    if (bodyAction === "initialize") {
      return await initializeHandler(req, res);
    }

    if (bodyAction === "verify") {
      return await verifyHandler(req, res);
    }

    return res.status(400).json({
      success: false,
      message: "Invalid Korapay API action"
    });

  } catch (error) {
    console.error("Korapay API router error:", error);

    return res.status(500).json({
      success: false,
      message: "Korapay service error"
    });
  }
};
