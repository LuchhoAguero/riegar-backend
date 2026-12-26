const { createHash } = require("node:crypto");
const { auditRuntimeGrants } = require("./staging-runtime-grants");

const legacyIdentity = { schema: "riegar_academic_staging", account: "riegar_staging_runtime" };

async function databaseReady(db, { identityProfile = legacyIdentity, expectedUuidHash, expectedHost, expectedPort, audit = false, grantPhase = "after", verificationEnabled = false, farmManagement = false } = {}) {
  const connection = await db.client.acquireConnection();
  try {
    const query = sql => db.raw(sql).connection(connection).timeout(4000);
    const [[identity]] = await query(audit ?
      "SELECT DATABASE() AS name, CURRENT_USER() AS account, VERSION() AS version, " +
      "@@server_uuid AS uuid, CURRENT_ROLE() AS roles" :
      "SELECT DATABASE() AS name, CURRENT_USER() AS account"
    );
    if (identity?.name !== identityProfile.schema || !identity.account?.startsWith(identityProfile.account + "@")) {
      throw Object.assign(new Error("SQL readiness failed"), { code: "STAGING_SQL_IDENTITY_INVALID" });
    }
    if (verificationEnabled) {
      await query("SELECT token_hash FROM pending_registrations LIMIT 0");
      await query("SELECT token_hash FROM password_resets LIMIT 0");
    }
    if (farmManagement) {
      await query("SELECT realizado_en, registro_hash, sector_id, caudal_lps, anulado_en, motivo_anulacion FROM riegos LIMIT 0");
      await query("SELECT estado, riego_id, frecuencia, observacion_id FROM tareas_finca LIMIT 0");
      await query("SELECT riego_id, sector_id FROM irrigation_simulations LIMIT 0");
      await query("SELECT id, latitud, longitud, localidad_finca FROM fincas LIMIT 0");
      for (const table of ["sectores_finca", "turnos_agua", "observaciones_campo", "tratamientos_finca", "tareas_historial"]) {
        await query("SELECT id, finca_id FROM " + table + " LIMIT 0");
      }
    }
    if (!audit) {
      const [[cipher]] = await query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
      if (!cipher?.Value) {
        throw Object.assign(new Error("SQL readiness failed"), { code: "STAGING_SQL_TLS_MISSING" });
      }
      return;
    }
    const [tls] = await query("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher', 'Ssl_version')");
    const session = Object.fromEntries(tls.map(row => [row.Variable_name, row.Value]));
    if (!session.Ssl_cipher || !/^TLSv1\.[23]$/.test(session.Ssl_version ?? "")) {
      throw Object.assign(new Error("SQL readiness failed"), { code: "STAGING_SQL_TLS_MISSING" });
    }

    const [grants] = await query("SHOW GRANTS FOR CURRENT_USER()");
    const socket = connection.stream;
    const client = connection.config;
    return {
      expectedSchema: true,
      expectedAccount: true,
      configuredHostMatches: Boolean(expectedHost) && client?.host === expectedHost,
      configuredPortMatches: Number.isInteger(expectedPort) && client?.port === expectedPort,
      expectedServerUuidMatches: expectedUuidHash === undefined ? null :
        typeof identity.uuid === "string" && createHash("sha256").update(identity.uuid.toLowerCase()).digest("hex") === expectedUuidHash,
      mysql84: /^8\.4\./.test(identity.version ?? ""),
      configuredCA: Boolean(client?.ssl?.ca),
      hostnameVerificationEnabled: client?.ssl?.verifyIdentity === true,
      tlsVerified: socket?.encrypted === true && socket.authorized === true &&
        client?.ssl?.rejectUnauthorized === true && client.ssl.verifyIdentity === true,
      tlsVersion: session.Ssl_version,
      runtimeGrantsRestricted: auditRuntimeGrants(grants, { schema: identityProfile.schema, phase: grantPhase, roles: identity.roles, verificationEnabled, farmManagement }).ok,
    };
  } finally {
    await db.client.releaseConnection(connection);
  }
}

module.exports = { databaseReady };
