const { lookupLocalities, findLocality, provinces, departmentsByProvince, resolveFarmLocality } = require("./farm-localities");

function inArgentinaRegion(lat, lon) {
  // Regional bounds catch hemisphere mistakes and swapped coordinates.
  return Number.isFinite(lat) && lat >= -56 && lat <= -21
    && Number.isFinite(lon) && lon >= -74 && lon <= -53;
}

const providerErrorCodes = new Set([
  "EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT",
  "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
  "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function createFarmWeatherOperations(db, h, {
  enabled = false,
  fetchWeather = globalThis.fetch,
  warn = console.warn,
  relayOrigin = process.env.RIEGAR_WEATHER_RELAY_ORIGIN,
  relayToken = process.env.RIEGAR_WEATHER_RELAY_TOKEN,
} = {}) {
  const cache = new Map();
  const pending = new Map();
  const lifetime = 30 * 60 * 1000;
  const source = "Open-Meteo";

  function unavailable(reason, details = {}) {
    warn(JSON.stringify({ event: "farm_weather_unavailable", provider: source, reason, ...details }));
    return { estado: "no_disponible", fuente: source };
  }

  function coordinates(farm) {
    const latitud = h.optionalNumber(farm.latitud);
    const longitud = h.optionalNumber(farm.longitud);
    const estadoCoordenadas = latitud === null && longitud === null ? "sin_coordenadas"
      : inArgentinaRegion(latitud, longitud) ? "valida" : "fuera_de_rango";
    return { localidad: farm.localidad ?? null, latitud, longitud, estadoCoordenadas };
  }

  function farmForecastLocation(farm) {
    const stored = coordinates(farm);
    if (stored.estadoCoordenadas !== "sin_coordenadas") {
      return { ...stored, origenUbicacion: "coordenadas_guardadas" };
    }
    const place = resolveFarmLocality(farm);
    if (!place) return stored;
    const localidad = [...new Set([place.nombre, place.departamento, place.provincia].filter(Boolean))].join(", ");
    return { ...coordinates({ ...place, localidad }), origenUbicacion: "centro_localidad" };
  }
  function coordinate(value, bound, field) {
    if (value == null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > bound) h.invalid(field, "Ingresá una coordenada válida.");
    return Math.round(value * 1e6) / 1e6;
  }

  function validateRegion(lat, lon) {
    if (!inArgentinaRegion(lat, lon)) {
      h.invalid("latitud", "Ingresá coordenadas de Argentina. La latitud sur y la longitud oeste llevan signo menos.");
    }
  }

  function queryCoordinate(value, bound, field) {
    if (typeof value !== "string" || !/^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) {
      h.invalid(field, "Ingresá ambas coordenadas en grados decimales.");
    }
    return coordinate(Number(value), bound, field);
  }

  async function updateLocation(userId, fincaId, body) {
    h.objectInput(body, ["localidad", "latitud", "longitud"]);
    const lat = coordinate(body.latitud, 90, "latitud"), lon = coordinate(body.longitud, 180, "longitud");
    if ((lat == null) !== (lon == null)) h.invalid("longitud", "Ingresá ambas coordenadas.");
    if (lat !== null) validateRegion(lat, lon);
    const values = { localidad: h.textField(body.localidad, "localidad", 120), latitud: lat, longitud: lon };
    return h.withinFarm(userId, fincaId, async trx => {
      await trx("fincas").where({ id: fincaId, user_id: userId }).update(values);
      return coordinates(values);
    });
  }
  async function getLocation(userId, fincaId) {
    const farm = await h.owned(db, userId, fincaId);
    const { localidad_finca, departamento, provincia, ubicacion } = farm;
    return {
      ...coordinates(farm),
      perfil: { localidad_finca, departamento, provincia, ubicacion },
      centroLocalidad: resolveFarmLocality(farm),
      proveedorHabilitado: enabled,
      provincias: provinces,
      departamentosPorProvincia: departmentsByProvince,
    };
  }

  async function searchLocalities(userId, fincaId, query) {
    await h.owned(db, userId, fincaId);
    h.knownFields(query, ["q", "provincia", "departamento"], "query");
    const name = h.textField(query.q, "q", 120, true);
    const province = h.textField(query.provincia, "provincia", 80);
    const department = h.textField(query.departamento, "departamento", 120);
    if (name.length < 3) h.invalid("q", "Ingresá al menos tres caracteres para buscar.");
    return { estado: "disponible", localidades: lookupLocalities(name, province, department) };
  }

  async function forecast(lat, lon) {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
      latitude: lat, longitude: lon, timezone: "America/Argentina/Buenos_Aires", forecast_days: "7", past_days: "2",
      temperature_unit: "celsius", wind_speed_unit: "kmh", precipitation_unit: "mm",
      current: "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation,weather_code,is_day",
      daily: "temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max,et0_fao_evapotranspiration,weather_code",
    });
    const options = { signal: AbortSignal.timeout(12000), redirect: "error", headers: { Accept: "application/json" } };
    let forecastUrl = url;
    if (relayOrigin || relayToken) {
      if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(relayOrigin ?? "") || !/^[a-f0-9]{64}$/.test(relayToken ?? "")) {
        return unavailable("relay_configuration");
      }
      forecastUrl = new URL("/v1/forecast", relayOrigin);
      options.method = "POST";
      options.headers = { ...options.headers, Authorization: "Bearer " + relayToken, "Content-Type": "application/json" };
      options.body = JSON.stringify({ latitude: lat, longitude: lon });
    }
    let response;
    try {
      response = await fetchWeather(forecastUrl, options);
    } catch (error) {
      const code = error?.cause?.code ?? error?.code;
      return unavailable(options.signal.aborted ? "timeout" : "connection", providerErrorCodes.has(code) ? { code } : {});
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return unavailable("http", Number.isInteger(response.status) ? { status: response.status } : {});
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      return unavailable(options.signal.aborted ? "timeout" : "response_read");
    }
    if (!payload?.current || !Array.isArray(payload.daily?.time) || !payload.daily.time.length) {
      return unavailable("incomplete_forecast");
    }
    const actual = payload.current;
    const finite = value => Number.isFinite(value) ? value : null;
    const today = actual.time?.slice(0, 10);
    const recent = payload.daily.time.flatMap((date, i) => date < today && Number.isFinite(payload.daily.precipitation_sum?.[i])
      ? [payload.daily.precipitation_sum[i]] : []);
    return {
      estado: "disponible", fuente: source, actualizadoEn: h.now().toISOString(),
      actual: {
        fecha: today ?? null,
        codigoTiempo: finite(actual.weather_code),
        esDeDia: [0, 1].includes(actual.is_day) ? actual.is_day === 1 : null,
        temperatura: finite(actual.temperature_2m), humedad: finite(actual.relative_humidity_2m),
        viento: finite(actual.wind_speed_10m), direccionViento: finite(actual.wind_direction_10m), precipitacion: finite(actual.precipitation),
      },
      precipitacionRecienteMm: recent.length ? recent.reduce((sum, number) => sum + number, 0) : null,
      dias: payload.daily.time.map((date, i) => ({
        fecha: date, codigoTiempo: finite(payload.daily.weather_code?.[i]),
        minima: finite(payload.daily.temperature_2m_min?.[i]), maxima: finite(payload.daily.temperature_2m_max?.[i]),
        lluvia: finite(payload.daily.precipitation_sum?.[i]), probabilidad: finite(payload.daily.precipitation_probability_max?.[i]),
        et0: finite(payload.daily.et0_fao_evapotranspiration?.[i]),
      })).filter(day => !today || day.fecha >= today).slice(0, 7),
    };
  }

  async function weatherForPoint(lat, lon) {
    const key = lat + "," + lon;
    const previous = cache.get(key), now = h.now().getTime();
    if (previous?.until > now) return previous.data;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 20) return { estado: "no_disponible", fuente: source };
    const work = forecast(lat, lon).catch(() => unavailable("unexpected")).then(data => {
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(key, { data, until: now + (data.estado === "disponible" ? lifetime : 5 * 60 * 1000) });
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  }

  async function getWeather(userId, fincaId, query = {}) {
    const farm = await h.owned(db, userId, fincaId);
    if (!enabled) return { estado: "deshabilitado", fuente: source };
    const id = query.localidadId;
    let location;
    if (query.latitud !== undefined || query.longitud !== undefined) {
      if (id !== undefined) h.invalid("localidadId", "Elegí una localidad o ingresá coordenadas.");
      const latitud = queryCoordinate(query.latitud, 90, "latitud");
      const longitud = queryCoordinate(query.longitud, 180, "longitud");
      validateRegion(latitud, longitud);
      location = { ...coordinates({ latitud, longitud }), origenUbicacion: "coordenadas_consulta" };
    } else if (id !== undefined) {
      const place = findLocality(id);
      if (!place) h.invalid("localidadId", "Elegí una localidad válida del catálogo.");
      location = { ...coordinates({ ...place, localidad: place.nombre }), origenUbicacion: "centro_localidad" };
    } else {
      location = farmForecastLocation(farm);
    }
    if (location.estadoCoordenadas === "sin_coordenadas") return { estado: "sin_ubicacion", fuente: source };
    if (location.estadoCoordenadas !== "valida") return { estado: "ubicacion_invalida", fuente: source };
    const latitud = location.latitud.toFixed(3), longitud = location.longitud.toFixed(3);
    const data = await weatherForPoint(latitud, longitud);
    return data.estado === "disponible"
      ? { ...data, localidad: location.localidad, origenUbicacion: location.origenUbicacion, puntoConsultado: { latitud, longitud } }
      : data;
  }
  async function cachedWeather(userId, fincaId) {
    const location = farmForecastLocation(await h.owned(db, userId, fincaId));
    if (!enabled || location.estadoCoordenadas !== "valida") return null;
    const key = location.latitud.toFixed(3) + "," + location.longitud.toFixed(3);
    const previous = cache.get(key);
    return previous?.until > h.now().getTime() && previous.data.estado === "disponible" ? previous.data : null;
  }

  return { getLocation, updateLocation, searchLocalities, getWeather, cachedWeather };
}

module.exports = { createFarmWeatherOperations };
