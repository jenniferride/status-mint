
const crypto = require("crypto");
const { readUsers } = require("./github/storage");

const SECRET = process.env.SESSION_SECRET;

function authenticate(req) {
  if (!SECRET) throw new Error("Session service is not configured");

  const header = req.headers.authorization || "";
  const token = header.replace(/^Bearer\s+/i, "");
  const parts = token.split(".");

  if (parts.length !== 3) return null;

  const input = `${parts[0]}.${parts[1]}`;

  const expected = crypto.createHmac("sha256", SECRET)
    .update(input)
    .digest();

  let supplied;

  try {
    supplied = Buffer.from(parts[2], "base64url");
  } catch {
    return null;
  }

  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString()
    );

    if (
      !payload.sub ||
      !payload.exp ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) return null;

    return payload;
  } catch {
    return null;
  }
}

function lagosDate(value) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(value));
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const session = authenticate(req);

    if (!session) {
      return res.status(401).json({
        success: false,
        message: "Please log in again"
      });
    }

    const { users } = await readUsers();

    const user = users.find(item =>
      item.id === session.sub &&
      item.activated === true
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Account not found"
      });
    }

    const referrals = Array.isArray(user.referrals)
      ? user.referrals
      : [];

    const activated = referrals.filter(item =>
      item && (
        item.activated === true ||
        item.active === true ||
        item.status === "active"
      )
    );

    const today = lagosDate(new Date());

    const todayEarnings = activated.reduce((sum, item) => {
      if (!item.activatedAt || lagosDate(item.activatedAt) !== today) {
        return sum;
      }

      return sum + Number(item.commission || 0);
    }, 0);

    const totalEarnings = activated.reduce(
      (sum, item) => sum + Number(item.commission || 0),
      0
    );

    // Referral earnings balance is always calculated from credited records.
    const salesBalance = totalEarnings;

    return res.status(200).json({
      success: true,
      salesBalance,
      stats: {
        activatedFriends: activated.length,
        friendsJoined: activated.length,
        qualified: activated.length,
        pending: 0,
        totalEarnings: salesBalance,
        todayEarnings,
        referrals
      }
    });

  } catch (error) {
    console.error("STATUSMINT referrals error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load referral details"
    });
  }
};
