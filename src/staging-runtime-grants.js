const schema = "riegar_academic_staging";
const baseGrants = Object.freeze({
  users: ["INSERT", "SELECT"],
  fincas: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  calculos: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  irrigation_simulations: ["SELECT"],
});
const pilot = "irrigation_pilot_saves";
const pilotGrants = ["INSERT", "SELECT"];
// Paired identifiers follow the same explicit-table grammar as the 04C audit.
const identifier = "(?:\x60([a-z0-9_]+)\x60|\"([a-z0-9_]+)\"|([a-z0-9_]+))";
const tableGrant = new RegExp("^GRANT ([A-Z, ]+) ON " + identifier + "\\." + identifier + " TO \\S", "i");

function auditRuntimeGrants(rows, { phase, roles }) {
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
    if (grants.has(table) || (!Object.hasOwn(baseGrants, table) && table !== pilot)) return { ok: false };
    grants.set(table, match[1].split(",").map(value => value.trim().toUpperCase()).sort());
  }
  const required = phase === "owners" ? { ...baseGrants, irrigation_simulations: ["INSERT", "SELECT"] } : baseGrants;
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
