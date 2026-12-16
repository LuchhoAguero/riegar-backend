function createFarmAnalytics(db, h) {
  const monthName = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit",
  });
  // Build the period keys from the same calendar as the date filters.
  function monthKeys(now) {
    const [year, month] = monthName.format(now).split("-").map(Number);
    return Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(year, month - 6 + i, 1)).toISOString().slice(0, 7));
  }
  const config = [
    ["riegos", "realizado_en", null, "Riego"],
    ["tareas_finca", "cerrada_en", "titulo", "Tarea completada"],
    ["observaciones_campo", "realizado_en", "titulo", "Observación"],
    ["tratamientos_finca", "realizado_en", "producto", "Tratamiento"],
    ["irrigation_simulations", "created_at", null, "Simulación"],
  ];
  const number = value => value == null ? null : Number(value);

  async function analytics(userId, fincaId) {
    const farm = await h.owned(db, userId, fincaId);
    const now = h.now(), periods = monthKeys(now);
    const month = h.wateringDateBoundary(periods.at(-1) + "-01", "desde");
    const year = h.wateringDateBoundary(periods.at(-1).slice(0, 4) + "-01-01", "desde");
    const firstMonth = h.wateringDateBoundary(periods[0] + "-01", "desde");
    const water = () => db("riegos").where({ finca_id: fincaId }).whereNull("anulado_en");
    const metrics = query => query.sum({ volumen: "volumen_m3", minutos: "duracion_min" })
      .count({ cantidad: "*", conVolumen: "volumen_m3" }).first();
    const totals = db("sectores_finca").where({ finca_id: fincaId }).whereNull("archivado_en")
      .sum({ superficie: "superficie_ha" }).count({ cantidad: "*" }).first();
    const counts = db("tareas_finca").where({ finca_id: fincaId }).select("estado").count({ total: "*" }).groupBy("estado");
    const next = db("turnos_agua").where({ finca_id: fincaId }).whereIn("estado", ["programado", "en_curso"])
      .where("fin_en", ">", now).orderBy("inicio_en").first("id", "inicio_en");
    const reviews = db("observaciones_campo").where({ finca_id: fincaId }).where("revision_en", ">=", now)
      .orderBy("revision_en").limit(4).select("id", "titulo", "revision_en");
    const sectors = db("riegos as r").where("r.finca_id", fincaId).whereNull("r.anulado_en").where("r.realizado_en", ">=", month)
      .leftJoin("sectores_finca as s", "r.sector_id", "s.id").groupBy("r.sector_id", "s.nombre")
      .select("r.sector_id", "s.nombre").sum({ volumen: "r.volumen_m3" })
      .count({ cantidad: "*", conVolumen: "r.volumen_m3" }).orderBy("s.nombre");
    const recent = Promise.all(config.map(async ([table, timestamp, title, label]) => {
      const query = db(table).where({ finca_id: fincaId }).whereNotNull(timestamp)
        .select("id", timestamp + " as fecha").orderBy(timestamp, "desc").orderBy("id", "desc").limit(5);
      if (title) query.select(title + " as titulo");
      if (table === "riegos") query.whereNull("anulado_en");
      if (table === "tareas_finca") query.where("estado", "completada");
      const rows = await query;
      return rows.map(row => ({ tipo: label, id: row.id, fecha: h.iso(row.fecha), titulo: row.titulo ?? label }));
    }));
    // Each range uses a sargable condition and the farm/date index.
    const trend = Promise.all(periods.map(async (key, index) => {
      const from = index === 0 ? firstMonth : h.wateringDateBoundary(key + "-01", "desde");
      const query = water().where("realizado_en", ">=", from);
      if (periods[index + 1]) query.where("realizado_en", "<", h.wateringDateBoundary(periods[index + 1] + "-01", "desde"));
      const total = await metrics(query);
      return { periodo: key, volumen: number(total.volumen), cantidad: Number(total.cantidad) };
    }));
    const [monthly, yearly, area, tasks, turn, futureReviews, bySector, activity, history, weather] = await Promise.all([
      metrics(water().where("realizado_en", ">=", month)), metrics(water().where("realizado_en", ">=", year)),
      totals, counts, next, reviews, sectors, recent, trend, h.cachedWeather(userId, fincaId),
    ]);
    const hectares = number(farm.superficie_ha);
    const monthlyVolume = number(monthly.volumen);
    const stats = row => ({ volumen: number(row.volumen), horas: row.minutos == null ? null : Number(row.minutos) / 60,
      cantidad: Number(row.cantidad), sinVolumen: Number(row.cantidad) - Number(row.conVolumen) });
    return {
      mes: stats(monthly), anio: stats(yearly), tendencia: history,
      volumenPorHa: hectares > 0 && monthlyVolume !== null ? monthlyVolume / hectares : null,
      sectores: { activos: Number(area.cantidad), superficie: Number(area.superficie ?? 0) },
      porSector: bySector.map(row => ({ id: row.sector_id, nombre: row.nombre ?? "Sin sector asignado",
        volumen: number(row.volumen), cantidad: Number(row.cantidad), sinVolumen: Number(row.cantidad) - Number(row.conVolumen) })),
      tareas: Object.fromEntries(tasks.map(row => [row.estado, Number(row.total)])),
      proximoTurno: turn ? { id: turn.id, fecha: h.iso(turn.inicio_en) } : null,
      clima: weather ? { fuente: weather.fuente, actual: weather.actual, proximoDia: weather.dias[0], actualizadoEn: weather.actualizadoEn } : null,
      revisiones: futureReviews.map(row => ({ id: row.id, titulo: row.titulo, fecha: h.iso(row.revision_en) })),
      actividad: activity.flat().sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 12),
    };
  }

  return { analytics };
}

module.exports = { createFarmAnalytics };
