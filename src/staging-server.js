const http = require("node:http");
const { isIP } = require("node:net");
const { validateDatabaseConfig } = require("./config/database");
const { validPublicKey } = require("./staging-trial-budget");
const { validPilotUserIds } = require("./staging-pilot");
const { databaseReady } = require("./staging-sql-evidence");
const { readRegistrationEmailConfig } = require("./services/registration-email.service");

const STARTUP_ERROR_CATEGORIES = Object.freeze({
  STAGING_ENVIRONMENT_INVALID: "environment",
  DB_CA_INVALID: "tls_certificate",
  STAGING_SQL_IDENTITY_INVALID: "database_identity",
  STAGING_SQL_TLS_MISSING: "tls_connection",
  ER_ACCESS_DENIED_ERROR: "database_authentication",
  ER_DBACCESS_DENIED_ERROR: "database_permissions",
  ER_TABLEACCESS_DENIED_ERROR: "database_permissions",
  ER_SPECIFIC_ACCESS_DENIED_ERROR: "database_permissions",
  ER_ACCOUNT_HAS_BEEN_LOCKED: "database_authentication",
  ER_BAD_DB_ERROR: "database_missing",
  ENOTFOUND: "database_dns",
  EAI_AGAIN: "database_dns",
  ECONNREFUSED: "database_connection",
  ETIMEDOUT: "database_connection",
  ECONNRESET: "database_connection",
  PROTOCOL_CONNECTION_LOST: "database_connection",
  HANDSHAKE_SSL_ERROR: "tls_connection",
  ERR_TLS_CERT_ALTNAME_INVALID: "tls_hostname",
  CERT_HAS_EXPIRED: "tls_certificate",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "tls_certificate",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "tls_certificate",
  SELF_SIGNED_CERT_IN_CHAIN: "tls_certificate",
  DEPTH_ZERO_SELF_SIGNED_CERT: "tls_certificate",
});
const databaseProfiles = Object.freeze({
  "academic-staging": { schema: "riegar_academic_staging", account: "riegar_staging_runtime" },
  qa: { schema: "riegar_qa", account: "riegar_qa_runtime" },
  production: { schema: "riegar_prod", account: "riegar_prod_runtime" },
});

const ENVIRONMENT_FIELDS = new Set([
  "RENDER", "RIEGAR_RUNTIME", "DB_NAME", "DB_USER", "DB_HOST", "RIEGAR_EXPECTED_DB_HOST", "RIEGAR_STAGING_DB_HOST", "RIEGAR_EXPECTED_DB_UUID_SHA256",
  "DB_PORT", "DB_PASSWORD", "DB_SSL", "DB_SSL_VERIFY_IDENTITY", "NODE_TLS_REJECT_UNAUTHORIZED",
  "DB_SSL_CA_PEM", "DB_SSL_CA_PATH", "JWT_SECRET", "CORS_ORIGIN", "RIEGAR_QA_WEB_ORIGIN", "PORT", "EMAIL_USER", "EMAIL_PASS",
  "RIEGAR_DEMO_ENABLE_V2", "RIEGAR_DEMO_V2_SCOPE", "RIEGAR_DEMO_V2_USER_ID", "RIEGAR_DEMO_V2_FARM_ID", "RIEGAR_DEMO_V2_TRIAL_ID", "RIEGAR_DEMO_V2_PUBLIC_KEY",
  "RIEGAR_DEMO_V2_PILOT_USER_IDS", "RIEGAR_STAGING_DB_UUID_SHA256",
]);

function startupFailure(error, stage) {
  const code = Object.hasOwn(STARTUP_ERROR_CATEGORIES, error?.code) ? error.code : "UNCLASSIFIED";
  const failure = { event: "staging_start_failed", stage,
    category: STARTUP_ERROR_CATEGORIES[code] || stage, code };
  if (ENVIRONMENT_FIELDS.has(error?.field)) failure.field = error.field;
  if (error?.name === "KnexTimeoutError") {
    failure.code = "KNEX_ACQUIRE_TIMEOUT";
    failure.category = "database_connection";
  }
  return failure;
}

function validOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}

function readStagingEnvironment(env) {
  const requireValue = (condition, field) => {
    if (!condition) throw Object.assign(new Error(`Configuración de staging inválida en ${field}`),
      { code: "STAGING_ENVIRONMENT_INVALID", field });
  };
  requireValue(env.RENDER === "true", "RENDER");
  const profile = Object.hasOwn(databaseProfiles, env.RIEGAR_RUNTIME) && databaseProfiles[env.RIEGAR_RUNTIME];
  requireValue(profile, "RIEGAR_RUNTIME");
  requireValue(env.DB_NAME === profile.schema, "DB_NAME");
  requireValue(env.DB_USER === profile.account, "DB_USER");
  requireValue(/^(?=.{1,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(env.DB_HOST || "") &&
    !isIP(env.DB_HOST), "DB_HOST");
  const legacy = env.RIEGAR_RUNTIME === "academic-staging";
  const hostField = legacy ? "RIEGAR_STAGING_DB_HOST" : "RIEGAR_EXPECTED_DB_HOST";
  const uuidField = legacy ? "RIEGAR_STAGING_DB_UUID_SHA256" : "RIEGAR_EXPECTED_DB_UUID_SHA256";
  requireValue(env.DB_HOST === env[hostField], hostField);
  requireValue(/^\d+$/.test(env.DB_PORT || "") && Number(env.DB_PORT) >= 1 &&
    Number(env.DB_PORT) <= 65535, "DB_PORT");
  requireValue(Boolean(env.DB_PASSWORD), "DB_PASSWORD");
  requireValue((legacy && env[uuidField] === undefined) ||
    /^[a-f0-9]{64}$/.test(env[uuidField] || ""), uuidField);
  requireValue(env.DB_SSL === "true", "DB_SSL");
  requireValue(env.DB_SSL_VERIFY_IDENTITY === "true", "DB_SSL_VERIFY_IDENTITY");
  requireValue(env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "NODE_TLS_REJECT_UNAUTHORIZED");
  requireValue(Boolean(env.DB_SSL_CA_PEM) !== Boolean(env.DB_SSL_CA_PATH), "DB_SSL_CA_PEM");
  requireValue(typeof env.JWT_SECRET === "string" && Buffer.byteLength(env.JWT_SECRET) >= 32, "JWT_SECRET");
  const qa = env.RIEGAR_RUNTIME === "qa";
  requireValue(qa ? env.CORS_ORIGIN === "http://localhost:5173" : validOrigin(env.CORS_ORIGIN), "CORS_ORIGIN");
  if (env.RIEGAR_QA_WEB_ORIGIN) {
    requireValue(qa && validOrigin(env.RIEGAR_QA_WEB_ORIGIN), "RIEGAR_QA_WEB_ORIGIN");
  }
  requireValue(/^\d+$/.test(env.PORT || "") && Number(env.PORT) >= 1 && Number(env.PORT) <= 65535, "PORT");
  requireValue(!env.EMAIL_USER, "EMAIL_USER");
  requireValue(!env.EMAIL_PASS, "EMAIL_PASS");
  requireValue(env.RIEGAR_DEMO_ENABLE_V2 === undefined ||
    ["false", "true"].includes(env.RIEGAR_DEMO_ENABLE_V2), "RIEGAR_DEMO_ENABLE_V2");
  const creationEnabled = env.RIEGAR_DEMO_ENABLE_V2 === "true";
  const creationScope = env.RIEGAR_DEMO_V2_SCOPE ?? "trial";
  requireValue(["trial", "pilot", "owners"].includes(creationScope), "RIEGAR_DEMO_V2_SCOPE");
  const trialEnabled = creationEnabled && creationScope === "trial";
  const pilotField = "RIEGAR_DEMO_V2_PILOT_USER_IDS";
  const rawPilotIds = env[pilotField];
  let pilotUserIds;
  if (creationScope === "pilot" && (creationEnabled || rawPilotIds !== undefined)) {
    requireValue(typeof rawPilotIds === "string" && /^[1-9]\d{0,9},[1-9]\d{0,9}$/.test(rawPilotIds), pilotField);
    pilotUserIds = rawPilotIds.split(",").map(Number);
    requireValue(validPilotUserIds(pilotUserIds), pilotField);
  } else {
    requireValue(rawPilotIds === undefined, pilotField);
  }
  if (creationScope === "pilot" || (creationEnabled && creationScope === "owners")) {
    for (const field of ["RIEGAR_DEMO_V2_USER_ID", "RIEGAR_DEMO_V2_FARM_ID", "RIEGAR_DEMO_V2_TRIAL_ID", "RIEGAR_DEMO_V2_PUBLIC_KEY"]) {
      requireValue(env[field] === undefined, field);
    }
  }
  const creationUserId = env.RIEGAR_DEMO_V2_USER_ID;
  if (creationScope === "trial" && (trialEnabled || creationUserId !== undefined)) {
    requireValue(typeof creationUserId === "string" && /^[1-9]\d{0,9}$/.test(creationUserId) &&
      Number(creationUserId) <= 4294967295, "RIEGAR_DEMO_V2_USER_ID");
  }
  if (trialEnabled) {
    requireValue(typeof env.RIEGAR_DEMO_V2_FARM_ID === "string" && /^[1-9]\d{0,9}$/.test(env.RIEGAR_DEMO_V2_FARM_ID) && Number(env.RIEGAR_DEMO_V2_FARM_ID) <= 4294967295, "RIEGAR_DEMO_V2_FARM_ID");
    requireValue(typeof env.RIEGAR_DEMO_V2_TRIAL_ID === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(env.RIEGAR_DEMO_V2_TRIAL_ID), "RIEGAR_DEMO_V2_TRIAL_ID");
    requireValue(validPublicKey(env.RIEGAR_DEMO_V2_PUBLIC_KEY), "RIEGAR_DEMO_V2_PUBLIC_KEY");
  }
  return { port: Number(env.PORT), origin: env.CORS_ORIGIN, creationEnabled,
    ...(!legacy ? { databaseIdentity: profile, expectedHost: env[hostField], expectedUuidHash: env[uuidField] } : {}),
    ...(qa && env.RIEGAR_QA_WEB_ORIGIN ? { additionalOrigin: env.RIEGAR_QA_WEB_ORIGIN } : {}),
    ...(creationScope !== "trial" ? { creationScope } : {}),
    ...(pilotUserIds ? { pilotUserIds } : {}),
    ...(creationScope === "trial" && creationUserId !== undefined ? { creationUserId: Number(creationUserId) } : {}),
    ...(trialEnabled ? { creationFarmId: Number(env.RIEGAR_DEMO_V2_FARM_ID), trialId: env.RIEGAR_DEMO_V2_TRIAL_ID, trialPublicKey: env.RIEGAR_DEMO_V2_PUBLIC_KEY } : {}) };
}

function createStagingServer({ app, destroyDatabase, log = entry => console.log(JSON.stringify(entry)) }) {
  const server = http.createServer(app);
  let closing;
  function close(signal) {
    if (closing) return closing;
    closing = (async () => {
      const deadline = setTimeout(() => server.closeAllConnections(), 10000);
      deadline.unref();
      try {
        try {
          await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        } finally {
          await destroyDatabase();
        }
        log({ event: "staging_shutdown", signal });
      } finally {
        clearTimeout(deadline);
      }
    })();
    return closing;
  }
  return { server, close };
}

async function main() {
  let stage = "environment";
  let db;
  try {
    const settings = readStagingEnvironment(process.env);
    const verificationEnabled = Boolean(readRegistrationEmailConfig(process.env));
    const farmManagement = process.env.RIEGAR_FARM_MANAGEMENT_ENABLED === "true";
    stage = "database_configuration";
    validateDatabaseConfig();
    stage = "database_pool";
    db = require("./config/knex");
    stage = "database_preflight";
    const ownersEnabled = settings.creationEnabled && settings.creationScope === "owners";
    const evidence = await databaseReady(db, {
      audit: true,
      grantPhase: ownersEnabled ? "owners" : "after",
      verificationEnabled,
      farmManagement,
      identityProfile: settings.databaseIdentity,
      expectedHost: settings.expectedHost ?? process.env.RIEGAR_STAGING_DB_HOST,
      expectedPort: Number(process.env.DB_PORT),
      expectedUuidHash: settings.expectedUuidHash ?? process.env.RIEGAR_STAGING_DB_UUID_SHA256,
    });
    console.log(JSON.stringify({ event: "staging_sql_evidence", ...evidence }));
    if ((ownersEnabled || farmManagement) && Object.entries(evidence).some(([key, value]) => key !== "tlsVersion" && value !== true)) {
      throw Object.assign(new Error("SQL preflight failed"), { code: "STAGING_SQL_IDENTITY_INVALID" });
    }
    if (verificationEnabled && !evidence.runtimeGrantsRestricted) {
      throw Object.assign(new Error("Verification SQL preflight failed"), { code: "STAGING_SQL_IDENTITY_INVALID" });
    }
    stage = "application";
    const { createApp } = require("./app");
    const log = event => console.log(JSON.stringify(event));
    const app = createApp({ staging: {
      ...settings, fieldSync: process.env.RIEGAR_FIELD_SYNC_ENABLED === "true", farmManagement,
      weatherEnabled: process.env.RIEGAR_OPEN_METEO_ENABLED === "true",
      ready: () => databaseReady(db, { identityProfile: settings.databaseIdentity, verificationEnabled, farmManagement }), log,
    } });
    const { server, close } = createStagingServer({ app, destroyDatabase: () => db.destroy(), log });
    server.once("error", () => {
      console.error(JSON.stringify({ event: "staging_listener_failed" }));
      process.exitCode = 1;
      db.destroy().catch(() => {});
    });
    server.listen(settings.port, "0.0.0.0", () => log({ event: "staging_listening", port: settings.port }));
    for (const signal of ["SIGTERM", "SIGINT"]) {
      process.once(signal, () => {
        close(signal).catch(() => {
          console.error(JSON.stringify({ event: "staging_shutdown_failed" }));
          process.exitCode = 1;
        });
      });
    }
  } catch (error) {
    console.error(JSON.stringify(startupFailure(error, stage)));
    process.exitCode = 1;
    if (db) await db.destroy().catch(() => {});
  }
}

if (require.main === module) main();

module.exports = { readStagingEnvironment, databaseReady, createStagingServer, startupFailure };
