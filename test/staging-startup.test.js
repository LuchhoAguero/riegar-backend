const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { rootCertificates } = require("node:tls");
const test = require("node:test");
const { readStagingEnvironment, startupFailure } = require("../src/staging-server");
const { trialEnvironment } = require("./helpers/staging-trial-fixture.cjs");

const env = {
  RENDER: "true", RIEGAR_RUNTIME: "academic-staging", PORT: "10000",
  DB_NAME: "riegar_academic_staging", DB_USER: "riegar_staging_runtime",
  DB_HOST: "mysql.fixture.invalid", RIEGAR_STAGING_DB_HOST: "mysql.fixture.invalid",
  DB_PORT: "3306", DB_PASSWORD: "private-password-fixture", DB_SSL: "true", DB_SSL_VERIFY_IDENTITY: "true",
  DB_SSL_CA_PEM: rootCertificates[0], JWT_SECRET: "private-jwt-fixture-with-at-least-32-bytes",
  CORS_ORIGIN: "https://xn--riegar-acadmico-lnb.netlify.app",
};

test("an accented origin requires its ASCII serialization without relaxing the HTTPS origin guard", () => {
  const unicode = "https://riegar-académico.netlify.app";
  const ascii = new URL(unicode).origin;
  assert.equal(ascii, env.CORS_ORIGIN);
  assert.equal(readStagingEnvironment({ ...env, CORS_ORIGIN: ascii }).origin, ascii);
  for (const value of [unicode, ascii + "/", ascii + "/ruta", ascii + "?x=1", ascii + "#fragment", " " + ascii,
    "https://user:password@riegar.example", "http://riegar.example", ascii + ",https://other.example", undefined]) {
    assert.throws(() => readStagingEnvironment({ ...env, CORS_ORIGIN: value }),
      error => error.code === "STAGING_ENVIRONMENT_INVALID" && error.field === "CORS_ORIGIN");
  }
});

test("missing required variables identify only the field name", () => {
  for (const key of Object.keys(env)) {
    const invalid = { ...env };
    delete invalid[key];
    assert.throws(() => readStagingEnvironment(invalid), error => {
      const result = startupFailure(error, "environment");
      assert.equal(result.code, "STAGING_ENVIRONMENT_INVALID");
      assert.ok(result.field);
      assert.ok(!JSON.stringify(result).includes(env.DB_PASSWORD));
      assert.ok(!JSON.stringify(result).includes(env.JWT_SECRET));
      assert.ok(!JSON.stringify(result).includes(env.DB_SSL_CA_PEM));
      return true;
    });
  }
});

test("QA and production bind the MySQL schema, runtime account and browser origin", () => {
  const settings = { ...env, RIEGAR_EXPECTED_DB_HOST: env.DB_HOST,
    RIEGAR_EXPECTED_DB_UUID_SHA256: "a".repeat(64) };
  const qa = { ...settings, RIEGAR_RUNTIME: "qa", DB_NAME: "riegar_qa",
    DB_USER: "riegar_qa_runtime", CORS_ORIGIN: "http://localhost:5173" };
  const production = { ...settings, RIEGAR_RUNTIME: "production", DB_NAME: "riegar_prod",
    DB_USER: "riegar_prod_runtime" };
  assert.equal(readStagingEnvironment(qa).databaseIdentity.schema, "riegar_qa");
  assert.equal(readStagingEnvironment(production).databaseIdentity.account, "riegar_prod_runtime");
  assert.throws(() => readStagingEnvironment({ ...qa, DB_NAME: production.DB_NAME }), { field: "DB_NAME" });
  assert.throws(() => readStagingEnvironment({ ...qa, DB_USER: production.DB_USER }), { field: "DB_USER" });
  assert.throws(() => readStagingEnvironment({ ...production, CORS_ORIGIN: qa.CORS_ORIGIN }), { field: "CORS_ORIGIN" });
  assert.throws(() => readStagingEnvironment({ ...qa, RIEGAR_EXPECTED_DB_UUID_SHA256: undefined }), {
    field: "RIEGAR_EXPECTED_DB_UUID_SHA256",
  });
});

test("startup errors classify SQL, TLS, identity and network without logging provider messages or secrets", () => {
  const categories = {
    ER_ACCESS_DENIED_ERROR: "database_authentication", ER_DBACCESS_DENIED_ERROR: "database_permissions",
    ER_BAD_DB_ERROR: "database_missing", ENOTFOUND: "database_dns", ECONNREFUSED: "database_connection",
    ETIMEDOUT: "database_connection", DB_CA_INVALID: "tls_certificate", HANDSHAKE_SSL_ERROR: "tls_connection",
    ERR_TLS_CERT_ALTNAME_INVALID: "tls_hostname", STAGING_SQL_IDENTITY_INVALID: "database_identity",
    STAGING_SQL_TLS_MISSING: "tls_connection",
  };
  for (const [code, category] of Object.entries(categories)) {
    const error = Object.assign(new Error(env.DB_PASSWORD + env.JWT_SECRET + env.DB_SSL_CA_PEM),
      { code, sql: "SELECT secret", sqlMessage: env.DB_PASSWORD, address: "sensitive-host", field: env.DB_PASSWORD });
    assert.deepEqual(startupFailure(error, "database_preflight"), {
      event: "staging_start_failed", stage: "database_preflight", category, code,
    });
  }
  const unexpected = Object.assign(new Error(env.DB_PASSWORD), { code: env.JWT_SECRET });
  assert.equal(startupFailure(unexpected, "application").code, "UNCLASSIFIED");
  assert.equal(startupFailure(Object.assign(new Error(), { name: "KnexTimeoutError" }), "database_preflight").code,
    "KNEX_ACQUIRE_TIMEOUT");
});

function runServer(changes) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(DB_|MYSQL|JWT_|EMAIL_|SMTP|RIEGAR_|RENDER|PORT$|CORS_|NODE_|DOTENV)/i.test(key)));
  const result = spawnSync(process.execPath, ["src/staging-server.js"], {
    cwd: path.resolve(__dirname, ".."), env: { ...clean, ...env, ...changes },
    encoding: "utf8", timeout: 10000, windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.ok(!result.stderr.includes(env.DB_PASSWORD));
  assert.ok(!result.stderr.includes(env.JWT_SECRET));
  assert.ok(!result.stderr.includes(rootCertificates[0]));
  return JSON.parse(result.stderr);
}

test("real entrypoint reports an invalid CORS setting before opening a SQL connection", () => {
  assert.deepEqual(runServer({ CORS_ORIGIN: "https://riegar-académico.netlify.app" }), {
    event: "staging_start_failed", stage: "environment", category: "environment",
    code: "STAGING_ENVIRONMENT_INVALID", field: "CORS_ORIGIN",
  });
});

test("V2 requires a single canonical trial user before opening SQL", () => {
  for (const value of [undefined, "", "0", "-1", "02", "2.0", "2e0", " 2", "2 ", "2\n", "*", "2,3", "4294967296", 2, true]) {
    assert.throws(() => readStagingEnvironment({ ...env, RIEGAR_DEMO_ENABLE_V2: "true", RIEGAR_DEMO_V2_USER_ID: value }),
      error => error.code === "STAGING_ENVIRONMENT_INVALID" && error.field === "RIEGAR_DEMO_V2_USER_ID");
  }
  for (const value of ["1", "2", "4294967295"]) {
    const result = readStagingEnvironment({ ...env, RIEGAR_DEMO_ENABLE_V2: "true", ...trialEnvironment(value, 2) });
    assert.equal(result.creationUserId, Number(value));
    assert.equal(result.creationEnabled, true);
  }
  const disabled = readStagingEnvironment({ ...env, RIEGAR_DEMO_ENABLE_V2: "false", RIEGAR_DEMO_V2_USER_ID: "2" });
  assert.equal(disabled.creationEnabled, false);
  assert.equal(disabled.creationUserId, 2);
});

test("real V2 entrypoint refuses missing or wildcard trial user at environment stage", () => {
  for (const value of [undefined, "*"]) {
    assert.deepEqual(runServer({ RIEGAR_DEMO_ENABLE_V2: "true", RIEGAR_DEMO_V2_USER_ID: value }), {
      event: "staging_start_failed", stage: "environment", category: "environment",
      code: "STAGING_ENVIRONMENT_INVALID", field: "RIEGAR_DEMO_V2_USER_ID",
    });
  }
});

test("V2 refuses a missing farm, trial ID or signing public key before SQL", () => {
  for (const field of ["RIEGAR_DEMO_V2_FARM_ID", "RIEGAR_DEMO_V2_TRIAL_ID", "RIEGAR_DEMO_V2_PUBLIC_KEY"]) {
    const settings = { ...env, RIEGAR_DEMO_ENABLE_V2: "true", ...trialEnvironment(2, 2), [field]: undefined };
    assert.throws(() => readStagingEnvironment(settings), error => error.field === field);
  }
});

test("V2 owner writes require an explicit owner scope and the write flag", () => {
  const ownerEnv = { ...env, RIEGAR_DEMO_V2_SCOPE: "owners" };
  assert.equal(readStagingEnvironment(ownerEnv).creationEnabled, false);
  const armed = { ...ownerEnv, RIEGAR_DEMO_ENABLE_V2: "true" };
  assert.deepEqual(readStagingEnvironment(armed), {
    port: 10000, origin: env.CORS_ORIGIN, creationEnabled: true, creationScope: "owners",
  });
  for (const value of ["", "*", "all", "Owners", "owners ", true]) {
    assert.throws(() => readStagingEnvironment({ ...armed, RIEGAR_DEMO_V2_SCOPE: value }),
      error => error.field === "RIEGAR_DEMO_V2_SCOPE");
  }
  for (const field of Object.keys(trialEnvironment(2, 7))) {
    assert.throws(() => readStagingEnvironment({ ...armed, [field]: trialEnvironment(2, 7)[field] }),
      error => error.field === field);
  }
});

test("V2 pilot requires exactly two distinct canonical IDs and rejects mixed scopes", () => {
  const pilotField = "RIEGAR_DEMO_V2_PILOT_USER_IDS";
  const pilot = { ...env, RIEGAR_DEMO_V2_SCOPE: "pilot" };
  assert.equal(readStagingEnvironment(pilot).creationEnabled, false);
  const armed = { ...pilot, RIEGAR_DEMO_ENABLE_V2: "true" };
  for (const value of [undefined, "", "2", "2,2", "2,3,4", "02,3", "2, 3", "2,0", "2,4294967296", "*,3", [2, 3]]) {
    assert.throws(() => readStagingEnvironment({ ...armed, [pilotField]: value }), error => error.field === pilotField);
  }
  const configured = { ...armed, [pilotField]: "2,4294967295" };
  assert.deepEqual(readStagingEnvironment(configured), {
    port: 10000, origin: env.CORS_ORIGIN, creationEnabled: true, creationScope: "pilot", pilotUserIds: [2, 4294967295],
  });
  for (const field of Object.keys(trialEnvironment(2, 7))) {
    assert.throws(() => readStagingEnvironment({ ...configured, [field]: trialEnvironment(2, 7)[field] }), error => error.field === field);
  }
  for (const scope of ["trial", "owners"]) {
    assert.throws(() => readStagingEnvironment({ ...configured, RIEGAR_DEMO_V2_SCOPE: scope }), error => error.field === pilotField);
  }
});

test("real entrypoint reports malformed, escaped-newline and missing-file CA before connecting", () => {
  for (const settings of [
    { DB_SSL_CA_PEM: "synthetic-invalid-CA" },
    { DB_SSL_CA_PEM: rootCertificates[0].replaceAll("\n", "\\n") },
    { DB_SSL_CA_PEM: "", DB_SSL_CA_PATH: path.join(__dirname, "nonexistent-ca-file.fixture") },
  ]) {
    assert.deepEqual(runServer(settings), {
      event: "staging_start_failed", stage: "database_configuration", category: "tls_certificate", code: "DB_CA_INVALID",
    });
  }
});
