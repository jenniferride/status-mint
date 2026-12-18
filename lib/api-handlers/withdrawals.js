const https = require("https");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const BRANCH = process.env.GITHUB_BRANCH || "main";

const FILE_PATH = "data/withdrawals.json";
const MAX_ATTEMPTS = 3;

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

async function readRequests() {
  try {
    const file = await githubRequest(
      "GET",
      `/repos/${OWNER}/${REPO}/contents/${FILE_PATH}?ref=${encodeURIComponent(BRANCH)}`
    );

    const content = Buffer.from(file.content || "", "base64").toString("utf8");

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
    `/repos/${OWNER}/${REPO}/contents/${FILE_PATH}`,
    {
      message,
      content,
      branch: BRANCH,
      ...(sha ? { sha } : {})
    }
  );
}

function cleanText(value, maxLength = 200) {
  return String(value || "").trim().slice(0, maxLength);
}

function validAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 && amount <= 100000000;
}

async function createRequest(body) {
  const amount = Number(body.amount);
  const wallet = cleanText(body.wallet, 30);
  const bank = body.bankAccount || {};

  if (!validAmount(amount)) {
    throw new Error("Invalid withdrawal amount");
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

  const request = {
    id: "SMW-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
    userId: cleanText(body.userId, 150),
    username: cleanText(body.username, 60),
    fullName: cleanText(body.fullName, 100),
    email: cleanText(body.email, 150),
    amount,
    wallet,
    status: "Pending",
    bankAccount,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const current = await readRequests();

    if (current.requests.some(item => item.id === request.id)) {
      return request;
    }

    try {
      await writeRequests(
        [request, ...current.requests],
        current.sha,
        `Create STATUSMINT withdrawal ${request.id}`
      );

      return request;
    } catch (error) {
      if (attempt === MAX_ATTEMPTS || ![409, 422].includes(error.statusCode)) {
        throw error;
      }
    }
  }

  throw new Error("Unable to create withdrawal request");
}

async function updateRequest(id, action) {
  if (!id || !["approve", "reject"].includes(action)) {
    throw new Error("Invalid withdrawal action");
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const current = await readRequests();
    const index = current.requests.findIndex(item => item.id === id);

    if (index === -1) {
      const error = new Error("Withdrawal request not found");
      error.statusCode = 404;
      throw error;
    }

    const request = current.requests[index];

    if (request.status !== "Pending") {
      const error = new Error("This request has already been processed");
      error.statusCode = 409;
      throw error;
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
      if (attempt === MAX_ATTEMPTS || ![409, 422].includes(error.statusCode)) {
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
      const request = await createRequest(body);

      return res.status(201).json({
        success: true,
        request
      });
    }

    if (body.action === "approve" || body.action === "reject") {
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
