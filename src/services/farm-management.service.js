const { createHash, randomUUID } = require("node:crypto");
const { findOwnedFarm } = require("./irrigation-simulations.persistence");
const { HttpInputError, knownFields } = require("../routes/irrigation-simulations.http");
const { createSectorOperations } = require("./farm-sectors.service");
const { createWaterTurnOperations } = require("./farm-water-turns.service");
const { createFieldRecordOperations } = require("./farm-field-records.service");
const { createFarmWeatherOperations } = require("./farm-weather.service");
const { createFarmAnalytics } = require("./farm-analytics.service");

const PAGE_SIZE = 20;
const openTaskStatuses = ["pendiente", "en_progreso"];
const STATUSES = [...openTaskStatuses, "completada", "cancelada"];
const TYPES = ["general", "riego"];
const sources = ["canal", "pozo", "perforacion", "reservorio", "red", "otra"];
const priorities = ["baja", "media", "alta", "urgente"];
const taskCategories = ["riego", "plagas", "fertilizacion", "poda", "cosecha", "mantenimiento",
  "canales", "filtros", "malezas", "inspeccion", "reparaciones", "general", "otra"];
const WATERING_FIELDS = ["realizadoEn", "sector", "duracionMin", "volumenM3", "observaciones", "sectorId",
  "finalizadoEn", "sistemaRiego", "superficieHa", "caudalLps", "fuente", "metodoVolumen", "responsable"];
const TASK_FIELDS = ["titulo", "tipo", "programadaEn", "observaciones", "sectorId", "categoria", "prioridad",
  "descripcion", "limiteEn", "responsable", "frecuencia", "intervaloDias"];
const wateringCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit",
});
const secondsPerDay = 86400;
const lastMysqlDate = Date.parse("9999-12-31T23:59:59.999Z");

function fail(status, code, message, field) {
  throw Object.assign(new HttpInputError(code, field, message), { status });
}

const invalid = (field, message) => fail(400, "INVALID_FARM_MANAGEMENT_INPUT", message, field);
const notFound = () => fail(404, "RESOURCE_NOT_FOUND", "El registro no está disponible para esta finca.");
const conflict = message => fail(409, "FARM_MANAGEMENT_CONFLICT", message);

function objectInput(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("body", "El cuerpo debe ser un objeto JSON.");
  knownFields(value, allowed, "body");
}

function textField(value, field, length, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== "string") invalid(field, "Ingresá texto.");
  const clean = value.trim();
  if (required && !clean) invalid(field, "Completá este dato.");
  if ([...clean].length > length) invalid(field, "Ingresá hasta " + length + " caracteres.");
  return clean || null;
}

function dateField(value, field, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      value.slice(0, 4) < "1000" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    invalid(field, "Ingresá una fecha y hora válidas.");
  }
  return new Date(value);
}

function decimalField(value, field, max) {
  if (value == null) return null;
  const raw = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const decimal = Number(raw);
  if (!/^\d+(?:\.\d{1,3})?$/.test(raw) || decimal <= 0 || decimal >= max) {
    invalid(field, "Ingresá un número positivo con hasta tres decimales dentro del rango admitido.");
  }
  return decimal;
}

function keyField(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    invalid("registroId", "El identificador del registro no es válido.");
  }
  return value;
}

function idField(value, field) {
  if (value == null) return null;
  if (!Number.isInteger(value) || value <= 0 || value > 4294967295) invalid(field, "Seleccioná un registro válido.");
  return value;
}

function queryId(value, field) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) invalid(field, "Seleccioná un registro válido.");
  return idField(Number(value), field);
}

function dayField(value, field) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, "Ingresá una fecha válida.");
  dateField(value + "T00:00:00.000Z", field, true);
  return value;
}

function choice(value, options, field) {
  if (!options.includes(value)) invalid(field, "Seleccioná una opción válida.");
  return value;
}

function likeText(query, column, value) {
  if (value) query.whereRaw("?? COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'", [column, "%" + value.replace(/[!%_]/g, "!$&") + "%"]);
}

function selectedFields(body, rules) {
  const values = {};
  for (const [field, column, parse] of rules) {
    if (Object.hasOwn(body, field)) values[column] = parse(body[field], field);
  }
  return values;
}

const optionalChoice = (value, allowed, field) => value == null ? null : choice(value, allowed, field);
const rounded = value => Math.round(value * 1000) / 1000;

function wateringValues(body, now, create) {
  objectInput(body, create ? [...WATERING_FIELDS, "registroId"] : WATERING_FIELDS);
  const date = dateField(body.realizadoEn, "realizadoEn", true);
  if (date > now) invalid("realizadoEn", "Ingresá la hora de un riego que ya se realizó.");
  const extra = selectedFields(body, [
    ["finalizadoEn", "finalizado_en", dateField],
    ["sistemaRiego", "sistema_riego", (value, field) => textField(value, field, 120)],
    ["superficieHa", "superficie_ha", (value, field) => decimalField(value, field, 1e9)],
    ["caudalLps", "caudal_lps", (value, field) => decimalField(value, field, 1e9)],
    ["fuente", "fuente", (value, field) => optionalChoice(value, sources, field)],
    ["responsable", "responsable", (value, field) => textField(value, field, 120)],
    ["metodoVolumen", "metodo_volumen", (value, field) => optionalChoice(value, ["medido", "calculado", "estimado", "no_disponible"], field)],
  ]);
  if (extra.finalizado_en && (extra.finalizado_en <= date || extra.finalizado_en > now)) {
    invalid("finalizadoEn", "La finalización debe ser posterior al inicio y anterior o igual a la hora actual.");
  }
  const informedDuration = decimalField(body.duracionMin, "duracionMin", 1e6);
  const elapsed = extra.finalizado_en ? decimalField(rounded((extra.finalizado_en - date) / 60000), "duracionMin", 1e6) : null;
  if (informedDuration !== null && elapsed !== null && Math.abs(informedDuration - elapsed) > .001) {
    invalid("duracionMin", "La duración debe coincidir con el inicio y el fin del riego.");
  }
  const duration = informedDuration ?? elapsed;
  let volume = decimalField(body.volumenM3, "volumenM3", 1e9);
  if (extra.caudal_lps && duration && (volume === null || extra.metodo_volumen === "calculado")) {
    volume = decimalField(rounded(extra.caudal_lps * duration * 60 / 1000), "volumenM3", 1e9);
    extra.metodo_volumen = "calculado";
  } else if (extra.metodo_volumen === "calculado" && !(extra.caudal_lps && duration)) {
    invalid("metodoVolumen", "Ingresá caudal y duración para calcular el volumen.");
  }
  if (extra.metodo_volumen === "no_disponible" && volume !== null) invalid("metodoVolumen", "Indicá cómo se obtuvo el volumen informado.");
  if (["medido", "estimado"].includes(extra.metodo_volumen) && volume === null) invalid("volumenM3", "Ingresá el volumen informado.");
  return {
    realizado_en: date,
    sector: textField(body.sector, "sector", 120),
    duracion_min: duration,
    volumen_m3: volume,
    observaciones: textField(body.observaciones, "observaciones", 1500),
    ...(Object.hasOwn(body, "sectorId") && { sector_id: idField(body.sectorId, "sectorId") }),
    ...extra,
  };
}

function taskValues(body, create) {
  objectInput(body, create ? [...TASK_FIELDS, "registroId"] : TASK_FIELDS);
  if (!TYPES.includes(body.tipo)) invalid("tipo", "Elegí el tipo de tarea.");
  const programmed = dateField(body.programadaEn, "programadaEn");
  const extra = selectedFields(body, [
    ["categoria", "categoria", (value, field) => optionalChoice(value, taskCategories, field)],
    ["prioridad", "prioridad", (value, field) => choice(value, priorities, field)],
    ["descripcion", "descripcion", (value, field) => textField(value, field, 1500)],
    ["limiteEn", "limite_en", dateField],
    ["responsable", "responsable", (value, field) => textField(value, field, 120)],
    ["frecuencia", "frecuencia", (value, field) => optionalChoice(value, ["diaria", "semanal", "mensual", "intervalo"], field)],
  ]);
  if (Object.hasOwn(body, "frecuencia")) {
    extra.intervalo_dias = null;
    if (extra.frecuencia && !programmed) invalid("programadaEn", "Programá una fecha para la tarea recurrente.");
    if (extra.frecuencia === "intervalo") {
      if (!Number.isInteger(body.intervaloDias) || body.intervaloDias < 1 || body.intervaloDias > 365) {
        invalid("intervaloDias", "Ingresá entre 1 y 365 días.");
      }
      extra.intervalo_dias = body.intervaloDias;
    }
  }
  if (extra.limite_en && programmed && extra.limite_en < programmed) invalid("limiteEn", "La fecha límite debe ser posterior o igual a la programada.");
  const tipo = extra.categoria ? (extra.categoria === "riego" ? "riego" : "general") : body.tipo;
  return {
    titulo: textField(body.titulo, "titulo", 120, true),
    tipo,
    programada_en: programmed,
    observaciones: textField(body.observaciones, "observaciones", 1500),
    ...(Object.hasOwn(body, "sectorId") && { sector_id: idField(body.sectorId, "sectorId") }),
    ...extra,
  };
}

function pageFrom(page = "1") {
  if (typeof page !== "string" || !/^[1-9]\d{0,6}$/.test(page)) invalid("pagina", "La página no es válida.");
  return Number(page);
}

function wateringDateBoundary(value, field, endOfDay = false) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, "Ingresá una fecha válida.");
  const midnightUtc = dateField(value + "T00:00:00.000Z", field, true).getTime() / 1000;
  const targetDay = Number(value.replaceAll("-", ""));
  let low = midnightUtc - secondsPerDay;
  let high = midnightUtc + 2 * secondsPerDay;
  // Search the local calendar boundary so historical clock changes at midnight are handled too.
  while (low < high) {
    const second = Math.floor((low + high) / 2);
    const day = Number(wateringCalendar.format(second * 1000).replaceAll("-", ""));
    if (endOfDay ? day <= targetDay : day < targetDay) low = second + 1;
    else high = second;
  }
  return new Date(endOfDay ? Math.min(low * 1000 - 1, lastMysqlDate) : low * 1000);
}

const iso = date => date?.toISOString() ?? null;
const optionalNumber = value => value == null ? null : Number(value);
const fingerprint = values => createHash("sha256").update(JSON.stringify(values)).digest("hex");

function wateringData(row) {
  return {
    id: row.id, fincaId: row.finca_id, registroId: row.registro_id,
    realizadoEn: iso(row.realizado_en), sector: row.sector, duracionMin: optionalNumber(row.duracion_min),
    volumenM3: optionalNumber(row.volumen_m3), observaciones: row.observaciones,
    simulacionId: row.simulacion_id ?? null,
    sectorId: row.sector_id ?? null, sectorNombre: row.sector_nombre ?? null,
    finalizadoEn: iso(row.finalizado_en), sistemaRiego: row.sistema_riego ?? null, superficieHa: optionalNumber(row.superficie_ha),
    caudalLps: optionalNumber(row.caudal_lps), fuente: row.fuente ?? null, metodoVolumen: row.metodo_volumen ?? null,
    responsable: row.responsable ?? null,
    anuladoEn: iso(row.anulado_en), motivoAnulacion: row.motivo_anulacion ?? null,
  };
}

function taskData(row, now) {
  return {
    id: row.id, fincaId: row.finca_id, titulo: row.titulo, tipo: row.tipo,
    programadaEn: iso(row.programada_en), observaciones: row.observaciones, estado: row.estado,
    cerradaEn: iso(row.cerrada_en), riegoId: row.riego_id,
    sectorId: row.sector_id ?? null,
    categoria: row.categoria ?? row.tipo, prioridad: row.prioridad ?? "media", descripcion: row.descripcion ?? null,
    limiteEn: iso(row.limite_en), responsable: row.responsable ?? null, observacionFinal: row.observacion_final ?? null,
    motivoCancelacion: row.motivo_cancelacion ?? null,
    frecuencia: row.frecuencia ?? null, intervaloDias: row.intervalo_dias ?? null, observacionId: row.observacion_id ?? null,
    vencida: openTaskStatuses.includes(row.estado) && (row.limite_en ?? row.programada_en) != null && (row.limite_en ?? row.programada_en) <= now,
  };
}

function wateringRows(db, fincaId) {
  const result = db("irrigation_simulations").max("id").whereColumn("riego_id", "riegos.id")
    .whereColumn("irrigation_simulations.finca_id", "riegos.finca_id").as("simulacion_id");
  const name = db("sectores_finca").select("nombre").whereColumn("id", "riegos.sector_id").as("sector_nombre");
  return db("riegos").where({ "riegos.finca_id": fincaId }).select("riegos.*", result, name);
}

function wateringIdentity(values) {
  const minute = Math.floor(values.realizado_en.getTime() / 60000) * 60000;
  return {
    minute, sector_id: values.sector_id ?? null, sector: values.sector ?? null,
    duracion_min: values.duracion_min, volumen_m3: values.volumen_m3,
  };
}

async function requireDistinctWatering(trx, fincaId, values, previous) {
  const { minute, sector, ...measurements } = wateringIdentity(values);
  const sameMinute = trx("riegos").where({ finca_id: fincaId, ...measurements }).whereNull("anulado_en")
    .whereBetween("realizado_en", [new Date(minute), new Date(minute + 59999)]);
  if (measurements.sector_id === null) sameMinute.where("sector", sector);
  // Leave historical duplicates editable when the user only corrects descriptive data.
  if (previous && await sameMinute.clone().where("id", previous).first("id")) return;
  if (await sameMinute.first("id")) {
    fail(409, "DUPLICATE_WATERING", "Ya hay un riego activo con esa fecha, hora, sector, duración y volumen. Revisá el registro existente.", "realizadoEn");
  }
}

function findByKey(db, table, fincaId, key) {
  return db(table).where({ finca_id: fincaId, registro_id: key }).first();
}

async function insertOnce(db, table, fincaId, key, values, now) {
  const digest = fingerprint(values);
  const existing = await findByKey(db, table, fincaId, key);
  if (existing) {
    if (existing.registro_hash !== digest) conflict("Este intento ya está asociado a otros datos. Revisá los registros de la finca.");
    return existing.id;
  }
  const [id] = await db(table).insert({
    ...values, finca_id: fincaId, registro_id: key, registro_hash: digest, creado_en: now, actualizado_en: now,
  });
  return id;
}

async function insertWatering(trx, fincaId, key, values, now) {
  const existing = await findByKey(trx, "riegos", fincaId, key);
  if (!existing) await requireDistinctWatering(trx, fincaId, values);
  const id = await insertOnce(trx, "riegos", fincaId, key, values, now);
  if (existing?.anulado_en) {
    fail(409, "WATERING_VOIDED", "El riego de este envío está anulado. Consultá el historial de la finca.");
  }
  return id;
}

function createFarmManagementService(db, { now = () => new Date(), weatherEnabled, fetchWeather } = {}) {
  async function owned(connection, userId, fincaId, lock = false) {
    const farm = await findOwnedFarm(connection, userId, fincaId, lock);
    if (!farm) notFound();
    return farm;
  }
  const withinFarm = (userId, fincaId, run) => db.transaction(async trx => {
    const farm = await owned(trx, userId, fincaId, "exclusive");
    return run(trx, farm);
  });
  const helpers = { owned, withinFarm, now, queryId, objectInput, textField, dateField, dayField, decimalField,
    choice, idField, keyField, pageFrom, PAGE_SIZE, likeText, knownFields, invalid, notFound, conflict,
    insertOnce, findByKey, iso, optionalNumber, wateringDateBoundary };
  const sectors = createSectorOperations(db, helpers);
  const fieldRecords = createFieldRecordOperations(db, { ...helpers, validateSector: sectors.validateSector });
  const weather = createFarmWeatherOperations(db, helpers, { enabled: weatherEnabled, fetchWeather });
  const analytics = createFarmAnalytics(db, { ...helpers, cachedWeather: weather.cachedWeather });

  async function getWatering(trx, fincaId, id) {
    const row = await wateringRows(trx, fincaId).where("riegos.id", id).first();
    if (!row) notFound();
    return wateringData(row);
  }
  const turns = createWaterTurnOperations(db, { ...helpers, sources, wateringValues, insertWatering, fingerprint,
    validateSector: sectors.validateSector });

  async function getTask(trx, fincaId, id) {
    const row = await trx("tareas_finca").where({ id, finca_id: fincaId }).first();
    if (!row) notFound();
    return row;
  }

  async function nextTaskOccurrence(trx, fincaId, task, now) {
    if (!task.frecuencia || !task.programada_en) return;
    const next = new Date(task.programada_en);
    const seriesId = task.serie_id ?? task.id;
    if (task.frecuencia === "mensual") {
      const original = task.serie_id ? await getTask(trx, fincaId, seriesId) : task;
      const day = original.programada_en?.getUTCDate() ?? next.getUTCDate();
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const end = new Date(next);
      end.setUTCMonth(end.getUTCMonth() + 1, 0);
      next.setUTCDate(Math.min(day, end.getUTCDate()));
    } else {
      const days = { diaria: 1, semanal: 7, intervalo: task.intervalo_dias }[task.frecuencia];
      next.setUTCDate(next.getUTCDate() + days);
    }
    if (next.getUTCFullYear() > 9999) return;
    const existing = await trx("tareas_finca").where({ finca_id: fincaId, tarea_previa_id: task.id }).first("id");
    if (existing) return;
    const deadline = task.limite_en && new Date(next.getTime() + (task.limite_en - task.programada_en));
    const sector = task.sector_id && await trx("sectores_finca").where({ id: task.sector_id, finca_id: fincaId }).first("archivado_en");
    await insertOnce(trx, "tareas_finca", fincaId, randomUUID(), {
      titulo: task.titulo, tipo: task.tipo, categoria: task.categoria, prioridad: task.prioridad,
      descripcion: task.descripcion, observaciones: task.observaciones, responsable: task.responsable,
      frecuencia: task.frecuencia, intervalo_dias: task.intervalo_dias, serie_id: seriesId, tarea_previa_id: task.id,
      sector_id: sector && !sector.archivado_en ? task.sector_id : null,
      programada_en: next, limite_en: deadline?.getUTCFullYear() > 9999 ? null : deadline,
    }, now);
  }

  async function readTask(userId, fincaId, id) {
    await owned(db, userId, fincaId);
    const task = await getTask(db, fincaId, id);
    const history = await db("tareas_historial").where({ finca_id: fincaId, tarea_id: id })
      .orderBy("ocurrido_en", "desc").orderBy("id", "desc").limit(50);
    return { ...taskData(task, now()), historial: history.map(change => ({
      id: change.id, anterior: change.estado_anterior, estado: change.estado_nuevo,
      nota: change.nota, fecha: iso(change.ocurrido_en),
    })) };
  }

  async function listWaterings(userId, fincaId, query) {
    knownFields(query, ["pagina", "desde", "hasta", "sector", "sectorId", "sistema", "fuente", "incluirAnulados"], "query");
    if (query.incluirAnulados !== undefined && query.incluirAnulados !== "1") {
      invalid("incluirAnulados", "El filtro de riegos anulados no es válido.");
    }
    const page = pageFrom(query.pagina);
    const from = wateringDateBoundary(query.desde, "desde");
    const through = wateringDateBoundary(query.hasta, "hasta", true);
    const sector = textField(query.sector, "sector", 120);
    if (from && through && from > through) invalid("hasta", "La fecha Hasta debe ser igual o posterior a Desde.");
    await owned(db, userId, fincaId);
    const history = wateringRows(db, fincaId);
    if (query.incluirAnulados !== "1") history.whereNull("riegos.anulado_en");
    const sectorId = queryId(query.sectorId, "sectorId");
    if (sectorId) history.where("riegos.sector_id", sectorId);
    likeText(history, "riegos.sistema_riego", textField(query.sistema, "sistema", 120));
    if (query.fuente !== undefined) history.where("riegos.fuente", choice(query.fuente, sources, "fuente"));
    if (from) history.where("riegos.realizado_en", ">=", from);
    if (through) history.where("riegos.realizado_en", "<=", through);
    if (sector) {
      const pattern = "%" + sector.replace(/[!%_]/g, "!$&") + "%";
      history.where(clause => {
        clause.whereRaw("riegos.sector COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'", [pattern])
          .orWhereExists(db("sectores_finca").select("id").whereColumn("sectores_finca.id", "riegos.sector_id")
            .whereColumn("sectores_finca.finca_id", "riegos.finca_id")
            .whereRaw("sectores_finca.nombre COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'", [pattern]));
      });
    }
    const rows = await history.orderBy("realizado_en", "desc").orderBy("id", "desc")
      .offset((page - 1) * PAGE_SIZE).limit(PAGE_SIZE + 1);
    return { items: rows.slice(0, PAGE_SIZE).map(wateringData), page, hasMore: rows.length > PAGE_SIZE };
  }

  async function readWatering(userId, fincaId, id) {
    await owned(db, userId, fincaId);
    return getWatering(db, fincaId, id);
  }

  async function createWatering(userId, fincaId, body) {
    const timestamp = now();
    const values = wateringValues(body, timestamp, true);
    const key = keyField(body.registroId);
    return withinFarm(userId, fincaId, async trx => {
      if (values.sector_id) await sectors.validateSector(trx, fincaId, values.sector_id, (await findByKey(trx, "riegos", fincaId, key))?.sector_id);
      const id = await insertWatering(trx, fincaId, key, values, timestamp);
      return getWatering(trx, fincaId, id);
    });
  }

  async function editWatering(userId, fincaId, id, body) {
    const timestamp = now();
    const values = wateringValues(body, timestamp, false);
    return withinFarm(userId, fincaId, async trx => {
      const watering = await getWatering(trx, fincaId, id);
      if (watering.anuladoEn) conflict("El riego está anulado y no se puede editar.");
      await sectors.validateSector(trx, fincaId, values.sector_id, watering.sectorId);
      await requireDistinctWatering(trx, fincaId, {
        ...values,
        sector_id: Object.hasOwn(values, "sector_id") ? values.sector_id : watering.sectorId,
      }, id);
      await trx("riegos").where({ id, finca_id: fincaId }).update({ ...values, actualizado_en: timestamp });
      return getWatering(trx, fincaId, id);
    });
  }

  async function voidWatering(userId, fincaId, id, body) {
    objectInput(body, ["motivo"]);
    const reason = textField(body.motivo, "motivo", 500, true);
    return withinFarm(userId, fincaId, async trx => {
      const watering = await getWatering(trx, fincaId, id);
      if (watering.anuladoEn) return watering;
      const timestamp = now();
      await trx("riegos").where({ id, finca_id: fincaId }).update({
        anulado_en: timestamp, motivo_anulacion: reason, actualizado_en: timestamp,
      });
      return getWatering(trx, fincaId, id);
    });
  }

  async function listTasks(userId, fincaId, query) {
    knownFields(query, ["pagina", "estado", "categoria", "prioridad", "sectorId", "desde", "hasta", "q"], "query");
    const page = pageFrom(query.pagina), timestamp = now();
    if (query.estado !== undefined && ![...STATUSES, "vencida"].includes(query.estado)) invalid("estado", "El estado no es válido.");
    await owned(db, userId, fincaId);
    const tasks = db("tareas_finca").where({ finca_id: fincaId });
    if (query.estado === "vencida") tasks.whereIn("estado", openTaskStatuses).whereRaw("COALESCE(limite_en, programada_en) <= ?", [timestamp]);
    else if (query.estado !== undefined) tasks.where({ estado: query.estado });
    if (query.categoria !== undefined) tasks.whereRaw("COALESCE(categoria, tipo) = ?", [choice(query.categoria, taskCategories, "categoria")]);
    if (query.prioridad !== undefined) tasks.where("prioridad", choice(query.prioridad, priorities, "prioridad"));
    const sectorId = queryId(query.sectorId, "sectorId");
    if (sectorId) tasks.where("sector_id", sectorId);
    const from = wateringDateBoundary(query.desde, "desde"), through = wateringDateBoundary(query.hasta, "hasta", true);
    if (from && through && from > through) invalid("hasta", "Revisá el rango de fechas.");
    if (from) tasks.where("programada_en", ">=", from);
    if (through) tasks.where("programada_en", "<=", through);
    likeText(tasks, "titulo", textField(query.q, "q", 120));
    const rows = await tasks.orderByRaw("estado IN ('pendiente','en_progreso') DESC, programada_en IS NULL")
      .orderBy("programada_en").orderBy("id", "desc").offset((page - 1) * PAGE_SIZE).limit(PAGE_SIZE + 1);
    return { items: rows.slice(0, PAGE_SIZE).map(row => taskData(row, timestamp)), page, hasMore: rows.length > PAGE_SIZE };
  }

  async function createTask(userId, fincaId, body) {
    const timestamp = now();
    const values = taskValues(body, true);
    const key = keyField(body.registroId);
    return withinFarm(userId, fincaId, async trx => {
      if (values.sector_id) await sectors.validateSector(trx, fincaId, values.sector_id, (await findByKey(trx, "tareas_finca", fincaId, key))?.sector_id);
      const id = await insertOnce(trx, "tareas_finca", fincaId, key, values, timestamp);
      return taskData(await getTask(trx, fincaId, id), timestamp);
    });
  }

  async function editTask(userId, fincaId, id, body) {
    const timestamp = now();
    const values = taskValues(body, false);
    return withinFarm(userId, fincaId, async trx => {
      const task = await getTask(trx, fincaId, id);
      if (!openTaskStatuses.includes(task.estado)) conflict("Solo se pueden editar las tareas abiertas.");
      await sectors.validateSector(trx, fincaId, values.sector_id, task.sector_id);
      if ((Object.hasOwn(values, "frecuencia") ? values.frecuencia : task.frecuencia) && !values.programada_en) {
        invalid("programadaEn", "Programá una fecha para la tarea recurrente.");
      }
      await trx("tareas_finca").where({ id, finca_id: fincaId }).update({ ...values, actualizado_en: timestamp });
      return taskData(await getTask(trx, fincaId, id), timestamp);
    });
  }

  async function changeTaskStatus(userId, fincaId, id, body) {
    objectInput(body, ["estado", "riego", "observacionFinal", "motivoCancelacion", "riegoId"]);
    if (!STATUSES.includes(body.estado)) invalid("estado", "Elegí un estado válido.");
    const timestamp = now();
    const watering = body.riego === undefined ? null : wateringValues(body.riego, timestamp, true);
    const key = watering && keyField(body.riego.registroId);
    const existingWateringId = idField(body.riegoId, "riegoId");
    if (existingWateringId && (watering || body.estado !== "completada")) invalid("riegoId", "Seleccioná un único riego para completar la tarea.");
    const observation = textField(body.observacionFinal, "observacionFinal", 1500);
    const reason = textField(body.motivoCancelacion, "motivoCancelacion", 1500);
    if (watering && body.estado !== "completada") invalid("riego", "Para registrar el riego, completá la tarea.");
    return withinFarm(userId, fincaId, async trx => {
      const task = await getTask(trx, fincaId, id);
      if (task.estado === body.estado) {
        if (existingWateringId && existingWateringId !== task.riego_id) conflict("La tarea ya está cerrada con otro registro.");
        if (watering) {
          const existing = await findByKey(trx, "riegos", fincaId, key);
          if (existing?.id !== task.riego_id || existing?.registro_hash !== fingerprint(watering)) {
            conflict("La tarea ya fue completada. Revisá el riego vinculado.");
          }
        }
        return taskData(task, timestamp);
      }
      if ((!openTaskStatuses.includes(task.estado) && body.estado !== "pendiente") || task.riego_id !== null) {
        conflict("La tarea ya está cerrada o tiene un riego vinculado.");
      }
      if ((watering || existingWateringId) && task.tipo !== "riego") invalid("riego", "La tarea debe ser de tipo riego.");
      if (watering) await sectors.validateSector(trx, fincaId, watering.sector_id);
      if (existingWateringId && (await getWatering(trx, fincaId, existingWateringId)).anuladoEn) {
        invalid("riegoId", "Elegí un riego activo para completar la tarea.");
      }
      const riegoId = watering ? await insertWatering(trx, fincaId, key, watering, timestamp) : existingWateringId;
      await trx("tareas_finca").where({ id, finca_id: fincaId }).update({
        estado: body.estado, cerrada_en: openTaskStatuses.includes(body.estado) ? null : timestamp,
        observacion_final: body.estado === "completada" ? observation : null,
        motivo_cancelacion: body.estado === "cancelada" ? reason : null,
        riego_id: riegoId, actualizado_en: timestamp,
      });
      await trx("tareas_historial").insert({ finca_id: fincaId, tarea_id: id, estado_anterior: task.estado,
        estado_nuevo: body.estado, nota: body.estado === "cancelada" ? reason : observation, ocurrido_en: timestamp });
      if (body.estado === "completada") await nextTaskOccurrence(trx, fincaId, task, timestamp);
      return taskData(await getTask(trx, fincaId, id), timestamp);
    });
  }

  async function overview(userId, fincaId) {
    await owned(db, userId, fincaId);
    const timestamp = now();
    const pending = () => db("tareas_finca").where({ finca_id: fincaId }).whereIn("estado", openTaskStatuses);
    const [watering, next, overdue, counts] = await Promise.all([
      wateringRows(db, fincaId).whereNull("riegos.anulado_en").orderBy("realizado_en", "desc").orderBy("id", "desc").first(),
      pending().where("programada_en", ">", timestamp).orderBy("programada_en").orderBy("id").first(),
      pending().whereRaw("COALESCE(limite_en, programada_en) <= ?", [timestamp]).count({ count: "*" }).first(),
      db("tareas_finca").where({ finca_id: fincaId }).select("estado").count({ count: "*" }).groupBy("estado"),
    ]);
    return { ultimoRiego: watering ? wateringData(watering) : null, proximaTarea: next ? taskData(next, timestamp) : null,
      vencidas: Number(overdue.count), tareas: Object.fromEntries(counts.map(row => [row.estado, Number(row.count)])) };
  }

  async function simulationsForReport(userId, fincaId, query) {
    knownFields(query, ["pagina", "sectorId", "desde", "hasta"], "query");
    const page = pageFrom(query.pagina);
    await owned(db, userId, fincaId);
    const lookup = db("irrigation_simulations").where({ finca_id: fincaId });
    const sector = queryId(query.sectorId, "sectorId");
    if (sector) lookup.where("sector_id", sector);
    const from = wateringDateBoundary(query.desde, "desde"), through = wateringDateBoundary(query.hasta, "hasta", true);
    if (from && through && from > through) invalid("hasta", "Revisá el rango de fechas.");
    if (from) lookup.where("created_at", ">=", from);
    if (through) lookup.where("created_at", "<=", through);
    const rows = await lookup.select("id", "name", "created_at", "sector_id").orderBy("created_at", "desc").orderBy("id", "desc")
      .offset((page - 1) * PAGE_SIZE).limit(PAGE_SIZE + 1);
    return { items: rows.slice(0, PAGE_SIZE).map(row => ({ id: row.id, nombre: row.name, sectorId: row.sector_id, creadoEn: iso(row.created_at) })),
      page, hasMore: rows.length > PAGE_SIZE };
  }

  return { ...sectors, ...turns, ...fieldRecords, ...weather, ...analytics, listWaterings, readWatering, createWatering, editWatering, voidWatering,
    listTasks, readTask, createTask, editTask, changeTaskStatus, overview, simulationsForReport };
}

module.exports = { createFarmManagementService };
