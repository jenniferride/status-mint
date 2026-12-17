
const https = require("https");

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const TOKEN = process.env.GITHUB_TOKEN;
const FILE_PATH = "data/users.json";

function githubRequest(path) {
  return new Promise((resolve, reject) => {
    https.get({
      hostname: "api.github.com",
      path,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "STATUSMINT"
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
          if (response.statusCode === 404) {
            return resolve(null);
          }

          return reject(new Error(
            data.message || `GitHub request failed: ${response.statusCode}`
          ));
        }

        resolve(data);
      });
    }).on("error", reject);
  });
}

async function findUserByUsername(username) {
  if (!OWNER || !REPO || !TOKEN) {
    throw new Error("GitHub storage environment variables are missing");
  }

  const normalized = String(username || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(normalized)) {
    return null;
  }

  const path =
    `/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}` +
    `/contents/${FILE_PATH}`;

  const file = await githubRequest(path);

  if (!file || !file.content) {
    return null;
  }

  const decoded = Buffer.from(
    file.content.replace(/\n/g, ""),
    "base64"
  ).toString("utf8");

  const users = JSON.parse(decoded);

  if (!Array.isArray(users)) {
    throw new Error("users.json must contain an array");
  }

  return users.find(user =>
    String(user.username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase() === normalized &&
    user.activated === true
  ) || null;
}

module.exports = { findUserByUsername };
