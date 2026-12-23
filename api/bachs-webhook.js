const {
  webhooks,
  BachsWebhookError
} = require("@bachs/sdk");

const MAX_BODY_SIZE = 1024 * 1024;

async function readRawBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY_SIZE) {
      throw new Error("Webhook payload too large");
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  const secret = process.env.BACHS_WEBHOOK_SECRET;

  if (!secret) {
    return res.status(500).json({
      success: false,
      message: "Webhook secret not configured"
    });
  }

  try {
    const rawBody = await readRawBody(req);

    let event;

    try {
      event = webhooks.constructEvent(
        rawBody,
        req.headers,
        secret
      );
    } catch (error) {
      if (error instanceof BachsWebhookError) {
        return res.status(400).json({
          success: false,
          message: "Invalid webhook signature"
        });
      }

      throw error;
    }

    console.log("Verified Bachs webhook:", {
      event: event.type,
      id: event.id
    });

    // Log the complete verified event payload for integration.
    console.log(
      "BACHS EVENT PAYLOAD:",
      JSON.stringify(event, null, 2)
    );

    return res.status(200).json({
      success: true,
      received: true,
      verified: true,
      event: event.type
    });

  } catch (error) {
    console.error("Bachs webhook error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Webhook processing failed"
    });
  }
}

handler.config = {
  api: {
    bodyParser: false
  }
};

module.exports = handler;
