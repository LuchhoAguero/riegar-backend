// Specific Knex queries. The caller supplies the connection/transaction.
const HISTORY_COLUMNS = Object.freeze(["id", "finca_id", "name", "created_at", "model_version", "contract_version",
  "source_hash", "target_depth_mm", "applied_volume_l", "application_efficiency_pct", "diagnostics"]);
// Opt-in only after schema expansion. Legacy callers keep the original query.
const VERSIONED_HISTORY_COLUMNS = Object.freeze([...HISTORY_COLUMNS, "furrow_count", "total_applied_volume_l", "model_metadata", "field_irrigated_at"]);
async function insertSnapshot(trx, snapshot) {
  // Knex/mysql2 text queries do not infer JSON column types from JS bindings.
  // Serialize exactly once here, after the mapper has validated JSON data.
  if (!snapshot.model_metadata || typeof snapshot.model_metadata !== "object" || Array.isArray(snapshot.model_metadata) || !Array.isArray(snapshot.diagnostics)) throw new TypeError("JSON de snapshot requiere objeto/array, sin serialización previa.");
  const [id] = await trx("irrigation_simulations").insert({ ...snapshot,
    model_metadata: JSON.stringify(snapshot.model_metadata), diagnostics: JSON.stringify(snapshot.diagnostics) });
  return id;
}
async function reservePilotSave(trx, userId) {
  try {
    await trx("irrigation_pilot_saves").insert({ user_id: userId });
    return true;
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return false;
    throw error;
  }
}
function findOwnedFarm(db, userId, fincaId, lock = false) {
  const query = db("fincas").where({ id: fincaId, user_id: userId });
  if (lock === "exclusive") query.forUpdate();
  else if (lock) query.forShare();
  return query.first();
}
function ownedSimulationRows(db, { userId, fincaId }) {
  return db("irrigation_simulations as s").join("fincas as f", "s.finca_id", "f.id")
    .where({ "s.finca_id": fincaId, "f.user_id": userId });
}
function historyQuery(db, { userId, fincaId, limit, cursor }, columns) {
  const query = ownedSimulationRows(db, { userId, fincaId }).select(columns.map(column => `s.${column}`));
  if (cursor) query.andWhere(function () {
    this.where("s.created_at", "<", cursor.createdAt).orWhere(function () {
      this.where("s.created_at", "=", cursor.createdAt).andWhere("s.id", "<", cursor.id);
    });
  });
  return query.orderBy("s.created_at", "desc").orderBy("s.id", "desc").limit(limit + 1);
}
function listSnapshots(db, options) { return historyQuery(db, options, HISTORY_COLUMNS); }
function listVersionedSnapshots(db, options) { return historyQuery(db, options, VERSIONED_HISTORY_COLUMNS); }
function farmSimulationOverview(db, { userId, fincaId, limit }) {
  const totals = db.raw("count(*) over () as ??, avg(??) over () as ??", [
    "simulation_count", "s.application_efficiency_pct", "average_efficiency_pct",
  ]);
  return ownedSimulationRows(db, { userId, fincaId })
    .select([...VERSIONED_HISTORY_COLUMNS.map(column => `s.${column}`), totals])
    .orderBy("s.created_at", "desc").orderBy("s.id", "desc").limit(limit);
}
function listRecentSnapshots(db, userId, limit) {
  return db("irrigation_simulations as s").join("fincas as f", "s.finca_id", "f.id")
    .where({ "f.user_id": userId })
    .select([...VERSIONED_HISTORY_COLUMNS.map(column => `s.${column}`), "f.nombre_finca as farm_name"])
    .orderBy("s.created_at", "desc").orderBy("s.id", "desc").limit(limit);
}
function findSnapshot(db, { userId, fincaId, simulationId }) {
  return db("irrigation_simulations as s").join("fincas as f", "s.finca_id", "f.id")
    .where({ "s.id": simulationId, "s.finca_id": fincaId, "f.user_id": userId }).select("s.*").first();
}
function findFieldSnapshot(db, { userId, fincaId, fieldRecordId }) {
  return ownedSimulationRows(db, { userId, fincaId }).where({ "s.field_record_id": fieldRecordId }).select("s.*").first();
}
module.exports = { insertSnapshot, reservePilotSave, findOwnedFarm, listSnapshots, listVersionedSnapshots, farmSimulationOverview, listRecentSnapshots, findSnapshot, findFieldSnapshot, HISTORY_COLUMNS, VERSIONED_HISTORY_COLUMNS };
