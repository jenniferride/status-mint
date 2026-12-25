
// lib/api-handlers/withdrawals.js

const crypto = require("crypto");
const https = require("https");
const { readUsers } = require("./github/storage");

const SECRET = process.env.SESSION_SECRET;
const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";

const WITHDRAWALS_PATH = "data/withdrawals.json";
const USERS_PATH = "data/users.json";
const MAX_ATTEMPTS = 3;
const MIN_WITHDRAWAL = 50000;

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
        } catch {
          return reject(new Error("Invalid GitHub response"));
        }

        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(parsed);
          return;
        }

        const error = new Error(
          parsed.message || "GitHub request failed"
        );

        error.statusCode = response.statusCode;
        reject(error);
      });
    });

    request.on("error", reject);

    if (payload) request.write(payload);
    request.end();
  });
}

function filePath(path) {
  return (
    `/repos/${encodeURIComponent(OWNER)}` +
    `/${encodeURIComponent(REPO)}` +
    `/contents/${path}`
  );
}

async function readRequests() {
  try {
    const file = await githubRequest(
      "GET",
      `${filePath(WITHDRAWALS_PATH)}?ref=${encodeURIComponent(BRANCH)}`
    );

    const content = Buffer.from(
      file.content || "",
      "base64"
    ).toString("utf8");

    return {
      requests: JSON.parse(content),
      sha: file.sha
    };
  } catch (error) {
    if (error.statusCode === 404) {
      return { requests: [], sha: null };
    }

    throw error;
  }
}

async function writeRequests(requests, sha, message) {
  const content = Buffer.from(
    JSON.stringify(requests, null, 2)
  ).toString("base64");

  return githubRequest(
    "PUT",
    filePath(WITHDRAWALS_PATH),
    {
      message,
      content,
      branch: BRANCH,
      ...(sha ? { sha } : {})
    }
  );
}

async function writeUsers(users, sha, message) {
  const content = Buffer.from(
    JSON.stringify(users, null, 2)
  ).toString("base64");

  return githubRequest(
    "PUT",
    filePath(USERS_PATH),
    {
      message,
      content,
      branch: BRANCH,
      ...(sha ? { sha } : {})
    }
  );
}

function authenticate(req) {
  if (!SECRET) {
    throw new Error("Session service is not configured");
  }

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
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString()
    );

    if (
      !payload.sub ||
      !payload.exp ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

function cleanText(value, maxLength = 200) {
  return String(value || "").trim().slice(0, maxLength);
}

function validAmount(value) {
  const amount = Number(value);

  return (
    Number.isSafeInteger(amount) &&
    amount >= MIN_WITHDRAWAL &&
    amount <= 100000000
  );
}

function isActivatedReferral(item) {
  return item && (
    item.activated === true ||
    item.active === true ||
    item.status === "active"
  );
}

function getSalesBalance(user) {
  const referrals = Array.isArray(user.referrals)
    ? user.referrals
    : [];

  const totalCommissions = referrals
    .filter(isActivatedReferral)
    .reduce((sum, item) => {
      const commission = Number(item.commission) || 0;
      return sum + Math.max(0, commission);
    }, 0);

  const transactions = Array.isArray(user.withdrawalTransactions)
    ? user.withdrawalTransactions
    : [];

  const deducted = transactions
    .filter(item =>
      item.wallet === "Sales Wallet" &&
      ["Pending", "Approved"].includes(item.status)
    )
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  return Math.max(0, totalCommissions - deducted);
}

function getStatusBalance(user) {
  return Math.max(0, Number(user.totalBalance) || 0);
}

async function updateUserWithRetry(userId, update, message) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { users, sha } = await readUsers();

    const index = users.findIndex(item =>
      item.id === userId &&
      item.activated === true
    );

    if (index === -1) {
      const error = new Error("Account not found");
      error.statusCode = 404;
      throw error;
    }

    const user = users[index];

    if (!Array.isArray(user.withdrawalTransactions)) {
      user.withdrawalTransactions = [];
    }

    const result = await update(user);

    try {
      await writeUsers(users, sha, message);
      return result;
    } catch (error) {
      if (
        attempt === MAX_ATTEMPTS ||
        ![409, 422].includes(error.statusCode)
      ) {
        throw error;
      }
    }
  }

  throw new Error("Unable to update account balance");
}

async function createRequest(body, session) {
  const amount = Number(body.amount);
  const wallet = cleanText(body.wallet, 30);
  const bank = body.bankAccount || {};

  // Enforce minimum withdrawal on the server.
  // This check happens before any account balance is deducted.
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    const error = new Error("Enter a valid withdrawal amount");
    error.statusCode = 400;
    throw error;
  }

  if (amount < MIN_WITHDRAWAL) {
    const error = new Error(
      "Minimum withdrawal amount is ₦50,000"
    );
    error.statusCode = 400;
    throw error;
  }

  if (amount > 100000000) {
    const error = new Error("Withdrawal amount exceeds the allowed limit");
    error.statusCode = 400;
    throw error;
  }

  if (!validAmount(amount)) {
    const error = new Error("Invalid withdrawal amount");
    error.statusCode = 400;
    throw error;
  }

  if (!["Status Wallet", "Sales Wallet"].includes(wallet)) {
    throw new Error("Invalid wallet");
  }

  const bankAccount = {
    number: cleanText(bank.number, 30),
    name: cleanText(bank.name, 100),
    bank: cleanText(bank.bank, 100)
  };

  if (
    !/^\d{10,20}$/.test(bankAccount.number) ||
    bankAccount.name.length < 3 ||
    !bankAccount.bank
  ) {
    throw new Error("Invalid bank account details");
  }

  const requestId =
    "SMW-" + Date.now() + "-" +
    crypto.randomBytes(5).toString("hex");

  let savedUser = false;

  const request = await updateUserWithRetry(
    session.sub,
    user => {
      const existing = user.withdrawalTransactions.find(
        item => item.withdrawalId === requestId
      );

      if (existing) {
        throw new Error("Duplicate withdrawal request");
      }

      const available = wallet === "Status Wallet"
        ? getStatusBalance(user)
        : getSalesBalance(user);

      if (amount > available) {
        const error = new Error("Insufficient wallet balance");
        error.statusCode = 400;
        throw error;
      }

      if (wallet === "Status Wallet") {
        user.totalBalance = available - amount;
      }

      user.withdrawalTransactions.push({
        withdrawalId: requestId,
        wallet,
        amount,
        status: "Pending",
        createdAt: new Date().toISOString()
      });

      savedUser = true;

      return {
        id: requestId,
        userId: user.id,
        username: cleanText(user.username, 60),
        fullName: cleanText(user.fullName, 100),
        email: cleanText(user.email, 150),
        amount,
        wallet,
        status: "Pending",
        bankAccount,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    },
    `Deduct ${wallet} balance for withdrawal ${requestId}`
  );

  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const current = await readRequests();

      try {
        await writeRequests(
          [request, ...current.requests],
          current.sha,
          `Create STATUSMINT withdrawal ${request.id}`
        );

        return request;
      } catch (error) {
        if (
          attempt === MAX_ATTEMPTS ||
          ![409, 422].includes(error.statusCode)
        ) {
          throw error;
        }
      }
    }

    throw new Error("Unable to save withdrawal request");
  } catch (error) {
    // Compensate if the request could not be saved.
    if (savedUser) {
      await updateUserWithRetry(
        session.sub,
        user => {
          const transaction = user.withdrawalTransactions.find(
            item => item.withdrawalId === requestId
          );

          if (transaction && transaction.status === "Pending") {
            if (transaction.wallet === "Status Wallet") {
              user.totalBalance =
                getStatusBalance(user) + Number(transaction.amount);
            }

            transaction.status = "Rejected";
            transaction.refundedAt = new Date().toISOString();
          }
        },
        `Refund failed withdrawal creation ${requestId}`
      );
    }

    throw error;
  }
}

async function updateRequest(id, action) {
  if (!id || !["approve", "reject"].includes(action)) {
    throw new Error("Invalid withdrawal action");
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const current = await readRequests();

    const index = current.requests.findIndex(
      item => item.id === id
    );

    if (index === -1) {
      const error = new Error("Withdrawal request not found");
      error.statusCode = 404;
      throw error;
    }

    const request = current.requests[index];

    if (request.status !== "Pending") {
      const error = new Error(
        "This request has already been processed"
      );
      error.statusCode = 409;
      throw error;
    }

    if (action === "reject") {
      await updateUserWithRetry(
        request.userId,
        user => {
          const transaction = user.withdrawalTransactions.find(
            item => item.withdrawalId === id
          );

          if (!transaction) {
            const error = new Error(
              "Withdrawal deduction record not found"
            );
            error.statusCode = 409;
            throw error;
          }

          if (transaction.status === "Rejected") {
            return;
          }

          if (transaction.status !== "Pending") {
            const error = new Error(
              "Withdrawal has already been processed"
            );
            error.statusCode = 409;
            throw error;
          }

          if (transaction.wallet === "Status Wallet") {
            user.totalBalance =
              getStatusBalance(user) + Number(transaction.amount);
          }

          transaction.status = "Rejected";
          transaction.refundedAt = new Date().toISOString();
        },
        `Refund rejected withdrawal ${id}`
      );
    } else {
      await updateUserWithRetry(
        request.userId,
        user => {
          const transaction = user.withdrawalTransactions.find(
            item => item.withdrawalId === id
          );

          if (!transaction || transaction.status !== "Pending") {
            const error = new Error(
              "Withdrawal deduction record not found or already processed"
            );
            error.statusCode = 409;
            throw error;
          }

          transaction.status = "Approved";
          transaction.approvedAt = new Date().toISOString();
        },
        `Approve withdrawal ${id}`
      );
    }

    const updated = {
      ...request,
      status: action === "approve" ? "Approved" : "Rejected",
      updatedAt: new Date().toISOString()
    };

    const requests = [...current.requests];
    requests[index] = updated;

    try {
      await writeRequests(
        requests,
        current.sha,
        `${action === "approve" ? "Approve" : "Reject"} STATUSMINT withdrawal ${id}`
      );

      return updated;
    } catch (error) {
      if (
        attempt === MAX_ATTEMPTS ||
        ![409, 422].includes(error.statusCode)
      ) {
        throw error;
      }
    }
  }

  throw new Error("Unable to update withdrawal request");
}

module.exports = async (req, res) => {
  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    if (req.method === "GET") {
      const { requests } = await readRequests();

      return res.status(200).json({
        success: true,
        requests
      });
    }

    const body = req.body || {};

    if (body.action === "create") {
      const session = authenticate(req);

      if (!session) {
        return res.status(401).json({
          success: false,
          message: "Please log in again"
        });
      }

      const request = await createRequest(body, session);

      return res.status(201).json({
        success: true,
        request
      });
    }

    if (
      body.action === "approve" ||
      body.action === "reject"
    ) {
      const request = await updateRequest(body.id, body.action);

      return res.status(200).json({
        success: true,
        request
      });
    }

    return res.status(400).json({
      success: false,
      message: "Invalid withdrawal action"
    });

  } catch (error) {
    console.error("STATUSMINT withdrawals error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Unable to process withdrawal request"
    });
  }
};
