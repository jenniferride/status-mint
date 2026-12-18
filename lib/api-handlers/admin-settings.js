
const https = require("https");
const { readUsers } = require("./github/storage");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";

const FILE_PATH = "data/admin-settings.json";

const DEFAULT_SETTINGS = {
  litePrice: 3500,
  proPrice: 5500,
  creatorPrice: 10500,
  supportUrl: "",
  statusReward: 1750,
  withdrawalsEnabled: true,
  statusWalletEnabled: true,
  salesWalletEnabled: false
};

function githubRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    if (!OWNER || !REPO || !TOKEN) {
      return reject(new Error("GitHub storage is not configured"));
    }

    const payload = body ? JSON.stringify(body) : null;

    const request = https.request({
      hostname: "api.github.com",
      path,
      method,
      headers: {
        "User-Agent": "STATUSMINT",
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(payload ? {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
        } : {})
      }
    }, response => {
      let data = "";
      response.on("data", chunk => data += chunk);
      response.on("end", () => {
        let parsed = {};
        try {
          parsed = data ? JSON.parse(data) : {};
        } catch {}

        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(parsed);
        } else {
          const error = new Error(parsed.message || "GitHub request failed");
          error.statusCode = response.statusCode;
          reject(error);
        }
      });
    });

    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function readSettings() {
  try {
    const file = await githubRequest(
      "GET",
      `/repos/${OWNER}/${REPO}/contents/${FILE_PATH}?ref=${encodeURIComponent(BRANCH)}`
    );

    const content = Buffer.from(file.content || "", "base64").toString("utf8");

    return {
      settings: {
        ...DEFAULT_SETTINGS,
        ...JSON.parse(content)
      },
      sha: file.sha
    };
  } catch (error) {
    if (error.statusCode === 404) {
      return { settings: { ...DEFAULT_SETTINGS }, sha: null };
    }
    throw error;
  }
}

async function saveSettings(settings, sha) {
  const content = Buffer.from(
    JSON.stringify(settings, null, 2)
  ).toString("base64");

  return githubRequest(
    "PUT",
    `/repos/${OWNER}/${REPO}/contents/${FILE_PATH}`,
    {
      message: "Update STATUSMINT admin settings",
      content,
      branch: BRANCH,
      ...(sha ? { sha } : {})
    }
  );
}

function cleanSettings(input) {
  const result = { ...DEFAULT_SETTINGS };

  for (const key of ["litePrice", "proPrice", "creatorPrice", "statusReward"]) {
    if (input[key] !== undefined) {
      const value = Number(input[key]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`Invalid ${key}`);
      }
      result[key] = value;
    }
  }

  if (input.supportUrl !== undefined) {
    const url = String(input.supportUrl).trim();

    if (url && !/^https?:\/\/.+/i.test(url)) {
      throw new Error("Invalid support URL");
    }

    result.supportUrl = url;
  }

  for (const key of [
    "withdrawalsEnabled",
    "statusWalletEnabled",
    "salesWalletEnabled"
  ]) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "boolean") {
        throw new Error(`Invalid ${key}`);
      }
      result[key] = input[key];
    }
  }

  if (result.statusWalletEnabled && result.salesWalletEnabled) {
    throw new Error("Only one wallet can be enabled at a time");
  }

  return result;
}

async function getStats() {
  const { users } = await readUsers();

  const activatedUsers = users.filter(
    user => user && user.activated === true
  ).length;

  const referred = new Set();

  for (const user of users) {
    if (!Array.isArray(user.referrals)) continue;

    for (const referral of user.referrals) {
      if (
        referral &&
        referral.activated === true &&
        referral.username
      ) {
        referred.add(String(referral.username).toLowerCase());
      }
    }
  }

  return {
    activatedUsers,
    referredUsers: referred.size
  };
}

async function adminSettingsHandler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    if (req.method === "GET") {
      const [{ settings }, stats] = await Promise.all([
        readSettings(),
        getStats()
      ]);

      return res.status(200).json({
        success: true,
        settings,
        stats
      });
    }

    const body = req.body || {};

    if (body.action !== "save" || !body.settings) {
      return res.status(400).json({
        success: false,
        message: "Invalid settings request"
      });
    }

    const settings = cleanSettings(body.settings);

    for (let attempt = 1; attempt <= 3; attempt++) {
      const current = await readSettings();

      try {
        await saveSettings(settings, current.sha);

        return res.status(200).json({
          success: true,
          settings
        });
      } catch (error) {
        if (
          attempt === 3 ||
          ![409, 422].includes(error.statusCode)
        ) {
          throw error;
        }
      }
    }

    throw new Error("Unable to save settings");
  } catch (error) {
    console.error("STATUSMINT admin settings error:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Unable to process admin settings"
    });
  }
}

module.exports = adminSettingsHandler;
module.exports.readSettings = readSettings;
