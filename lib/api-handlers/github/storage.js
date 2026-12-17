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

      response.on("data", chunk => {
        result += chunk;
      });

      response.on("end", () => {
        let data;

        try {
          data = result ? JSON.parse(result) : {};
        } catch {
          return reject(new Error("Invalid GitHub response"));
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          return reject(new Error(
            data.message || `GitHub request failed: ${response.statusCode}`
          ));
        }

        resolve(data);
      });
    });

    request.on("error", reject);

    if (payload) request.write(payload);
    request.end();
  });
}

async function saveUser(user) {
  if (!OWNER || !REPO || !TOKEN) {
    throw new Error("GitHub storage environment variables are missing");
  }

  const apiPath =
    `/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}` +
    `/contents/${FILE_PATH}`;

  let users = [];
  let sha = null;

  try {
    const existing = await githubRequest("GET", apiPath);

    sha = existing.sha;

    const decoded = Buffer.from(
      existing.content.replace(/\n/g, ""),
      "base64"
    ).toString("utf8");

    users = JSON.parse(decoded);

    if (!Array.isArray(users)) {
      throw new Error("users.json must contain an array");
    }
  } catch (error) {
    if (!String(error.message).includes("Not Found")) {
      throw error;
    }
  }

  const alreadySaved = users.some(
    item => item.paymentReference === user.paymentReference
  );

  if (alreadySaved) {
    return {
      saved: true,
      alreadyExists: true
    };
  }

  users.push(user);

  const content = Buffer.from(
    JSON.stringify(users, null, 2)
  ).toString("base64");

  const update = {
    message: `Record STATUSMINT payment ${user.paymentReference}`,
    content
  };

  if (sha) update.sha = sha;

  await githubRequest("PUT", apiPath, update);

  return {
    saved: true,
    alreadyExists: false
  };
}

module.exports = { saveUser };
