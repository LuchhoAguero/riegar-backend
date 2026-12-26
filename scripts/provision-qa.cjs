const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const knex = require("knex");
const mysql = require("mysql2/promise");
const { databaseReady } = require("../src/staging-sql-evidence");

const profile = { schema: "riegar_qa", account: "riegar_qa_runtime" };
const expectedUuidHash = "b0520e7b631909c6d84701525bd8df572e90d775e00a1ddd8f0da9b6459f5aaa";
const host = "riegar-mysql-ohio.c5q42ay6sp2f.us-east-2.rds.amazonaws.com";
const grants = {
  users: "SELECT, INSERT, UPDATE (password_hash)",
  fincas: "SELECT, INSERT, UPDATE, DELETE",
  calculos: "SELECT, INSERT, UPDATE, DELETE",
  irrigation_simulations: "SELECT, INSERT",
  pending_registrations: "SELECT, INSERT, UPDATE, DELETE",
  password_resets: "SELECT, INSERT, UPDATE, DELETE",
  riegos: "SELECT, INSERT, UPDATE",
  tareas_finca: "SELECT, INSERT, UPDATE",
  sectores_finca: "SELECT, INSERT, UPDATE",
  turnos_agua: "SELECT, INSERT, UPDATE",
  observaciones_campo: "SELECT, INSERT, UPDATE",
  tratamientos_finca: "SELECT, INSERT, UPDATE",
  tareas_historial: "SELECT, INSERT",
};

function identifyDeniedAccount(error, account) {
  if (error.code !== "ER_ACCESS_DENIED_ERROR") throw error;
  throw Object.assign(new Error("MySQL rejected the " + account + " login."), {
    code: account === "admin" ? "RDS_ADMIN_ACCESS_DENIED" : "QA_RUNTIME_ACCESS_DENIED",
    cause: error,
  });
}

async function provision() {
  const { adminPassword, runtimePassword, ca } = JSON.parse(readFileSync(0, "utf8"));
  if (typeof adminPassword !== "string" || !adminPassword) {
    throw Object.assign(new Error("Falta la clave de admin de MySQL."), { code: "RDS_ADMIN_PASSWORD_REQUIRED" });
  }
  if (typeof runtimePassword !== "string" || runtimePassword.length < 24) {
    throw Object.assign(new Error("La clave nueva de QA debe tener al menos 24 caracteres."), { code: "QA_PASSWORD_TOO_SHORT" });
  }
  if (typeof ca !== "string" || !ca) {
    throw Object.assign(new Error("Falta el certificado de RDS."), { code: "RDS_CA_REQUIRED" });
  }
  const connection = { host, port: 3306, connectTimeout: 6000,
    ssl: { ca, rejectUnauthorized: true, verifyIdentity: true } };
  const adminOptions = { ...connection, user: "admin", password: adminPassword };
  const admin = await mysql.createConnection(adminOptions).catch(error => identifyDeniedAccount(error, "admin"));
  try {
    const [[identity]] = await admin.query("SELECT @@server_uuid AS uuid, VERSION() AS version, CURRENT_USER() AS account");
    const uuidHash = createHash("sha256").update(identity.uuid.toLowerCase()).digest("hex");
    if (uuidHash !== expectedUuidHash || !/^8\.4\./.test(identity.version) || identity.account !== "admin@%") {
      throw Object.assign(new Error("El servidor no coincide con el RDS autorizado."), { code: "RDS_IDENTITY_MISMATCH" });
    }
    await admin.query("SELECT GET_LOCK('riegar_qa_provision', 0) AS acquired").then(([[row]]) => {
      if (row.acquired !== 1) {
        throw Object.assign(new Error("Ya hay otro aprovisionamiento de QA en curso."), { code: "QA_PROVISION_LOCKED" });
      }
    });
    await admin.query("CREATE DATABASE IF NOT EXISTS riegar_qa CHARACTER SET utf8mb4");
    const migrationDb = knex({ client: "mysql2", connection: { ...adminOptions, database: profile.schema },
      migrations: { directory: path.join(__dirname, "../db/migrations") } });
    try { await migrationDb.migrate.latest(); } finally { await migrationDb.destroy(); }
    await admin.query("CREATE USER IF NOT EXISTS 'riegar_qa_runtime'@'%' IDENTIFIED BY ? REQUIRE SSL", [runtimePassword]);
    for (const [table, privileges] of Object.entries(grants)) {
      await admin.query("GRANT " + privileges + " ON ??.?? TO 'riegar_qa_runtime'@'%'", [profile.schema, table]);
    }
    const runtime = knex({ client: "mysql2", connection: { ...connection, database: profile.schema,
      user: profile.account, password: runtimePassword } });
    try {
      const evidence = await databaseReady(runtime, { identityProfile: profile, audit: true,
        expectedHost: host, expectedPort: 3306, expectedUuidHash, grantPhase: "owners",
        verificationEnabled: true, farmManagement: true });
      if (Object.entries(evidence).some(([key, value]) => key !== "tlsVersion" && value !== true)) {
        throw Object.assign(new Error("Falló la verificación de permisos o TLS de QA."), { code: "QA_SQL_EVIDENCE_INVALID" });
      }
      console.log("QA verificado: esquema, migraciones, usuario y TLS.");
    } catch (error) {
      identifyDeniedAccount(error, profile.account);
    } finally { await runtime.destroy(); }
  } finally { await admin.end(); }
}

provision().catch(error => {
  const code = typeof error.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : "QA_PROVISION_FAILED";
  console.error("No se pudo verificar QA (" + code + ").");
  process.exitCode = 1;
});
