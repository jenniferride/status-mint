
const https = require("https");
const crypto = require("crypto");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";
const SECRET = process.env.SESSION_SECRET;

const FILE_PATH = "data/earnings.json";
const REWARD = 1750;
const MAX_ATTEMPTS = 3;

function githubRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;

    const req = https.request({
      hostname: "api.github.com",
      path,
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "STATUSMINT",
        ...(payload ? {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
        } : {})
      }
    }, response => {
      let raw = "";

      response.on("data", chunk => raw += chunk);

      response.on("end", () => {
        let data = {};

        try {
          data = raw ? JSON.parse(raw) : {};
        } catch {
          return reject(new Error("Invalid GitHub response"));
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(data.message || "GitHub request failed");
          error.statusCode = response.statusCode;
          return reject(error);
        }

        resolve(data);
      });
    });

    req.on("error", reject);

    if (payload) req.write(payload);
    req.end();
  });
}

function authenticate(req) {
  const header = String(req.headers.authorization || "");
  const match = header.match(/^Bearer (.+)$/);

  if (!match || !SECRET) return null;

  const parts = match[1].split(".");
  if (parts.length !== 3) return null;

  const input = `${parts[0]}.${parts[1]}`;

  const expected = crypto
    .createHmac("sha256", SECRET)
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
      Buffer.from(parts[1], "base64url").toString("utf8")
    );

    if (!payload.sub || !payload.exp || payload.exp < Date.now() / 1000) {
      return null;
    }

    return String(payload.sub);
  } catch {
    return null;
  }
}

function contentsUrl() {
  return `/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}/contents/${FILE_PATH}`;
}

async function readEarnings() {
  try {
    const result = await githubRequest(
      "GET",
      `${contentsUrl()}?ref=${encodeURIComponent(BRANCH)}`
    );

    const content = Buffer.from(
      result.content || "",
      "base64"
    ).toString("utf8");

    const records = content ? JSON.parse(content) : {};

    if (!records || Array.isArray(records) || typeof records !== "object") {
      throw new Error("Invalid earnings storage format");
    }

    return { records, sha: result.sha };
  } catch (error) {
    if (error.statusCode === 404) {
      return { records: {}, sha: null };
    }

    throw error;
  }
}

async function writeEarnings(records, sha) {
  const body = {
    message: "Update STATUSMINT total earnings",
    content: Buffer.from(
      JSON.stringify(records, null, 2)
    ).toString("base64"),
    branch: BRANCH
  };

  if (sha) body.sha = sha;

  return githubRequest("PUT", contentsUrl(), body);
}

function lagosDay() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

module.exports = async (req, res) => {
  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  if (!OWNER || !REPO || !TOKEN || !SECRET) {
    return res.status(500).json({
      success: false,
      message: "Earnings storage is not configured"
    });
  }

  const userId = authenticate(req);

  if (!userId) {
    return res.status(401).json({
      success: false,
      message: "Your session is invalid. Please sign in again."
    });
  }

  try {
    if (req.method === "GET") {
      const { records } = await readEarnings();
      const record = records[userId];

      return res.status(200).json({
        success: true,
        initialized: !!record,
        totalBalance: Number(record?.totalBalance || 0)
      });
    }

    const {
      action,
      amount,
      brandId,
      transactionId,
      previousBalance
    } = req.body || {};

    if (action !== "earn") {
      return res.status(400).json({
        success: false,
        message: "Invalid earnings action"
      });
    }

    if (
      Number(amount) !== REWARD ||
      typeof brandId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(brandId) ||
      typeof transactionId !== "string" ||
      transactionId !== `${lagosDay()}_${brandId}`
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid status reward"
      });
    }

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const { records, sha } = await readEarnings();

      let record = records[userId];

      if (!record) {
        const initial = Number(previousBalance);

        if (!Number.isFinite(initial) || initial < 0) {
          return res.status(400).json({
            success: false,
            message: "Initial balance is invalid"
          });
        }

        record = {
          totalBalance: initial,
          transactions: {}
        };

        records[userId] = record;
      }

      if (!record.transactions || typeof record.transactions !== "object") {
        record.transactions = {};
      }

      if (record.transactions[transactionId]) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          totalBalance: Number(record.totalBalance || 0)
        });
      }

      record.totalBalance =
        Number(record.totalBalance || 0) + REWARD;

      record.transactions[transactionId] = {
        amount: REWARD,
        source: "status-view",
        brandId,
        date: lagosDay(),
        createdAt: new Date().toISOString()
      };

      try {
        await writeEarnings(records, sha);

        return res.status(200).json({
          success: true,
          totalBalance: record.totalBalance
        });
      } catch (error) {
        if (
          attempt === MAX_ATTEMPTS ||
          ![409, 422].includes(error.statusCode)
        ) throw error;
      }
    }

    throw new Error("Unable to save earnings");
  } catch (error) {
    console.error("STATUSMINT earnings API:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update your earnings"
    });
  }
};
