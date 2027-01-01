
const https = require("https");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";

const FILE_PATH = "data/users.json";
const COMMISSION_RATE = 0.55;
const MAX_WRITE_ATTEMPTS = 3;

function githubRequest(method, path, body, accept = "application/vnd.github+json") {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;

    const request = https.request({
      hostname: "api.github.com",
      path,
      method,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "STATUSMINT",
        ...(payload ? {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
        } : {})
      }
    }, response => {
      let result = "";

      response.on("data", chunk => result += chunk);

      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          let message = `GitHub request failed (${response.statusCode})`;

          try {
            const data = JSON.parse(result);
            message = data.message || message;
          } catch {}

          const error = new Error(message);
          error.statusCode = response.statusCode;
          return reject(error);
        }

        resolve(result);
      });
    });

    request.on("error", reject);

    if (payload) request.write(payload);
    request.end();
  });
}

function ensureConfiguration() {
  if (!OWNER || !REPO || !TOKEN) {
    throw new Error("GitHub storage environment variables are missing");
  }
}

function contentsUrl() {
  return `/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}/contents/${FILE_PATH}`;
}

async function readUsers() {
  ensureConfiguration();

  const result = await githubRequest(
    "GET",
    `${contentsUrl()}?ref=${encodeURIComponent(BRANCH)}`
  ).then(response => JSON.parse(response));

  let content = "";

  if (result.encoding === "base64" && result.content) {
    content = Buffer.from(result.content, "base64").toString("utf8");
  }

  // GitHub may omit content for files larger than 1 MB.
  // Retrieve the complete raw file instead of treating it as empty.
  if (!content && Number(result.size || 0) > 0) {
    content = await githubRequest(
      "GET",
      `${contentsUrl()}?ref=${encodeURIComponent(BRANCH)}`,
      null,
      "application/vnd.github.raw+json"
    );
  }

  // Never mistake an unreadable existing file for an empty database.
  if (!content.trim()) {
    throw new Error(
      "Users database is empty or could not be retrieved. Write operation blocked."
    );
  }

  let users;

  try {
    users = JSON.parse(content);
  } catch {
    throw new Error(
      "Users database contains invalid JSON. Write operation blocked."
    );
  }

  if (!Array.isArray(users)) {
    throw new Error(
      "GitHub users file must contain a JSON array. Write operation blocked."
    );
  }

  return {
    users,
    sha: result.sha
  };
}

async function writeUsers(users, sha, message) {
  ensureConfiguration();

  if (!Array.isArray(users)) {
    throw new Error("Invalid users database. Write operation blocked.");
  }

  if (!sha) {
    throw new Error(
      "Missing GitHub file SHA. Refusing to overwrite users database."
    );
  }

  const body = {
    message,
    content: Buffer.from(JSON.stringify(users, null, 2)).toString("base64"),
    branch: BRANCH,
    sha
  };

  return githubRequest(
    "PUT",
    contentsUrl(),
    body
  ).then(response => JSON.parse(response));
}

function normalizeUsername(value) {
  return String(value || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
}

function findUserByUsername(users, username) {
  const normalized = normalizeUsername(username);

  if (!normalized) return null;

  return users.find(user =>
    user &&
    user.activated === true &&
    normalizeUsername(user.username) === normalized
  ) || null;
}

function getLagosDate(value) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(value));
}

function getReferralStats(user) {
  const referrals = Array.isArray(user.referrals) ? user.referrals : [];

  const activated = referrals.filter(referral =>
    referral && (
      referral.activated === true ||
      referral.active === true ||
      referral.status === "active"
    )
  );

  const today = getLagosDate(new Date());

  const todayEarnings = activated.reduce((total, referral) => {
    if (!referral.activatedAt) return total;

    return getLagosDate(referral.activatedAt) === today
      ? total + Number(referral.commission || 0)
      : total;
  }, 0);

  const totalEarnings = activated.reduce(
    (total, referral) => total + Number(referral.commission || 0),
    0
  );

  return {
    activatedFriends: activated.length,
    friendsJoined: activated.length,
    qualified: activated.length,
    pending: 0,
    totalEarnings,
    todayEarnings,
    referrals
  };
}

function synchronizeReferralBalance(referrer) {
  const stats = getReferralStats(referrer);

  referrer.salesBalance = stats.totalEarnings;
  referrer.referralEarnings = stats.totalEarnings;
  referrer.referralStats = stats;

  return stats;
}

function attachReferral(referrer, activatedUser) {
  if (!Array.isArray(referrer.referrals)) {
    referrer.referrals = [];
  }

  const existing = referrer.referrals.find(referral =>
    referral &&
    referral.paymentReference === activatedUser.paymentReference
  );

  if (existing) {
    synchronizeReferralBalance(referrer);

    return {
      credited: false,
      commission: Number(existing.commission || 0)
    };
  }

  const commission = Math.round(
    Number(activatedUser.amount || 0) * COMMISSION_RATE * 100
  ) / 100;

  referrer.referrals.push({
    username: activatedUser.username,
    email: activatedUser.email,
    plan: activatedUser.plan,
    amount: Number(activatedUser.amount || 0),
    commission,
    paymentReference: activatedUser.paymentReference,
    activated: true,
    active: true,
    status: "active",
    activatedAt: activatedUser.activatedAt
  });

  synchronizeReferralBalance(referrer);

  return { credited: true, commission };
}

async function saveUser(user) {
  if (!user || !user.paymentReference) {
    throw new Error("A valid payment reference is required");
  }

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const { users, sha } = await readUsers();

    const existing = users.find(
      item => item.paymentReference === user.paymentReference
    );

    if (existing) return existing;

    users.push(user);

    try {
      await writeUsers(
        users,
        sha,
        `Record STATUSMINT payment ${user.paymentReference}`
      );

      return user;
    } catch (error) {
      if (
        attempt === MAX_WRITE_ATTEMPTS ||
        ![409, 422].includes(error.statusCode)
      ) throw error;
    }
  }

  throw new Error("Unable to save activated user");
}

async function saveActivatedUser(user, referrerUsername) {
  if (!user || !user.paymentReference) {
    throw new Error("A valid activated user is required");
  }

  const normalizedUsername = normalizeUsername(user.username);

  if (!normalizedUsername) {
    throw new Error("Activated user username is missing");
  }

  const activatedUser = {
    ...user,
    username: String(user.username).trim().replace(/^@/, ""),
    activated: true
  };

  const normalizedReferrer = normalizeUsername(referrerUsername);

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const { users, sha } = await readUsers();

    let existing = users.find(
      item => item.paymentReference === activatedUser.paymentReference
    );

    if (existing) {
      const wasActivated = existing.activated === true;

      if (!wasActivated) {
        existing.activated = true;
      }

      const existingReferrer = normalizedReferrer
        ? findUserByUsername(users, normalizedReferrer)
        : null;

      let referralCredited = false;
      let commission = 0;
      let changed = !wasActivated;

      if (
        existingReferrer &&
        existingReferrer.id !== existing.id &&
        normalizeUsername(existingReferrer.username) !== normalizedUsername
      ) {
        const alreadyRecorded = Array.isArray(existingReferrer.referrals) &&
          existingReferrer.referrals.some(referral =>
            referral &&
            referral.paymentReference === activatedUser.paymentReference
          );

        if (!alreadyRecorded) {
          const credit = attachReferral(existingReferrer, existing);
          referralCredited = credit.credited;
          commission = credit.commission;
          changed = true;
        } else {
          const referral = existingReferrer.referrals.find(item =>
            item && item.paymentReference === activatedUser.paymentReference
          );

          commission = Number(referral.commission || 0);
          synchronizeReferralBalance(existingReferrer);
          changed = true;
        }
      }

      if (changed) {
        try {
          await writeUsers(
            users,
            sha,
            `Repair STATUSMINT referral ${activatedUser.paymentReference}`
          );
        } catch (error) {
          if (
            attempt === MAX_WRITE_ATTEMPTS ||
            ![409, 422].includes(error.statusCode)
          ) throw error;

          continue;
        }
      }

      return {
        user: existing,
        referralCredited,
        commission,
        referrer: existingReferrer
      };
    }

    const duplicateUsername = users.find(item =>
      item.activated === true &&
      normalizeUsername(item.username) === normalizedUsername
    );

    if (duplicateUsername) {
      throw new Error("This username is already attached to an activated account");
    }

    users.push(activatedUser);

    let referralCredited = false;
    let commission = 0;
    let referrer = null;

    if (
      normalizedReferrer &&
      normalizedReferrer !== normalizedUsername
    ) {
      referrer = findUserByUsername(users, normalizedReferrer);

      if (referrer && referrer.id !== activatedUser.id) {
        const credit = attachReferral(referrer, activatedUser);
        referralCredited = credit.credited;
        commission = credit.commission;
      }
    }

    try {
      await writeUsers(
        users,
        sha,
        `Activate STATUSMINT account ${activatedUser.username}`
      );

      return {
        user: activatedUser,
        referralCredited,
        commission,
        referrer
      };
    } catch (error) {
      if (
        attempt === MAX_WRITE_ATTEMPTS ||
        ![409, 422].includes(error.statusCode)
      ) throw error;
    }
  }

  throw new Error("Unable to save activation and referral");
}

module.exports = {
  saveUser,
  saveActivatedUser,
  readUsers,
  findUserByUsername
};
