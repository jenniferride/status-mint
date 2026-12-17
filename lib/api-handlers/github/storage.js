
const https = require("https");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const FILE_PATH = "data/users.json";

function githubRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;

    const request = https.request({
      hostname: "api.github.com",
      path,
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "STATUSMINT",
        ...(payload && {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
        })
      }
    }, response => {
      let result = "";

      response.on("data", chunk => result += chunk);

      response.on("end", () => {
        let data;

        try {
          data = result ? JSON.parse(result) : {};
        } catch {
          return reject(new Error("Invalid GitHub response"));
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(
            data.message || `GitHub request failed: ${response.statusCode}`
          );
          error.statusCode = response.statusCode;
          return reject(error);
        }

        resolve(data);
      });
    });

    request.on("error", reject);

    if (payload) request.write(payload);
    request.end();
  });
}

function validateEnvironment() {
  if (!OWNER || !REPO || !TOKEN) {
    throw new Error("GitHub storage environment variables are missing");
  }
}

function getApiPath() {
  return (
    `/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}` +
    `/contents/${FILE_PATH}`
  );
}

async function readUsers() {
  validateEnvironment();

  try {
    const file = await githubRequest("GET", getApiPath());

    const decoded = Buffer.from(
      file.content.replace(/\n/g, ""),
      "base64"
    ).toString("utf8");

    const users = JSON.parse(decoded);

    if (!Array.isArray(users)) {
      throw new Error("users.json must contain an array");
    }

    return {
      users,
      sha: file.sha
    };
  } catch (error) {
    if (error.statusCode === 404) {
      return {
        users: [],
        sha: null
      };
    }

    throw error;
  }
}

async function writeUsers(users, sha, message) {
  const content = Buffer.from(
    JSON.stringify(users, null, 2)
  ).toString("base64");

  const update = {
    message,
    content
  };

  if (sha) update.sha = sha;

  return githubRequest("PUT", getApiPath(), update);
}

function normalizeUsername(username) {
  return String(username || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
}

async function findUserByUsername(username) {
  const normalized = normalizeUsername(username);

  if (!/^[a-z0-9_]{3,20}$/.test(normalized)) {
    return null;
  }

  const { users } = await readUsers();

  return users.find(user =>
    normalizeUsername(user.username) === normalized &&
    user.activated === true
  ) || null;
}

async function saveUser(user) {
  const { users, sha } = await readUsers();

  const existing = users.find(
    item => item.paymentReference === user.paymentReference
  );

  if (existing) {
    return {
      saved: true,
      alreadyExists: true,
      user: existing
    };
  }

  users.push(user);

  await writeUsers(
    users,
    sha,
    `Record STATUSMINT payment ${user.paymentReference}`
  );

  return {
    saved: true,
    alreadyExists: false,
    user
  };
}

/*
 * Saves an activated account and credits its referrer.
 * The payment reference is the idempotency key.
 */
async function saveActivatedUser(user, referrerUsername) {
  const { users, sha } = await readUsers();

  const existingPayment = users.find(
    item => item.paymentReference === user.paymentReference
  );

  if (existingPayment) {
    return {
      saved: true,
      alreadyExists: true,
      user: existingPayment,
      referralCredited: false
    };
  }

  const normalizedReferrer = normalizeUsername(referrerUsername);

  let referrer = null;
  let commission = 0;

  if (normalizedReferrer) {
    if (!/^[a-z0-9_]{3,20}$/.test(normalizedReferrer)) {
      throw new Error("Invalid referral username");
    }

    referrer = users.find(item =>
      normalizeUsername(item.username) === normalizedReferrer &&
      item.activated === true
    );

    if (!referrer) {
      throw new Error("Referral account was not found or is not activated");
    }

    if (referrer.id === user.id) {
      throw new Error("You cannot refer your own account");
    }

    commission = Math.round(Number(user.amount) * 0.55 * 100) / 100;

    referrer.referralEarnings =
      Number(referrer.referralEarnings || 0) + commission;

    referrer.activatedFriends =
      Number(referrer.activatedFriends || 0) + 1;

    referrer.referrals = Array.isArray(referrer.referrals)
      ? referrer.referrals
      : [];

    referrer.referrals.push({
      userId: user.id,
      username: user.username || "",
      email: user.email,
      plan: user.plan,
      amount: Number(user.amount),
      commission,
      paymentReference: user.paymentReference,
      activatedAt: user.activatedAt
    });

    user.referredBy = referrer.username;
    user.referralCommission = commission;
  }

  users.push(user);

  await writeUsers(
    users,
    sha,
    `Activate STATUSMINT account ${user.paymentReference}`
  );

  return {
    saved: true,
    alreadyExists: false,
    user,
    referralCredited: !!referrer,
    commission
  };
}

module.exports = {
  saveUser,
  findUserByUsername,
  saveActivatedUser
};
