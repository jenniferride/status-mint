
const { webhooks } = require("@bachs/sdk");

const MAX_BODY_SIZE = 1024 * 1024;

async function readRawBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY_SIZE) {
      throw new Error("Webhook body too large");
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  const secret = process.env.BACHS_WEBHOOK_SECRET;

  if (!secret) {
    console.error("BACHS_WEBHOOK_SECRET is missing");

    return res.status(500).json({
      success: false,
      message: "Webhook configuration error"
    });
  }

  try {
    const rawBody = await readRawBody(req);

    const event = webhooks.constructEvent(
      rawBody,
      req.headers,
      secret
    );

    const eventType = event.type;
    const data = event.data || {};

    const paymentSuccessful =
      eventType === "collection.succeeded" ||
      (
        eventType === "checkout.completed" &&
        data.payment_status === "paid"
      );

    console.log("Verified Bachs webhook:", {
      eventId: event.id,
      eventType,
      paymentSuccessful,
      reference: data.reference || data.checkout_reference || null
    });

    if (paymentSuccessful) {
      console.log("Bachs payment confirmed:", {
        eventId: event.id,
        reference: data.reference || null,
        checkoutId: data.checkout_id || null,
        amount: data.amount || null,
        currency: data.currency || null
      });
    }

    return res.status(200).json({
      success: true,
      received: true,
      verified: true,
      paymentSuccessful,
      event: eventType
    });

  } catch (error) {
    console.error("Bachs webhook error:", error.message);

    return res.status(400).json({
      success: false,
      message: "Webhook verification failed"
    });
  }
};

module.exports.config = {
  api: {
    bodyParser: false
  }
};
