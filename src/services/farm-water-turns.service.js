const states = ["programado", "en_curso", "finalizado", "cancelado"];
const fields = ["inicioEn", "finEn", "sectorId", "caudalLps", "fuente", "observaciones"];

function createWaterTurnOperations(db, h) {
  const data = row => ({
    id: row.id, sectorId: row.sector_id, sectorNombre: row.sector_nombre ?? null, inicioEn: h.iso(row.inicio_en), finEn: h.iso(row.fin_en),
    caudalLps: h.optionalNumber(row.caudal_lps), fuente: row.fuente, observaciones: row.observaciones,
    estado: row.estado, riegoId: row.riego_id,
  });
  async function get(trx, fincaId, id) {
    const row = await trx("turnos_agua").where({ id, finca_id: fincaId }).first();
    if (!row) h.notFound();
    return row;
  }
  function values(body, create) {
    h.objectInput(body, create ? [...fields, "registroId"] : fields);
    const start = h.dateField(body.inicioEn, "inicioEn", true);
    const end = h.dateField(body.finEn, "finEn", true);
    if (end <= start) h.invalid("finEn", "La finalización del turno debe ser posterior al inicio.");
    return { inicio_en: start, fin_en: end, sector_id: h.idField(body.sectorId, "sectorId"),
      caudal_lps: h.decimalField(body.caudalLps, "caudalLps", 1e9),
      fuente: body.fuente == null ? null : h.choice(body.fuente, h.sources, "fuente"),
      observaciones: h.textField(body.observaciones, "observaciones", 1500) };
  }
  async function listTurns(userId, fincaId, query) {
    h.knownFields(query, ["pagina", "estado"], "query");
    const page = h.pageFrom(query.pagina);
    await h.owned(db, userId, fincaId);
    const sector = db("sectores_finca").select("nombre").whereColumn("id", "turnos_agua.sector_id").as("sector_nombre");
    const turns = db("turnos_agua").where({ finca_id: fincaId }).select("turnos_agua.*", sector);
    if (query.estado !== undefined) turns.where("estado", h.choice(query.estado, states, "estado"));
    const rows = await turns.orderByRaw("estado IN ('programado','en_curso') DESC").orderBy("inicio_en")
      .orderBy("id").offset((page - 1) * h.PAGE_SIZE).limit(h.PAGE_SIZE + 1);
    return { items: rows.slice(0, h.PAGE_SIZE).map(data), page, hasMore: rows.length > h.PAGE_SIZE };
  }
  async function createTurn(userId, fincaId, body) {
    const record = values(body, true), key = h.keyField(body.registroId), now = h.now();
    return h.withinFarm(userId, fincaId, async trx => {
      const original = record.sector_id && await h.findByKey(trx, "turnos_agua", fincaId, key);
      await h.validateSector(trx, fincaId, record.sector_id, original?.sector_id);
      return data(await get(trx, fincaId, await h.insertOnce(trx, "turnos_agua", fincaId, key, record, now)));
    });
  }
  async function editTurn(userId, fincaId, id, body) {
    const record = values(body, false);
    return h.withinFarm(userId, fincaId, async trx => {
      const turn = await get(trx, fincaId, id);
      if (turn.estado !== "programado") h.conflict("Solo se puede editar un turno programado.");
      await h.validateSector(trx, fincaId, record.sector_id, turn.sector_id);
      await trx("turnos_agua").where({ id, finca_id: fincaId }).update({ ...record, actualizado_en: h.now() });
      return data(await get(trx, fincaId, id));
    });
  }
  async function changeTurn(userId, fincaId, id, body) {
    h.objectInput(body, ["estado", "riego"]);
    const state = h.choice(body.estado, ["en_curso", "finalizado", "cancelado"], "estado");
    if ((state === "finalizado") !== Boolean(body.riego)) h.invalid("riego", "Confirmá los datos del riego ejecutado para finalizar el turno.");
    const now = h.now();
    const key = body.riego && h.keyField(body.riego.registroId);
    const watering = body.riego && h.wateringValues(body.riego, now, true);
    return h.withinFarm(userId, fincaId, async trx => {
      const turn = await get(trx, fincaId, id);
      if (watering && watering.sector_id === undefined && turn.sector_id !== null) watering.sector_id = turn.sector_id;
      if (turn.estado === state) {
        if (watering) {
          const saved = await h.findByKey(trx, "riegos", fincaId, key);
          if (saved?.id !== turn.riego_id || saved.registro_hash !== h.fingerprint(watering)) h.conflict("El turno ya tiene un riego vinculado.");
        }
        return data(turn);
      }
      if (!["programado", "en_curso"].includes(turn.estado)) h.conflict("El turno ya está cerrado.");
      if (watering) await h.validateSector(trx, fincaId, watering.sector_id, turn.sector_id);
      const riegoId = watering ? await h.insertOnce(trx, "riegos", fincaId, key, watering, now) : null;
      await trx("turnos_agua").where({ id, finca_id: fincaId }).update({ estado: state, riego_id: riegoId, actualizado_en: now });
      return data(await get(trx, fincaId, id));
    });
  }

  return { listTurns, createTurn, editTurn, changeTurn };
}

module.exports = { createWaterTurnOperations };
