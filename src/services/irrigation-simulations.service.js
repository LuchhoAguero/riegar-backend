const { createHash } = require("node:crypto");
const { ACTIVE_DESCRIPTOR, resolveActiveDescriptor } = require("./irrigation-simulations.versions");
const persistence = require("./irrigation-simulations.persistence");
const { validId, normalizeName, validatePagination } = require("./irrigation-simulations.mapper");
const { mapCalculationToSnapshotVersioned, mapStoredDetailVersioned, mapHistorySummaryVersioned } = require("./irrigation-simulations.versioned-mapper");

function fingerprint(name, input, irrigatedAt) {
  const fields = irrigatedAt === undefined ? [name, input] : [name, input, irrigatedAt];
  const canonical = JSON.stringify(fields, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return createHash("sha256").update(canonical).digest("hex");
}

// Explicit dependency, no framework or import of live DB configuration.
function createIrrigationSimulationService(knex, { descriptor = ACTIVE_DESCRIPTOR, calculate, now = () => new Date(), limitPilotSave = false } = {}) {
  const active = resolveActiveDescriptor(descriptor);
  const runCalculation = calculate ?? active.calculate;
  async function create({ userId, fincaId, name, canonicalInput, fieldRecordId, irrigatedAt, riegoId, sectorId }) {
    validId(userId, "userId"); validId(fincaId, "fincaId");
    return knex.transaction(async trx => {
      const farm = await persistence.findOwnedFarm(trx, userId, fincaId, fieldRecordId ? "exclusive" : true);
      if (!farm) return { kind: "FARM_NOT_FOUND" };
      const watering = riegoId === undefined ? null : await trx("riegos").where({ id: riegoId, finca_id: fincaId }).whereNull("anulado_en").first("id", "realizado_en", "sector_id");
      if (riegoId !== undefined && !watering) return { kind: "FARM_NOT_FOUND" };
      if (sectorId && !await trx("sectores_finca").where({ id: sectorId, finca_id: fincaId }).whereNull("archivado_en").first("id")) {
        return { kind: "FARM_NOT_FOUND" };
      }
      const linkedSector = sectorId ?? watering?.sector_id;
      const normalizedName = normalizeName(name);
      const fieldValues = fieldRecordId ? {
        field_record_id: fieldRecordId,
        field_record_hash: fingerprint(normalizedName, canonicalInput, irrigatedAt),
      } : {};
      if (fieldRecordId) {
        const saved = await persistence.findFieldSnapshot(trx, { userId, fincaId, fieldRecordId });
        if (saved) return saved.field_record_hash === fieldValues.field_record_hash
          ? { kind: "SUCCESS", snapshot: mapStoredDetailVersioned(saved) }
          : { kind: "FIELD_RECORD_CONFLICT" };
      }
      const result = runCalculation(canonicalInput);
      if (!result.ok) return { kind: "MODEL_ERROR", errors: result.errors };
      const snapshot = mapCalculationToSnapshotVersioned({ fincaId, name: normalizedName, calculationResult: result, createdAt: now() }, { descriptor: active });
      if (limitPilotSave && !await persistence.reservePilotSave(trx, userId)) {
        return { kind: "PILOT_ALREADY_SAVED" };
      }
      const id = await persistence.insertSnapshot(trx, {
        ...snapshot, ...fieldValues, ...(irrigatedAt && { field_irrigated_at: new Date(irrigatedAt) }),
        ...(watering && { riego_id: watering.id, field_irrigated_at: watering.realizado_en }),
        ...(linkedSector && { sector_id: linkedSector }),
      });
      const row = await persistence.findSnapshot(trx, { userId, fincaId, simulationId: id });
      if (!row) throw new Error("Snapshot insertado no recuperable dentro de la transacción.");
      return { kind: "SUCCESS", snapshot: mapStoredDetailVersioned(row) };
    });
  }
  async function history({ userId, fincaId, ...pagination }) {
    validId(userId, "userId"); validId(fincaId, "fincaId");
    const { limit, cursor } = validatePagination(pagination);
    if (!await persistence.findOwnedFarm(knex, userId, fincaId)) return { kind: "FARM_NOT_FOUND" };
    const rows = await persistence.listVersionedSnapshots(knex, { userId, fincaId, limit, cursor });
    const hasMore = rows.length > limit, page = rows.slice(0, limit);
    const items = page.map(mapHistorySummaryVersioned), last = items.at(-1);
    return { kind: "SUCCESS", items, pagination: { limit, hasMore,
      nextCursor: hasMore ? { createdAt: last.simulation.createdAt, id: last.simulation.id } : null } };
  }
  async function detail({ userId, fincaId, simulationId }) {
    validId(userId, "userId"); validId(fincaId, "fincaId"); validId(simulationId, "simulationId");
    if (!await persistence.findOwnedFarm(knex, userId, fincaId)) return { kind: "FARM_NOT_FOUND" };
    const row = await persistence.findSnapshot(knex, { userId, fincaId, simulationId });
    return row ? { kind: "SUCCESS", snapshot: mapStoredDetailVersioned(row) } : { kind: "SIMULATION_NOT_FOUND" };
  }
  async function recent(userId) {
    validId(userId, "userId");
    const rows = await persistence.listRecentSnapshots(knex, userId, 5);
    return rows.map(row => ({ ...mapHistorySummaryVersioned(row), farmName: row.farm_name }));
  }
  async function overview({ userId, fincaId }) {
    validId(userId, "userId");
    validId(fincaId, "fincaId");
    if (!await persistence.findOwnedFarm(knex, userId, fincaId)) return { kind: "FARM_NOT_FOUND" };
    const rows = await persistence.farmSimulationOverview(knex, { userId, fincaId, limit: 5 });
    const first = rows[0];
    const count = first ? Number(first.simulation_count) : 0;
    const averageEfficiencyPct = first ? Number(first.average_efficiency_pct ?? NaN) : null;
    if (!Number.isSafeInteger(count) || count < rows.length ||
        (first && (!Number.isFinite(averageEfficiencyPct) || averageEfficiencyPct < 0 || averageEfficiencyPct > 100))) {
      throw new Error("Resumen de simulaciones inválido.");
    }
    return { kind: "SUCCESS", overview: { count, averageEfficiencyPct, items: rows.map(mapHistorySummaryVersioned) } };
  }
  return { create, history, detail, recent, overview };
}
module.exports = { createIrrigationSimulationService };
