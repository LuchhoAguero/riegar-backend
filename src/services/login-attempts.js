const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const PAUSE_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

function createLoginAttempts({ now = Date.now, capacity = 5000 } = {}) {
  const accounts = new Map();
  let nextSweep = 0;

  function reserve(account) {
    const time = now();

    if (time >= nextSweep) {
      nextSweep = time + SWEEP_INTERVAL_MS;
      for (const [key, entry] of accounts) {
        if (entry.pending === 0 && entry.expiresAt <= time) accounts.delete(key);
      }
    }

    let entry = accounts.get(account);
    if (!entry) {
      if (accounts.size >= capacity) return { retryAfter: Math.ceil((nextSweep - time) / 1000) };
      entry = { failures: 0, pending: 0, expiresAt: 0 };
      accounts.set(account, entry);
    }

    if (entry.expiresAt <= time) entry.failures = 0;
    if (entry.failures >= MAX_FAILURES) {
      return { retryAfter: Math.ceil((entry.expiresAt - time) / 1000) };
    }
    if (entry.failures + entry.pending >= MAX_FAILURES) return { retryAfter: 1 };

    entry.pending++;
    return {
      finish(outcome) {
        entry.pending--;
        const finishedAt = now();

        if (outcome === "success" || entry.expiresAt <= finishedAt) {
          entry.failures = 0;
          entry.expiresAt = 0;
        }
        if (outcome === "failure") {
          entry.failures++;
          if (entry.failures === 1) entry.expiresAt = finishedAt + FAILURE_WINDOW_MS;
          if (entry.failures === MAX_FAILURES) entry.expiresAt = finishedAt + PAUSE_MS;
        }
        if (entry.failures === 0 && entry.pending === 0) accounts.delete(account);
      },
    };
  }

  return { reserve };
}

module.exports = { createLoginAttempts };
