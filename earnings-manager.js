
(() => {
  "use strict";

  if (window.StatusMintEarningsManager) return;
  window.StatusMintEarningsManager = true;

  const API = "/api/earnings";

  const KEY = {
    total: "statusmint_total_balance_v1",
    session: "statusmint_session_v1",
    pending: "statusmint_earnings_pending_v1",
    loginSync: "statusmint_login_balance_sync_v1",
    loginSyncDone: "statusmint_login_balance_sync_done_v1"
  };

  const REWARD = 1750;

  const today = () => new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());

  function getToken() {
    try {
      const value = JSON.parse(
        localStorage.getItem(KEY.session) || "null"
      );

      return typeof value === "string"
        ? value
        : value?.token || "";
    } catch {
      return localStorage.getItem(KEY.session) || "";
    }
  }

  function getBalance() {
    return Math.max(
      0,
      Number(localStorage.getItem(KEY.total)) || 0
    );
  }

  function saveBalance(value) {
    const balance = Math.max(0, Number(value) || 0);

    localStorage.setItem(KEY.total, String(balance));

    window.dispatchEvent(new CustomEvent(
      "statusmint:balance-updated",
      {
        detail: {
          balance,
          source: "earnings-manager"
        }
      }
    ));

    window.dispatchEvent(new CustomEvent(
      "statusmint:earnings-updated",
      {
        detail: {
          balance,
          source: "earnings-manager"
        }
      }
    ));
  }

  function getPending() {
    try {
      return JSON.parse(
        localStorage.getItem(KEY.pending) || "{}"
      );
    } catch {
      return {};
    }
  }

  function savePending(value) {
    localStorage.setItem(
      KEY.pending,
      JSON.stringify(value)
    );
  }

  async function apiRequest(method, body) {
    const token = getToken();

    if (!token) {
      throw new Error("Login session is missing");
    }

    const response = await fetch(API, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? {
          "Content-Type": "application/json"
        } : {})
      },
      ...(body ? {
        body: JSON.stringify(body)
      } : {})
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Earnings request failed"
      );
    }

    return result;
  }

  // Fetch the account balance after a genuine successful login.
  async function syncLoginBalance() {
    try {
      const result = await apiRequest("GET");
      const balance = Number(result.totalBalance);

      if (!Number.isFinite(balance) || balance < 0) {
        throw new Error("Invalid balance returned by server");
      }

      saveBalance(balance);
      return balance;

    } catch (error) {
      console.error(
        "STATUSMINT login balance sync:",
        error
      );

      return null;
    }
  }

  async function sendReward(item, transactionId) {
    const result = await apiRequest("POST", {
      action: "earn",
      amount: item.amount,
      brandId: item.brandId,
      transactionId
    });

    saveBalance(result.totalBalance);

    const pending = getPending();

    delete pending[transactionId];

    savePending(pending);
  }

  let rewardQueue = Promise.resolve();

  function queueReward(detail) {
    const amount = Number(detail?.amount || 0);
    const brandId = String(detail?.brandId || "");

    if (
      amount !== REWARD ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(brandId)
    ) {
      return;
    }

    const transactionId = `${today()}_${brandId}`;
    const pending = getPending();

    if (pending[transactionId]) return;

    pending[transactionId] = {
      amount: REWARD,
      brandId
    };

    savePending(pending);

    rewardQueue = rewardQueue.then(async () => {
      const currentPending = getPending();

      if (!currentPending[transactionId]) return;

      try {
        await sendReward(
          currentPending[transactionId],
          transactionId
        );
      } catch (error) {
        console.error(
          "STATUSMINT reward sync:",
          error
        );
      }
    });
  }

  async function retryPending() {
    const pending = getPending();
    const currentDay = today();

    for (const [transactionId, item] of Object.entries(pending)) {
      if (!transactionId.startsWith(`${currentDay}_`)) {
        continue;
      }

      try {
        await sendReward(item, transactionId);
      } catch (error) {
        console.error(
          "STATUSMINT pending reward:",
          error
        );

        break;
      }
    }
  }

  // LOGIN BALANCE SYNC
  // The flag is created by index.html only after successful login.
  // Consume it immediately so dashboard refreshes cannot repeat the GET.

  const loginRequested =
    localStorage.getItem(KEY.loginSync) === "1";

  if (loginRequested) {
    localStorage.removeItem(KEY.loginSync);

    const currentToken = getToken();
    const previousToken =
      localStorage.getItem(KEY.loginSyncDone) || "";

    if (currentToken) {
      // Record the login attempt before making the request.
      localStorage.setItem(
        KEY.loginSyncDone,
        currentToken
      );

      syncLoginBalance();
    }
  }

  // Reward events
  window.addEventListener(
    "statusmint:status-earned",
    event => {
      queueReward(event.detail || {});
    }
  );

  // Retry pending rewards without performing a balance GET.
  const pending = getPending();

  if (
    Object.keys(pending).some(id =>
      id.startsWith(`${today()}_`)
    )
  ) {
    rewardQueue = rewardQueue.then(retryPending);
  }

  window.StatusMintEarningsManagerAPI = {
    sync: () => retryPending(),
    syncLoginBalance,
    getBalance
  };
})();
