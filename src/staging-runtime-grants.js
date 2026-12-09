const schema = "riegar_academic_staging";
const baseGrants = Object.freeze({
  users: ["INSERT", "SELECT"],
  fincas: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  calculos: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  irrigation_simulations: ["SELECT"],
});
const pilot = "irrigation_pilot_saves";
const pilotGrants = ["INSERT", "SELECT"];
const pendingRegistrationTable = "pending_registrations";
const passwordResetTable = "password_resets";
const emailTableGrants = ["DELETE", "INSERT", "SELECT", "UPDATE"];
const managementTables = ["riegos", "tareas_finca", "sectores_finca", "turnos_agua", "observaciones_campo", "tratamientos_finca", "tareas_historial"];
const managementGrants = ["INSERT", "SELECT", "UPDATE"];
const passwordUpdate = /^UPDATE\s*\(\s*(?:password_hash|`password_hash`|"password_hash")\s*\)$/i;
// Paired identifiers follow the same explicit-table grammar as the 04C audit.
const identifier = "(?:\x60([a-z0-9_]+)\x60|\"([a-z0-9_]+)\"|([a-z0-9_]+))";
const tableGrant = new RegExp("^GRANT ([A-Z_, ()\x60\"]+) ON " + identifier + "\\." + identifier + " TO \\S", "i");

function auditRuntimeGrants(rows, { phase, roles, verificationEnabled = false, farmManagement = false }) {
  if (roles !== "NONE" || !["before", "after-pending", "after", "owners"].includes(phase) || !Array.isArray(rows)) {
    return { ok: false };
  }
  const grants = new Map();
  let usage = false;
  for (const row of rows) {
    const statement = Object.values(row ?? {})[0];
    if (typeof statement !== "string" || /\bWITH GRANT OPTION\b/i.test(statement)) return { ok: false };
    if (/^GRANT USAGE ON \*\.\* TO \S/i.test(statement)) {
      if (usage) return { ok: false };
      usage = true;
      continue;
    }
    const match = tableGrant.exec(statement);
    if (!match || (match[2] ?? match[3] ?? match[4]) !== schema) return { ok: false };
    const table = match[5] ?? match[6] ?? match[7];
    if (grants.has(table) || (!Object.hasOwn(baseGrants, table) && ![pilot, pendingRegistrationTable, passwordResetTable, ...managementTables].includes(table))) return { ok: false };
    const privileges = match[1].split(",").map(value => value.trim());
    if (privileges.some(value => !/^[A-Z]+$/i.test(value) && !passwordUpdate.test(value))) return { ok: false };
    grants.set(table, privileges.map(value => passwordUpdate.test(value) ? "UPDATE(password_hash)" : value.toUpperCase()).sort());
  }
  const required = { ...baseGrants };
  if (phase === "owners") required.irrigation_simulations = ["INSERT", "SELECT"];
  if (verificationEnabled || grants.has(pendingRegistrationTable)) required[pendingRegistrationTable] = emailTableGrants;
  if (verificationEnabled || grants.has(passwordResetTable)) required[passwordResetTable] = emailTableGrants;
  if (verificationEnabled || grants.get("users")?.includes("UPDATE(password_hash)")) {
    required.users = [...baseGrants.users, "UPDATE(password_hash)"];
  }
  for (const table of managementTables) {
    if (farmManagement || grants.has(table)) required[table] = table === "tareas_historial" ? ["INSERT", "SELECT"] : managementGrants;
  }
  for (const [table, expected] of Object.entries(required)) {
    const actual = grants.get(table);
    if (actual?.length !== expected.length || expected.some((value, i) => value !== actual[i])) return { ok: false };
  }
  if (phase === "owners") return { ok: !grants.has(pilot) };
  const actualPilot = grants.get(pilot) ?? [];
  if (phase === "before" && grants.has(pilot)) return { ok: false };
  if (actualPilot.some(value => !pilotGrants.includes(value)) ||
      new Set(actualPilot).size !== actualPilot.length) return { ok: false };
  const missing = ["SELECT", "INSERT"].filter(value => !actualPilot.includes(value));
  return phase === "after" && missing.length ? { ok: false } : { ok: true, missing };
}

module.exports = { auditRuntimeGrants };
