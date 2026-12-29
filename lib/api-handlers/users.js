 
const { readUsers } = require("./github/storage");

const CACHE_TTL = 60 * 1000;

let usersCache = null;
let cacheExpiresAt = 0;
let pendingRead = null;

async function getCachedUsers() {
  if (usersCache && Date.now() < cacheExpiresAt) {
    return usersCache;
  }

  if (pendingRead) return pendingRead;

  pendingRead = readUsers()
    .then(({ users }) => {
      usersCache = users;
      cacheExpiresAt = Date.now() + CACHE_TTL;
      return users;
    })
    .finally(() => {
      pendingRead = null;
    });

  return pendingRead;
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function getReferrerMap(users) {
  const map = new Map();

  for (const user of users) {
    if (!user || !Array.isArray(user.referrals)) continue;

    for (const referral of user.referrals) {
      if (!referral) continue;

      const email = normalize(referral.email);
      const paymentReference = normalize(referral.paymentReference);

      if (email && !map.has(`email:${email}`)) {
        map.set(`email:${email}`, user.username || "");
      }

      if (paymentReference && !map.has(`payment:${paymentReference}`)) {
        map.set(`payment:${paymentReference}`, user.username || "");
      }
    }
  }

  return map;
}

function formatUser(user, referrerMap) {
  const email = normalize(user.email);
  const paymentReference = normalize(user.paymentReference);
  const referrals = Array.isArray(user.referrals) ? user.referrals : [];

  const referrer =
    (paymentReference && referrerMap.get(`payment:${paymentReference}`)) ||
    (email && referrerMap.get(`email:${email}`)) ||
    "";

  return {
    username: user.username || "—",
    email: user.email || "—",
    referrerUsername: referrer || "—",
    activatedAt: user.activatedAt || null,
    referralCount: referrals.length
  };
}

async function usersHandler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const users = await getCachedUsers();
    const referrerMap = getReferrerMap(users);

    const email = normalize(
      req.query?.email ||
      new URL(req.url, "https://statusmint.com").searchParams.get("email")
    );

    if (email) {
      const matches = users
        .filter(user =>
          user &&
          user.activated === true &&
          normalize(user.email).includes(email)
        )
        .sort((a, b) =>
          new Date(b.activatedAt || 0) - new Date(a.activatedAt || 0)
        )
        .slice(0, 20)
        .map(user => formatUser(user, referrerMap));

      return res.status(200).json({
        success: true,
        users: matches
      });
    }

    const recentUsers = users
      .filter(user =>
        user &&
        user.activated === true &&
        user.activatedAt
      )
      .sort((a, b) =>
        new Date(b.activatedAt) - new Date(a.activatedAt)
      )
      .slice(0, 15)
      .map(user => formatUser(user, referrerMap));

    return res.status(200).json({
      success: true,
      users: recentUsers
    });
  } catch (error) {
    console.error("STATUSMINT users error:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to load users"
    });
  }
}

module.exports = usersHandler;
