const { test } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const { setTimeout: wait } = require("node:timers/promises");
const { createEmailVerificationRouter } = require("../src/routes/email-verification.routes");
const { createPasswordRecoveryRouter } = require("../src/routes/password-recovery.routes");
const { createAccountMailer, readRegistrationEmailConfig } = require("../src/services/registration-email.service");
const { digest } = require("../src/services/email-account-common");
const { newPasswordError } = require("../src/services/password-policy");
const { passwordSessionStamp, sessionMatchesPassword } = require("../src/services/auth-session.service");
const { auditRuntimeGrants } = require("../src/staging-runtime-grants");

const FORM = { nombre: "Riego Demo", email: "PRUEBA@example.test", password: "Riego948" };
const config = { apiKey: "fake-test-key", email: "remitente@example.test", origin: "https://riegar.example.test" };

function fakeDb() {
  const tables = { users: [], pending_registrations: [], password_resets: [] };
  const table = (name) => {
    const conditions = [];
    const matches = (row) => conditions.every((condition) => condition(row));
    const query = {
      where(field, operator, value) {
        if (typeof field === "object") conditions.push(row => Object.entries(field).every(([key, expected]) => row[key] === expected));
        else if (operator === ">") conditions.push(row => row[field] > value);
        else if (operator === "<=") conditions.push(row => row[field] <= value);
        else throw new Error("Unexpected test predicate");
        return query;
      },
      async first() { return tables[name].find(matches); },
      forUpdate() { return query; },
      clone() { return query; },
      async insert(row) {
        const key = name === "password_resets" ? "user_id" : "email";
        if (tables[name].some(existing => existing[key] === row[key])) {
          throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
        }
        tables[name].push({ ...row });
      },
      async update(data) {
        const rows = tables[name].filter(matches);
        rows.forEach(row => Object.assign(row, data));
        return rows.length;
      },
      async del() {
        const previous = tables[name].length;
        tables[name] = tables[name].filter(row => !matches(row));
        return previous - tables[name].length;
      },
    };
    return query;
  };
  table.transaction = callback => callback(table);
  return { table, tables };
}

async function dispatch(router, path, body) {
  const req = { url: path, method: "POST", body };
  return new Promise((resolve, reject) => {
    const res = {
      headers: {}, statusCode: 200,
      set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, headers: this.headers, body: payload }); },
    };
    router.handle(req, res, error => reject(error || new Error("Route missing")));
  });
}

test("the Brevo mailer sends branded account emails with a button and the same one-time link in plain text", async () => {
  let request;
  const mail = createAccountMailer(config, async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ messageId: "mock-id" }), { status: 201 });
  });
  await mail.sendRegistrationEmail("recipient@example.test", "f".repeat(64));
  const body = JSON.parse(request.options.body);
  assert.equal(request.url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(request.options.headers["api-key"], config.apiKey);
  assert.deepEqual(body.sender, { name: "RiegAR", email: config.email });
  assert.deepEqual(body.to, [{ email: "recipient@example.test" }]);
  const registrationButton = /<a href="([^"]+)"[^>]*>\s*Confirmar mi correo\s*<\/a>/.exec(body.htmlContent);
  assert.ok(registrationButton);
  const link = new URL(registrationButton[1]);
  assert.equal(link.origin, config.origin);
  assert.equal(link.pathname, "/verificar-correo");
  assert.equal(link.search, "");
  assert.equal(new URLSearchParams(link.hash.slice(1)).get("token"), "f".repeat(64));
  assert.ok(body.textContent.includes(`Confirmar mi correo:\n${link}`));
  assert.doesNotMatch(body.htmlContent, />\s*https?:\/\//);
  assert.ok(body.htmlContent.indexOf("<h1") < body.htmlContent.indexOf(registrationButton[0]));
  assert.ok(body.htmlContent.indexOf(registrationButton[0]) < body.htmlContent.indexOf("Tenés 30 minutos"));
  assert.deepEqual(body.tags, ["riegar-confirmacion"]);
  assert.equal(readRegistrationEmailConfig({}), null);
  assert.throws(() => readRegistrationEmailConfig({ RIEGAR_VERIFY_REGISTRATION_EMAIL: "true" }));
  await mail.sendPasswordReset("recipient@example.test", "e".repeat(64));
  const recovery = JSON.parse(request.options.body);
  const recoveryButton = /<a href="([^"]+)"[^>]*>\s*Cambiar mi contraseña\s*<\/a>/.exec(recovery.htmlContent);
  assert.ok(recoveryButton);
  const passwordLink = new URL(recoveryButton[1]);
  assert.equal(passwordLink.pathname, "/restablecer-contrasena");
  assert.equal(passwordLink.hash, `#token=${"e".repeat(64)}`);
  assert.ok(recovery.textContent.includes(`Cambiar mi contraseña:\n${passwordLink}`));
  assert.deepEqual(recovery.tags, ["riegar-recuperacion"]);
  await mail.sendPasswordChanged("recipient@example.test");
  const notice = JSON.parse(request.options.body);
  assert.match(notice.htmlContent, /<h1[^>]*>Tu contraseña se actualizó<\/h1>/);
  assert.doesNotMatch(notice.htmlContent, /<a\s|#token=/);
  assert.deepEqual(notice.tags, ["riegar-contrasena-actualizada"]);
});

test("a pending registration requires the original password and consumes its link once", async () => {
  const { table, tables } = fakeDb();
  const messages = [];
  const router = createEmailVerificationRouter(table, async (email, token) => messages.push({ email, token }));
  for (const password of ["Rieg!48", "riego!48", "RIEGO!48", "Rieg!" + "🙂".repeat(17)]) {
    assert.equal((await dispatch(router, "/api/register", { ...FORM, password })).status, 400);
  }
  const register = await dispatch(router, "/api/register", FORM);
  assert.equal(register.status, 202);
  assert.equal(register.body.verificationRequired, true);
  assert.equal(register.headers["Cache-Control"], "no-store");
  assert.equal(tables.users.length, 0);
  assert.equal(messages[0].email, FORM.email.toLowerCase());
  const [{ token }] = messages;
  assert.notEqual(tables.pending_registrations[0].token_hash, token);
  assert.notEqual(tables.pending_registrations[0].password_hash, FORM.password);
  assert.equal((await dispatch(router, "/api/verify-email", { token, password: "una frase equivocada" })).status, 400);
  assert.equal(tables.users.length, 0);
  assert.equal((await dispatch(router, "/api/verify-email", { token, password: FORM.password })).status, 200);
  assert.equal(tables.users.length, 1);
  assert.equal(tables.pending_registrations.length, 0);
  assert.equal((await dispatch(router, "/api/verify-email", { token, password: FORM.password })).status, 400);
  assert.deepEqual((await dispatch(router, "/api/register", FORM)).body, register.body);
  assert.equal(messages.length, 1);
});

test("changing the new-password rules does not block an issued email link", async () => {
  const { table, tables } = fakeDb();
  const password = "una frase larga anterior";
  const token = "b".repeat(64);
  const now = Date.now();
  const router = createEmailVerificationRouter(table, async () => assert.fail("Unexpected mail"), () => now);
  assert.match(newPasswordError(password), /mayúscula/);
  tables.pending_registrations.push({
    email: "anterior@example.test",
    nombre: "Cuenta pendiente",
    password_hash: await bcrypt.hash(password, 10),
    token_hash: digest(token),
    expires_at: new Date(now + 60_000),
  });
  assert.equal((await dispatch(router, "/api/verify-email", { token, password })).status, 200);
  assert.equal(tables.users.length, 1);
});

test("resend cooldown and expiration allow recovery when a provider is unavailable", async () => {
  const { table, tables } = fakeDb();
  let clock = Date.now();
  const messages = [];
  const router = createEmailVerificationRouter(table, async (email, token) => {
    messages.push(token);
    if (messages.length === 1) throw new Error("Fake failure");
  }, () => clock);
  assert.equal((await dispatch(router, "/api/register", FORM)).status, 503);
  assert.equal((await dispatch(router, "/api/register", FORM)).status, 202);
  assert.equal(messages.length, 1);
  clock += 2 * 60_000 + 1;
  assert.equal((await dispatch(router, "/api/register", FORM)).status, 202);
  assert.equal(messages.length, 2);
  assert.notEqual(messages[0], messages[1]);
  assert.equal((await dispatch(router, "/api/verify-email", { token: messages[0], password: FORM.password })).status, 400);
  clock += 30 * 60_000;
  assert.equal((await dispatch(router, "/api/verify-email", { token: messages[1], password: FORM.password })).status, 400);
  assert.equal(tables.users.length, 0);
});

test("the staging grant audit requires exact email-account permissions when enabled", () => {
  const rows = Object.entries({
    users: "INSERT, SELECT", fincas: "DELETE, INSERT, SELECT, UPDATE", calculos: "DELETE, INSERT, SELECT, UPDATE",
    irrigation_simulations: "INSERT, SELECT",
  }).map(([table, grants]) => ({ grant: `GRANT ${grants} ON riegar_academic_staging.${table} TO runtime` }));
  const check = (list, verificationEnabled) => auditRuntimeGrants(list, { phase: "owners", roles: "NONE", verificationEnabled }).ok;
  assert.equal(check(rows, false), true);
  assert.equal(check(rows, true), false);
  const pending = { grant: "GRANT DELETE, INSERT, SELECT, UPDATE ON riegar_academic_staging.pending_registrations TO runtime" };
  const resets = { grant: "GRANT DELETE, INSERT, SELECT, UPDATE ON riegar_academic_staging.password_resets TO runtime" };
  const scopedUsers = { grant: 'GRANT SELECT, INSERT, UPDATE ("password_hash") ON "riegar_academic_staging"."users" TO runtime' };
  const enabled = [scopedUsers, ...rows.slice(1), pending, resets];
  assert.equal(check([...rows, pending], true), false);
  assert.equal(check(enabled, true), true);
  assert.equal(check(enabled, false), true);
  assert.equal(check([...rows, pending], false), true);
  assert.equal(check([...enabled.slice(0, -1), { grant: resets.grant.replace("UPDATE", "ALTER") }], true), false);
  for (const invalid of ["UPDATE", 'UPDATE ("email")', 'UPDATE ("password_hash", "email")']) {
    assert.equal(check([{ grant: scopedUsers.grant.replace('UPDATE ("password_hash")', invalid) }, ...enabled.slice(1)], true), false);
  }
});

async function waitFor(condition) {
  for (let tries = 0; tries < 60; tries++) {
    if (condition()) return;
    await wait(20);
  }
  assert.fail("Expected deferred mail work");
}

test("password recovery hides account existence, expires links, and invalidates the previous password and session on use", async () => {
  const { table, tables } = fakeDb();
  const hash = await bcrypt.hash(FORM.password, 10);
  const email = FORM.email.toLowerCase();
  tables.users.push({ id: 7, email, password_hash: hash });
  const secret = "session-test-only";
  const stamp = passwordSessionStamp(hash, secret);
  const notices = [], messages = [];
  let clock = Date.now();
  const router = createPasswordRecoveryRouter(table, {
    sendPasswordReset: async (recipient, token) => messages.push({ recipient, token }),
    sendPasswordChanged: async recipient => notices.push(recipient),
  }, () => clock);

  const missing = await dispatch(router, "/api/forgot-password", { email: "other@example.test" });
  const existing = await dispatch(router, "/api/forgot-password", { email: FORM.email });
  assert.deepEqual(existing, missing);
  await waitFor(() => messages.length === 1);
  const [{ token: first }] = messages;
  assert.notEqual(tables.password_resets[0].token_hash, first);
  await dispatch(router, "/api/forgot-password", { email });
  await new Promise(resolve => setImmediate(resolve));
  clock += 30 * 60_000;
  const nextPassword = "Surco872";
  assert.equal((await dispatch(router, "/api/reset-password", { token: first, password: nextPassword })).status, 400);
  assert.equal(tables.users[0].password_hash, hash);
  assert.equal(messages.length, 1);

  await dispatch(router, "/api/forgot-password", { email });
  await waitFor(() => messages.length === 2);
  const token = messages[1].token;
  assert.notEqual(token, first);
  assert.equal((await dispatch(router, "/api/reset-password", { token, password: "corta" })).status, 400);
  assert.equal((await dispatch(router, "/api/reset-password", { token, password: "SURCO872" })).status, 400);
  const attempts = await Promise.all([
    dispatch(router, "/api/reset-password", { token, password: nextPassword }),
    dispatch(router, "/api/reset-password", { token, password: nextPassword }),
  ]);
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [200, 400]);
  const changed = tables.users[0].password_hash;
  assert.equal(await bcrypt.compare(nextPassword, changed), true);
  assert.equal(await bcrypt.compare(FORM.password, changed), false);
  assert.equal(sessionMatchesPassword(stamp, hash, secret), true);
  assert.equal(sessionMatchesPassword(stamp, changed, secret), false);
  assert.equal(tables.password_resets.length, 0);
  await waitFor(() => notices.length === 1);
  assert.deepEqual(notices, [email]);
});
