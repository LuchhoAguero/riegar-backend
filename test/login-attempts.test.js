const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createLoginAttempts } = require("../src/services/login-attempts");

test("five failures within the window pause only that account for five minutes", () => {
  let time = 0;
  const attempts = createLoginAttempts({ now: () => time });
  for (let failure = 0; failure < 5; failure++) {
    time += 60_000;
    attempts.reserve("first").finish("failure");
  }

  assert.equal(attempts.reserve("first").retryAfter, 300);
  attempts.reserve("second").finish("success");
  time += 299_001;
  assert.equal(attempts.reserve("first").retryAfter, 1);
  time += 999;
  attempts.reserve("first").finish("success");
});

test("a successful login and an expired observation window clear earlier failures", () => {
  let time = 0;
  const attempts = createLoginAttempts({ now: () => time });
  for (let failure = 0; failure < 4; failure++) attempts.reserve("user").finish("failure");
  attempts.reserve("user").finish("success");
  for (let failure = 0; failure < 4; failure++) attempts.reserve("user").finish("failure");
  time += 15 * 60_000;
  for (let failure = 0; failure < 5; failure++) attempts.reserve("user").finish("failure");
  assert.equal(attempts.reserve("user").retryAfter, 300);
});

test("pending attempts reserve slots and infrastructure errors release them", () => {
  const attempts = createLoginAttempts({ now: () => 0 });
  const pending = Array.from({ length: 5 }, () => attempts.reserve("user"));
  assert.equal(attempts.reserve("user").retryAfter, 1);

  pending.pop().finish();
  attempts.reserve("user").finish("failure");
  assert.equal(attempts.reserve("user").retryAfter, 1);
  for (const attempt of pending) attempt.finish("failure");
  assert.equal(attempts.reserve("user").retryAfter, 300);
});

test("the memory limit recovers expired entries and retains active counters", () => {
  let time = 0;
  const attempts = createLoginAttempts({ now: () => time, capacity: 1 });
  for (let failure = 0; failure < 5; failure++) attempts.reserve("user").finish("failure");
  assert.equal(attempts.reserve("another").retryAfter, 60);
  assert.equal(attempts.reserve("user").retryAfter, 300);
  time += 5 * 60_000;
  attempts.reserve("another").finish("success");
});
