
(() => {
  "use strict";

  if (window.StatusMintEarningsManager) return;
  window.StatusMintEarningsManager = true;

  const API = "/api/earnings";

  const KEY = {
    total: "statusmint_total_balance_v1",
    token: "statusmint_session_v1",
    cacheDay: "statusmint_earnings_cache_day_v1",
    syncDay: "statusmint_earnings_sync_day_v1",
    pending: "statusmint_earnings_pending_v1"
  };

  const REWARD = 1750;
  const today = () =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos"
    }).format(new Date());

  const read = key => {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  };

  const token = () => {
    const value = read(KEY.token);
    return typeof value === "string" ? value : value?.token || "";
  };

  const getBalance = () =>
    Math.max(0, Number(localStorage.getItem(KEY.total)) || 0);

  const setBalance = value => {
    const balance = Math.max(0, Number(value) || 0);
    localStorage.setItem(KEY.total, String(balance));

    window.dispatchEvent(new CustomEvent(
      "statusmint:balance-updated",
      { detail: { balance, source: "earnings-manager" } }
    ));

    window.dispatchEvent(new CustomEvent(
      "statusmint:earnings-updated",
      { detail: { balance, source: "earnings-manager" } }
    ));
  };

  async function request(action, data = {}) {
    const response = await fetch(API, {
      method: action === "get" ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token()}`
      },
      ...(action === "get" ? {} : {
        body: JSON.stringify({ action, ...data })
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.message || "Earnings request failed");
    }

    return result;
  }

  async function syncOnceToday() {
    const currentDay = today();

    if (localStorage.getItem(KEY.syncDay) === currentDay) return;

    if (!token()) return;

    try {
      const result = await request("get");

      if (result.initialized) {
        setBalance(result.totalBalance);
      } else {
        // No backend record yet: the first earning request
        // will initialize the backend from the existing balance.
        localStorage.setItem(KEY.cacheDay, currentDay);
      }

      localStorage.setItem(KEY.syncDay, currentDay);
    } catch (error) {
      console.error("STATUSMINT earnings sync:", error);
    }
  }

  async function creditStatus(detail = {}) {
    const amount = Number(detail.amount || 0);
    const brandId = String(detail.brandId || "");

    if (amount !== REWARD || !brandId || !token()) return;

    const currentDay = today();
    const transactionId = `${currentDay}_${brandId}`;

    const pending = read(KEY.pending) || {};

    if (pending[transactionId]) return;

    // The status page has already increased the local balance.
    const currentBalance = getBalance();
    const previousBalance = Math.max(0, currentBalance - amount);

    pending[transactionId] = {
      amount,
      brandId,
      date: currentDay
    };

    localStorage.setItem(KEY.pending, JSON.stringify(pending));

    try {
      const result = await request("earn", {
        amount,
        brandId,
        transactionId,
        previousBalance
      });

      setBalance(result.totalBalance);

      delete pending[transactionId];
      localStorage.setItem(KEY.pending, JSON.stringify(pending));
    } catch (error) {
      // Keep the pending item for a later retry.
      console.error("STATUSMINT reward upload:", error);
    }
  }

  window.addEventListener("statusmint:status-earned", event => {
    creditStatus(event.detail || {});
  });

  // Retry failed earnings when the user returns.
  async function retryPending() {
    const pending = read(KEY.pending) || {};

    for (const [transactionId, item] of Object.entries(pending)) {
      if (item.date !== today()) continue;

      try {
        const result = await request("earn", {
          ...item,
          transactionId,
          previousBalance: getBalance() - Number(item.amount || 0)
        });

        setBalance(result.totalBalance);

        delete pending[transactionId];
        localStorage.setItem(KEY.pending, JSON.stringify(pending));
      } catch (error) {
        console.error("STATUSMINT pending reward:", error);
        break;
      }
    }
  }

  syncOnceToday().then(retryPending);

  window.StatusMintEarningsManagerAPI = {
    sync: syncOnceToday,
    getBalance
  };
})();
