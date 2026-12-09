const { test } = require("node:test");
const assert = require("node:assert/strict");
const knex = require("knex");
const { postInput } = require("../src/routes/irrigation-simulations.http");
const { ACTIVE_V2 } = require("../src/services/irrigation-simulations.versions");
const { auditRuntimeGrants } = require("../src/staging-runtime-grants");
const { createFarmManagementService } = require("../src/services/farm-management.service");
const golden = require("./fixtures/irrigation-v2-golden");

test("the canonical watering supplies the simulation date and must be explicitly enabled", () => {
  const body = { ...golden.input, riegoId: 23 };
  assert.throws(() => postInput(body, ACTIVE_V2), { code: "INVALID_REQUEST" });
  const flags = { wateringLink: true, irrigationDate: true, fieldSync: true };
  assert.equal(postInput(body, ACTIVE_V2, flags).riegoId, 23);
  assert.throws(() => postInput({ ...body, irrigatedAt: "2026-12-08T12:00:00.000Z" }, ACTIVE_V2, flags), { field: "body.riegoId" });
  assert.throws(() => postInput({ ...body, fieldRecordId: "c0b61e74-b219-47f2-9155-6437b3fd115a" }, ACTIVE_V2, flags), { field: "body.riegoId" });
  assert.throws(() => postInput({ ...body, riegoId: 0 }, ACTIVE_V2, flags), { field: "body.riegoId" });
});

test("management in staging requires scoped read/write grants and rejects destructive privileges", () => {
  const grant = (table, operations) => ({ grant: `GRANT ${operations} ON \`riegar_academic_staging\`.\`${table}\` TO 'riegar_staging_runtime'@'%'` });
  const existing = [
    { grant: "GRANT USAGE ON *.* TO 'riegar_staging_runtime'@'%'" },
    grant("users", "SELECT, INSERT"),
    grant("fincas", "SELECT, INSERT, UPDATE, DELETE"),
    grant("calculos", "SELECT, INSERT, UPDATE, DELETE"),
    grant("irrigation_simulations", "SELECT, INSERT"),
  ];
  const settings = { phase: "owners", roles: "NONE", farmManagement: true };
  const watering = grant("riegos", "SELECT, INSERT, UPDATE");
  const tasks = grant("tareas_finca", "SELECT, INSERT, UPDATE");
  const newTables = ["sectores_finca", "turnos_agua", "observaciones_campo", "tratamientos_finca"]
    .map(table => grant(table, "SELECT, INSERT, UPDATE"));
  newTables.push(grant("tareas_historial", "SELECT, INSERT"));
  assert.equal(auditRuntimeGrants(existing, settings).ok, false);
  assert.equal(auditRuntimeGrants([...existing, watering], settings).ok, false);
  assert.equal(auditRuntimeGrants([...existing, watering, tasks, ...newTables], settings).ok, true);
  assert.equal(auditRuntimeGrants([...existing, watering, ...newTables, grant("tareas_finca", "SELECT, INSERT, UPDATE, DELETE")], settings).ok, false);
});

test("watering filters use inclusive Buenos Aires dates and apply before pagination", async t => {
  const db = knex({ client: "mysql2" });
  t.after(() => db.destroy());
  const queries = [];
  db.client.runner = builder => ({ run: async () => {
    const query = builder.toSQL();
    queries.push(query);
    return queries.length === 1 ? { id: 9 } : [];
  } });
  const service = createFarmManagementService(db);
  const filters = { pagina: "2", desde: "2026-12-08", hasta: "2026-12-08", sector: "  Lote 2%_  " };
  assert.deepEqual(await service.listWaterings(7, 9, filters), { items: [], page: 2, hasMore: false });
  assert.deepEqual(queries[0].bindings.slice(0, 2), [9, 7]);
  assert.match(queries[1].sql, /riegos.sector COLLATE utf8mb4_0900_ai_ci LIKE \? ESCAPE '!'.*order by.*limit \? offset \?/);
  assert.match(queries[1].sql, /sectores_finca.nombre COLLATE utf8mb4_0900_ai_ci LIKE \? ESCAPE '!'/);
  assert.deepEqual(queries[1].bindings, [9, new Date("2026-12-08T03:00:00.000Z"),
    new Date("2026-12-09T02:59:59.999Z"), "%Lote 2!%!_%", "%Lote 2!%!_%", 21, 20]);
});

test("watering filters reject invalid dates, inverted periods, and repeated parameters", async () => {
  const service = createFarmManagementService(() => assert.fail("Invalid filters must stop before querying the database"));
  const invalidFilters = [
    [{ desde: "2026-02-30" }, "desde"],
    [{ desde: "2026-12-09", hasta: "2026-12-08" }, "hasta"],
    [{ sector: ["Norte", "Sur"] }, "sector"],
  ];
  for (const [query, field] of invalidFilters) {
    await assert.rejects(() => service.listWaterings(7, 9, query), { status: 400, field });
  }
});
