const observationCategories = ["cultivo", "hidrico", "humedad", "plagas", "enfermedades", "malezas",
  "nutricion", "clima", "riego", "mantenimiento", "visita", "otra"];
const treatmentCategories = ["fertilizacion", "fungicida", "insecticida", "herbicida", "control_biologico",
  "fitosanitario", "enmienda", "otro"];
const observations = {
  table: "observaciones_campo", categories: observationCategories, search: "titulo",
  text: { titulo: ["titulo", 120, true], descripcion: ["descripcion", 3000, true],
    estadoCultivo: ["estado_cultivo", 120], problema: ["problema", 1500], recomendacion: ["recomendacion", 1500], accion: ["accion", 1500] },
  extra: ["importancia", "revisionEn"],
};
const treatments = {
  table: "tratamientos_finca", categories: treatmentCategories, search: "producto",
  text: { producto: ["producto", 160, true], principioActivo: ["principio_activo", 160], objetivo: ["objetivo", 500],
    metodo: ["metodo", 120], responsable: ["responsable", 120], observaciones: ["observaciones", 2000] },
  extra: ["dosis", "unidadDosis", "superficieHa", "cantidadTotal", "unidadTotal", "carenciaDias", "reingresoHoras",
    "observacionId", "tareaId"],
};
const units = ["l", "ml", "kg", "g"];

function createFieldRecordOperations(db, h) {
  const datetime = (value, field) => h.dateField(value, field);
  const optionalUnit = (value, allowed, field) => value == null ? null : h.choice(value, allowed, field);
  function interval(value, field) {
    if (value == null) return null;
    if (!Number.isInteger(value) || value < 0 || value > 3650) h.invalid(field, "Ingresá un intervalo entero entre 0 y 3650.");
    return value;
  }
  function parseValues(config, body, create, now) {
    h.objectInput(body, ["realizadoEn", "sectorId", "categoria", ...Object.keys(config.text), ...config.extra, ...(create ? ["registroId"] : [])]);
    const realizado = h.dateField(body.realizadoEn, "realizadoEn", true);
    if (realizado > now) h.invalid("realizadoEn", "Ingresá la fecha de una actividad ya realizada.");
    const common = {
      realizado_en: realizado, sector_id: h.idField(body.sectorId, "sectorId"),
      categoria: h.choice(body.categoria, config.categories, "categoria"),
    };
    for (const [field, [column, length, required]] of Object.entries(config.text)) {
      common[column] = h.textField(body[field], field, length, required);
    }
    if (config === observations) {
      const review = datetime(body.revisionEn, "revisionEn");
      if (review && review < realizado) h.invalid("revisionEn", "La revisión debe ser posterior a la observación.");
      return { ...common, importancia: h.choice(body.importancia ?? "media", ["baja", "media", "alta", "urgente"], "importancia"), revision_en: review };
    }
    const dose = h.decimalField(body.dosis, "dosis", 1e9);
    const total = h.decimalField(body.cantidadTotal, "cantidadTotal", 1e9);
    const doseUnit = optionalUnit(body.unidadDosis, [...units, "l/ha", "ml/ha", "kg/ha", "g/ha"], "unidadDosis");
    const totalUnit = optionalUnit(body.unidadTotal, units, "unidadTotal");
    if ((dose === null) !== (doseUnit === null)) h.invalid("unidadDosis", "Completá la dosis y su unidad juntas.");
    if ((total === null) !== (totalUnit === null)) h.invalid("unidadTotal", "Completá la cantidad y su unidad juntas.");
    return { ...common, dosis: dose, unidad_dosis: doseUnit, cantidad_total: total, unidad_total: totalUnit,
      superficie_ha: h.decimalField(body.superficieHa, "superficieHa", 1e9),
      carencia_dias: interval(body.carenciaDias, "carenciaDias"), reingreso_horas: interval(body.reingresoHoras, "reingresoHoras"),
      observacion_id: h.idField(body.observacionId, "observacionId"), tarea_id: h.idField(body.tareaId, "tareaId") };
  }

  function data(config, row) {
    const common = { id: row.id, realizadoEn: h.iso(row.realizado_en), sectorId: row.sector_id, sectorNombre: row.sector_nombre ?? null, categoria: row.categoria };
    for (const [field, [column]] of Object.entries(config.text)) common[field] = row[column];
    if (config === observations) return { ...common, importancia: row.importancia, revisionEn: h.iso(row.revision_en),
      autorId: row.autor_id, autor: row.autor_nombre ?? null, tareaId: row.tarea_id ?? null, estadoTarea: row.estado_tarea ?? null };
    const ending = (value, multiplier) => value == null ? null : h.iso(new Date(row.realizado_en.getTime() + value * multiplier));
    return { ...common, dosis: h.optionalNumber(row.dosis), unidadDosis: row.unidad_dosis, superficieHa: h.optionalNumber(row.superficie_ha),
      cantidadTotal: h.optionalNumber(row.cantidad_total), unidadTotal: row.unidad_total, carenciaDias: row.carencia_dias,
      reingresoHoras: row.reingreso_horas, carenciaHasta: ending(row.carencia_dias, 86400000), reingresoHasta: ending(row.reingreso_horas, 3600000),
      observacionId: row.observacion_id, tareaId: row.tarea_id };
  }

  function rows(config, connection, fincaId) {
    const sector = connection("sectores_finca").select("nombre").whereColumn("id", config.table + ".sector_id").as("sector_nombre");
    const query = connection(config.table).where({ [config.table + ".finca_id"]: fincaId }).select(config.table + ".*", sector);
    if (config === observations) {
      const author = connection("users").select("nombre").whereColumn("id", "observaciones_campo.autor_id").as("autor_nombre");
      query.leftJoin("tareas_finca", "tareas_finca.observacion_id", config.table + ".id")
        .select("tareas_finca.id as tarea_id", "tareas_finca.estado as estado_tarea", author);
    }
    return query;
  }

  async function list(config, userId, fincaId, query) {
    h.knownFields(query, ["pagina", "sectorId", "categoria", "desde", "hasta", "q"], "query");
    const page = h.pageFrom(query.pagina);
    await h.owned(db, userId, fincaId);
    const lookup = rows(config, db, fincaId);
    const sector = h.queryId(query.sectorId, "sectorId");
    if (sector) lookup.where(config.table + ".sector_id", sector);
    if (query.categoria !== undefined) lookup.where(config.table + ".categoria", h.choice(query.categoria, config.categories, "categoria"));
    h.likeText(lookup, config.table + "." + config.search, h.textField(query.q, "q", 160));
    const from = h.wateringDateBoundary(query.desde, "desde"), through = h.wateringDateBoundary(query.hasta, "hasta", true);
    if (from && through && from > through) h.invalid("hasta", "Revisá el rango de fechas.");
    if (from) lookup.where("realizado_en", ">=", from);
    if (through) lookup.where("realizado_en", "<=", through);
    const found = await lookup.orderBy("realizado_en", "desc").orderBy(config.table + ".id", "desc")
      .offset((page - 1) * h.PAGE_SIZE).limit(h.PAGE_SIZE + 1);
    return { items: found.slice(0, h.PAGE_SIZE).map(row => data(config, row)), page, hasMore: found.length > h.PAGE_SIZE };
  }
  async function read(config, connection, fincaId, id) {
    const row = await rows(config, connection, fincaId).where(config.table + ".id", id).first();
    if (!row) h.notFound();
    return row;
  }
  async function validateLinks(config, trx, fincaId, farm, record, previous, replay = false) {
    const sector = await h.validateSector(trx, fincaId, record.sector_id, previous?.sector_id);
    if (config === treatments) {
      if (!replay && record.superficie_ha !== null) {
        if (farm.superficie_ha != null && record.superficie_ha > Number(farm.superficie_ha)) {
          h.invalid("superficieHa", "La superficie tratada no puede superar la superficie total de la finca.");
        }
        if (sector && record.superficie_ha > Number(sector.superficie_ha)) {
          h.invalid("superficieHa", "La superficie tratada no puede superar la superficie del sector.");
        }
      }
      if (record.observacion_id) await read(observations, trx, fincaId, record.observacion_id);
      if (record.tarea_id && !await trx("tareas_finca").where({ finca_id: fincaId, id: record.tarea_id }).first("id")) h.notFound();
    }
  }
  async function create(config, userId, fincaId, body) {
    const now = h.now(), record = parseValues(config, body, true, now), key = h.keyField(body.registroId);
    if (config === observations) record.autor_id = userId;
    return h.withinFarm(userId, fincaId, async (trx, farm) => {
      const existing = await h.findByKey(trx, config.table, fincaId, key);
      await validateLinks(config, trx, fincaId, farm, record, existing, Boolean(existing));
      const id = await h.insertOnce(trx, config.table, fincaId, key, record, now);
      return data(config, await read(config, trx, fincaId, id));
    });
  }
  async function edit(config, userId, fincaId, id, body) {
    const now = h.now(), record = parseValues(config, body, false, now);
    return h.withinFarm(userId, fincaId, async (trx, farm) => {
      const previous = await read(config, trx, fincaId, id);
      await validateLinks(config, trx, fincaId, farm, record, previous);
      await trx(config.table).where({ finca_id: fincaId, id }).update({ ...record, actualizado_en: now });
      return data(config, await read(config, trx, fincaId, id));
    });
  }
  async function taskFromObservation(userId, fincaId, id, body) {
    h.objectInput(body, ["registroId"]);
    const key = h.keyField(body.registroId), now = h.now();
    return h.withinFarm(userId, fincaId, async trx => {
      const observation = await read(observations, trx, fincaId, id);
      if (observation.tarea_id) return data(observations, observation);
      await h.validateSector(trx, fincaId, observation.sector_id);
      await h.insertOnce(trx, "tareas_finca", fincaId, key, {
        titulo: observation.titulo, tipo: "general", categoria: "inspeccion", prioridad: observation.importancia,
        descripcion: observation.accion ?? observation.recomendacion ?? observation.descripcion.slice(0, 1500),
        sector_id: observation.sector_id, observacion_id: id, programada_en: observation.revision_en,
      }, now);
      return data(observations, await read(observations, trx, fincaId, id));
    });
  }
  const readOwned = config => async (userId, fincaId, id) => {
    await h.owned(db, userId, fincaId);
    return data(config, await read(config, db, fincaId, id));
  };
  return {
    listObservations: list.bind(null, observations), createObservation: create.bind(null, observations),
    editObservation: edit.bind(null, observations), readObservation: readOwned(observations), taskFromObservation,
    listTreatments: list.bind(null, treatments), createTreatment: create.bind(null, treatments),
    editTreatment: edit.bind(null, treatments), readTreatment: readOwned(treatments),
  };
}

module.exports = { createFieldRecordOperations };
