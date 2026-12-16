const fields = ["nombre", "codigo", "superficieHa", "cultivo", "variedad", "sistemaRiego", "implantacion", "estadoProductivo", "tipoSuelo", "observaciones"];

function createSectorOperations(db, h) {
  function values(body, create) {
    h.objectInput(body, create ? [...fields, "registroId"] : fields);
    const area = h.decimalField(body.superficieHa, "superficieHa", 1e9);
    if (area === null) h.invalid("superficieHa", "Ingresá la superficie del sector.");
    return {
      nombre: h.textField(body.nombre, "nombre", 120, true),
      codigo: h.textField(body.codigo, "codigo", 32),
      superficie_ha: area,
      cultivo: h.textField(body.cultivo, "cultivo", 120, true),
      variedad: h.textField(body.variedad, "variedad", 120),
      sistema_riego: h.textField(body.sistemaRiego, "sistemaRiego", 120),
      implantacion: h.dayField(body.implantacion, "implantacion"),
      estado_productivo: h.choice(body.estadoProductivo ?? "produccion", ["implantacion", "produccion", "descanso", "otro"], "estadoProductivo"),
      tipo_suelo: h.textField(body.tipoSuelo, "tipoSuelo", 120),
      observaciones: h.textField(body.observaciones, "observaciones", 1500),
    };
  }

  function data(row) {
    return {
      id: row.id, nombre: row.nombre, codigo: row.codigo, superficieHa: Number(row.superficie_ha),
      cultivo: row.cultivo, variedad: row.variedad, sistemaRiego: row.sistema_riego,
      implantacion: row.implantacion instanceof Date ? h.iso(row.implantacion).slice(0, 10) : row.implantacion,
      estadoProductivo: row.estado_productivo, tipoSuelo: row.tipo_suelo, observaciones: row.observaciones,
      archivadoEn: h.iso(row.archivado_en), creadoEn: h.iso(row.creado_en), actualizadoEn: h.iso(row.actualizado_en),
      ultimoRiegoEn: h.iso(row.ultimo_riego_en),
    };
  }

  async function get(trx, fincaId, id) {
    const row = await trx("sectores_finca").where({ id, finca_id: fincaId }).first();
    if (!row) h.notFound();
    return row;
  }

  async function validateSector(trx, fincaId, sectorId, previousId) {
    if (!sectorId) return null;
    const sector = await get(trx, fincaId, sectorId);
    if (sector.archivado_en && sectorId !== previousId) h.conflict("El sector está archivado. Elegí un sector activo.");
    return sector;
  }

  async function listSectors(userId, fincaId, query) {
    h.knownFields(query, ["pagina", "estado", "cultivo", "q"], "query");
    const page = h.pageFrom(query.pagina);
    const state = h.choice(query.estado ?? "activo", ["activo", "archivado", "todos"], "estado");
    const farm = await h.owned(db, userId, fincaId);
    const lookup = db("sectores_finca").where({ finca_id: fincaId });
    if (state === "activo") lookup.whereNull("archivado_en");
    if (state === "archivado") lookup.whereNotNull("archivado_en");
    h.likeText(lookup, "nombre", h.textField(query.q, "q", 120));
    h.likeText(lookup, "cultivo", h.textField(query.cultivo, "cultivo", 120));
    const last = db("riegos").max("realizado_en").whereNull("anulado_en").whereColumn("sector_id", "sectores_finca.id").as("ultimo_riego_en");
    const [rows, active] = await Promise.all([
      lookup.select("sectores_finca.*", last).orderBy("nombre").orderBy("id")
        .offset((page - 1) * h.PAGE_SIZE).limit(h.PAGE_SIZE + 1),
      db("sectores_finca").where({ finca_id: fincaId }).whereNull("archivado_en")
        .sum({ superficie: "superficie_ha" }).count({ total: "*" }).first(),
    ]);
    const declared = h.optionalNumber(farm.superficie_ha);
    const registered = Number(active.superficie ?? 0);
    const available = declared === null ? null : Math.round((declared - registered) * 1000) / 1000;
    return { items: rows.slice(0, h.PAGE_SIZE).map(data), page, hasMore: rows.length > h.PAGE_SIZE,
      totalActivos: Number(active.total), superficieRegistrada: registered, superficieDisponible: available };
  }

  async function readSector(userId, fincaId, id) {
    await h.owned(db, userId, fincaId);
    return data(await get(db, fincaId, id));
  }

  async function createSector(userId, fincaId, body) {
    const record = values(body, true), key = h.keyField(body.registroId), timestamp = h.now();
    return h.withinFarm(userId, fincaId, async trx => {
      const id = await h.insertOnce(trx, "sectores_finca", fincaId, key, record, timestamp);
      return data(await get(trx, fincaId, id));
    });
  }

  async function editSector(userId, fincaId, id, body) {
    const record = values(body, false), timestamp = h.now();
    return h.withinFarm(userId, fincaId, async trx => {
      await get(trx, fincaId, id);
      await trx("sectores_finca").where({ id, finca_id: fincaId }).update({ ...record, actualizado_en: timestamp });
      return data(await get(trx, fincaId, id));
    });
  }

  async function setSectorArchived(userId, fincaId, id, body) {
    h.objectInput(body, ["archivado"]);
    if (typeof body.archivado !== "boolean") h.invalid("archivado", "Seleccioná el estado del sector.");
    return h.withinFarm(userId, fincaId, async trx => {
      const row = await get(trx, fincaId, id);
      if (Boolean(row.archivado_en) === body.archivado) return data(row);
      const timestamp = h.now();
      await trx("sectores_finca").where({ id, finca_id: fincaId }).update({
        archivado_en: body.archivado ? timestamp : null, actualizado_en: timestamp,
      });
      return data(await get(trx, fincaId, id));
    });
  }

  return { listSectors, readSector, createSector, editSector, setSectorArchived, validateSector };
}

module.exports = { createSectorOperations };
