
const crypto = require("crypto");
const { promisify } = require("util");
const { readUsers } = require("./github/storage");

const scrypt = promisify(crypto.scrypt);
const SECRET = process.env.SESSION_SECRET;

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
    .createHmac("sha256", SECRET)
    .update(input)
    .digest("base64url");

  return `${input}.${signature}`;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  if (!SECRET) {
    return res.status(500).json({
      success: false,
      message: "Session service is not configured"
    });
  }

  const { identity, password } = req.body || {};

  if (
    typeof identity !== "string" ||
    typeof password !== "string"
  ) {
    return res.status(400).json({
      success: false,
      message: "Enter your login details"
    });
  }

  try {
    const { users } = await readUsers();
    const value = identity.trim().toLowerCase();

    const user = users.find(item =>
      item.activated === true &&
      (
        String(item.email || "").toLowerCase() === value ||
        String(item.username || "").toLowerCase() === value.replace(/^@/, "")
      )
    );

    if (!user || !user.passwordHash || !user.passwordSalt) {
      return res.status(401).json({
        success: false,
        message: "Invalid login details"
      });
    }

    const suppliedHash = await scrypt(
      password,
      user.passwordSalt,
      64
    );

    const storedHash = Buffer.from(user.passwordHash, "hex");

    if (
      storedHash.length !== suppliedHash.length ||
      !crypto.timingSafeEqual(storedHash, suppliedHash)
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid login details"
      });
    }

    return res.status(200).json({
      success: true,
      token: createToken(user),
      user: {
        id: user.id,
        fullName: user.fullName || "",
        email: user.email,
        username: user.username,
        phone: user.phone || "",
        plan: user.plan || "Mint Lite",
        activated: true,
        activatedAt: user.activatedAt || null,
        amount: user.amount || 0
      }
    });

  } catch (error) {
    console.error("STATUSMINT login error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to sign in"
    });
  }
};
