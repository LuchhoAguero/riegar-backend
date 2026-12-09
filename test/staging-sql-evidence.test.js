const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { databaseReady } = require("../src/staging-sql-evidence");

function exactGrants(quote) {
  return Object.entries({
    users: "INSERT, SELECT",
    fincas: "DELETE, INSERT, SELECT, UPDATE",
    calculos: "DELETE, INSERT, SELECT, UPDATE",
    irrigation_simulations: "SELECT",
    irrigation_pilot_saves: "INSERT, SELECT",
  }).map(([table, grants]) => ({ grant:
    "GRANT " + grants + " ON " + quote + "riegar_academic_staging" + quote + "." + quote + table + quote + " TO private" }));
}

function pool(grant, options = {}) {
  const trace = [];
  const connection = {
    stream: { encrypted: true, authorized: options.authorized ?? true },
    config: { host: "db.example.test", port: 10811, ssl: { ca: "private-ca", verifyIdentity: true, rejectUnauthorized: true } },
  };
  const db = {
    client: {
      acquireConnection: async () => { trace.push("acquire"); return connection; },
      releaseConnection: async value => { assert.equal(value, connection); trace.push("release"); },
    },
    raw: sql => ({ connection: value => {
      assert.equal(value, connection);
      return { timeout: async ms => {
        assert.equal(ms, 4000);
        trace.push(sql.split(" ").slice(0, 2).join(" "));
        if (options.missingFarmLocality && sql.includes("localidad_finca FROM fincas")) {
          throw Object.assign(new Error("Columna de localidad pendiente"), { code: "ER_BAD_FIELD_ERROR" });
        }
        if (sql.startsWith("SELECT")) return [[{ name: "riegar_academic_staging", account: "riegar_staging_runtime@private", roles: options.roles ?? "NONE", uuid: "historical-id", version: "8.4.11" }]];
        if (sql.startsWith("SHOW SESSION")) return [[
          { Variable_name: "Ssl_cipher", Value: options.cipher ?? "private-cipher" },
          { Variable_name: "Ssl_version", Value: "TLSv1.3" },
        ]];
        return [Array.isArray(grant) ? grant : [{ grant }]];
      } };
    } }),
  };
  return { db, trace };
}

test("SQL evidence uses one pool session and returns only sanitized checks", async () => {
  const { db, trace } = pool(exactGrants('"'));
  const evidence = await databaseReady(db, {
    audit: true, expectedHost: "db.example.test", expectedPort: 10811,
    expectedUuidHash: createHash("sha256").update("historical-id").digest("hex"),
  });
  assert.deepEqual(trace.map(entry => entry.split(" ")[0]), ["acquire", "SELECT", "SHOW", "SHOW", "release"]);
  assert.deepEqual(evidence, {
    expectedSchema: true, expectedAccount: true, configuredHostMatches: true,
    configuredPortMatches: true, expectedServerUuidMatches: true, mysql84: true,
    configuredCA: true, hostnameVerificationEnabled: true, tlsVerified: true,
    tlsVersion: "TLSv1.3", runtimeGrantsRestricted: true,
  });
});

test("SQL evidence rejects excess grants and reports incomplete TLS or missing identity checks", async () => {
  for (const grant of ["GRANT SELECT ON *.* TO private", "GRANT SELECT ON riegar_academic_staging.* TO private WITH GRANT OPTION", "GRANT SELECT, CREATE ON riegar_academic_staging.* TO private", "GRANT role TO private"]) {
    const { db } = pool(grant, { authorized: false });
    const evidence = await databaseReady(db, { audit: true });
    assert.equal(evidence.runtimeGrantsRestricted, false);
    assert.equal(evidence.tlsVerified, false);
    assert.equal(evidence.expectedServerUuidMatches, null);
  }
  const { db, trace } = pool("", { cipher: "" });
  await assert.rejects(databaseReady(db, { audit: true }), { code: "STAGING_SQL_TLS_MISSING" });
  assert.equal(trace.at(-1), "release");
});

test("farm management readiness rejects a database without the farm locality migration", async () => {
  const { db, trace } = pool("", { missingFarmLocality: true });
  await assert.rejects(databaseReady(db, { farmManagement: true }), { code: "ER_BAD_FIELD_ERROR" });
  assert.equal(trace.at(-1), "release");
});

test("runtime grant matrix handles all identifier formats and migration phases", () => {
  const { auditRuntimeGrants } = require("../src/staging-runtime-grants");
  for (const quote of ["", String.fromCharCode(96), '"']) {
    const rows = exactGrants(quote);
    assert.deepEqual(auditRuntimeGrants(rows.slice(0, -1), { phase: "before", roles: "NONE" }),
      { ok: true, missing: ["SELECT", "INSERT"] });
    assert.equal(auditRuntimeGrants(rows, { phase: "before", roles: "NONE" }).ok, false);
    assert.deepEqual(auditRuntimeGrants(rows.slice(0, -1).concat({ grant:
      'GRANT SELECT ON "riegar_academic_staging"."irrigation_pilot_saves" TO private' }),
    { phase: "after-pending", roles: "NONE" }), { ok: true, missing: ["INSERT"] });
    assert.equal(auditRuntimeGrants(rows.slice(0, -1), { phase: "after", roles: "NONE" }).ok, false);
    assert.deepEqual(auditRuntimeGrants(rows, { phase: "after", roles: "NONE" }), { ok: true, missing: [] });
  }
});

test("runtime grant matrix denies malformed grants, roles and privilege drift", () => {
  const { auditRuntimeGrants } = require("../src/staging-runtime-grants");
  const rows = exactGrants('"');
  const invalid = [
    'GRANT SELECT ON "riegar_academic_staging."users" TO private',
    'GRANT INSERT, SELECT ON "other_schema"."users" TO private',
    'GRANT INSERT, SELECT ON "riegar_academic_staging"."unknown" TO private',
    'GRANT SELECT ON "riegar_academic_staging".* TO private',
    'GRANT SELECT ON *.* TO private',
    'GRANT SELECT ON "riegar_academic_staging"."users" TO private',
    'GRANT CREATE, SELECT, INSERT ON "riegar_academic_staging"."users" TO private',
    'GRANT SELECT, SELECT ON "riegar_academic_staging"."users" TO private',
    'GRANT INSERT, SELECT ON "riegar_academic_staging"."users" TO private WITH GRANT OPTION',
    'GRANT role TO private',
  ];
  for (const grant of invalid) {
    assert.equal(auditRuntimeGrants([{ grant }, ...rows.slice(1)], { phase: "after", roles: "NONE" }).ok, false, grant);
  }
  assert.equal(auditRuntimeGrants(rows.concat(rows[0]), { phase: "after", roles: "NONE" }).ok, false);
  assert.equal(auditRuntimeGrants(rows, { phase: "after", roles: "role" }).ok, false);
  const excessSimulations = exactGrants('"');
  excessSimulations[3].grant = excessSimulations[3].grant.replace("GRANT SELECT", "GRANT INSERT, SELECT");
  const ownersGrants = excessSimulations.slice(0, -1);
  assert.equal(auditRuntimeGrants(ownersGrants, { phase: "owners", roles: "NONE" }).ok, true);
  assert.equal(auditRuntimeGrants(rows.slice(0, -1), { phase: "owners", roles: "NONE" }).ok, false);
  assert.equal(auditRuntimeGrants(excessSimulations, { phase: "owners", roles: "NONE" }).ok, false);
  assert.equal(auditRuntimeGrants(excessSimulations, { phase: "after", roles: "NONE" }).ok, false);
  assert.equal(auditRuntimeGrants([{ grant: "GRANT USAGE ON *.* TO private" }, ...rows],
    { phase: "after", roles: "NONE" }).ok, true);
});
