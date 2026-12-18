// lib/api-handlers/earnings.js

const crypto = require("crypto");
const https = require("https");
const { readUsers } = require("./github/storage");

const SECRET = process.env.SESSION_SECRET;
const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";

const REWARD = 1750;
const MAX_WRITE_ATTEMPTS = 3;
const FILE_PATH = "data/users.json";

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

function today() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function getTotalBalance(user) {
  return Math.max(0, Number(user.totalBalance) || 0);
}

function writeUsers(users, sha, message) {
  return new Promise((resolve, reject) => {
    if (!OWNER || !REPO || !TOKEN) {
      return reject(new Error("GitHub storage environment variables are missing"));
    }

    const payload = JSON.stringify({
      message,
      content: Buffer.from(
        JSON.stringify(users, null, 2)
      ).toString("base64"),
      branch: BRANCH,
      ...(sha ? { sha } : {})
    });

    const path =
      `/repos/${encodeURIComponent(OWNER)}` +
      `/${encodeURIComponent(REPO)}` +
      `/contents/${FILE_PATH}`;

    const request = https.request({
      hostname: "api.github.com",
      path,
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "STATUSMINT",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload)
      }
    }, response => {
      let result = "";

      response.on("data", chunk => result += chunk);

      response.on("end", () => {
        let data = {};

        try {
          data = result ? JSON.parse(result) : {};
        } catch {
          return reject(new Error("Invalid GitHub response"));
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(
            data.message || `GitHub request failed (${response.statusCode})`
          );
          error.statusCode = response.statusCode;
          return reject(error);
        }

        resolve(data);
      });
    });

    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}

module.exports = async (req, res) => {
  if (!["GET", "POST"].includes(req.method)) {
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

    if (req.method === "GET") {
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

      return res.status(200).json({
        success: true,
        totalBalance: getTotalBalance(user)
      });
    }

    const { action, amount, brandId, transactionId } = req.body || {};

    if (
      action !== "earn" ||
      Number(amount) !== REWARD ||
      typeof brandId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(brandId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid reward details"
      });
    }

    if (transactionId !== `${today()}_${brandId}`) {
      return res.status(400).json({
        success: false,
        message: "Invalid reward transaction"
      });
    }

    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
      const { users, sha } = await readUsers();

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

      if (!Array.isArray(user.earningsTransactions)) {
        user.earningsTransactions = [];
      }

      const existing = user.earningsTransactions.find(item =>
        item && item.transactionId === transactionId
      );

      if (existing) {
        return res.status(200).json({
          success: true,
          credited: false,
          totalBalance: getTotalBalance(user)
        });
      }

      user.totalBalance = getTotalBalance(user) + REWARD;

      user.earningsTransactions.push({
        transactionId,
        brandId,
        amount: REWARD,
        creditedAt: new Date().toISOString()
      });

      try {
        await writeUsers(
          users,
          sha,
          `Credit STATUSMINT reward ${transactionId}`
        );

        return res.status(200).json({
          success: true,
          credited: true,
          totalBalance: user.totalBalance
        });
      } catch (error) {
        if (
          attempt === MAX_WRITE_ATTEMPTS ||
          ![409, 422].includes(error.statusCode)
        ) throw error;
      }
    }

    throw new Error("Unable to save earnings");
  } catch (error) {
    console.error("STATUSMINT earnings error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to process earnings"
    });
  }
};
