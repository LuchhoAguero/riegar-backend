const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createFarmWeatherOperations } = require("../src/services/farm-weather.service");

const farm = { latitud: "-32.900000", longitud: "-68.800000", localidad: "Ensayo" };
const helpers = {
  owned: async (_db, owner) => {
    if (owner !== 7) throw Object.assign(new Error("No pertenece al usuario"), { status: 404 });
    return farm;
  },
  now: () => new Date("2026-12-08T15:00:00Z"),
  optionalNumber: value => value == null ? null : Number(value),
};

test("weather requests are authorized, share an in-flight query and produce only real model fields", async () => {
  let calls = 0;
  const service = createFarmWeatherOperations(null, helpers, {
    enabled: true, async fetchWeather(url) {
      calls++;
      assert.equal(url.hostname, "api.open-meteo.com");
      assert.equal(url.searchParams.get("latitude"), "-32.900");
      assert.equal(url.searchParams.get("longitude"), "-68.800");
      assert.equal(url.searchParams.get("timezone"), "America/Argentina/Buenos_Aires");
      assert.equal(url.searchParams.get("temperature_unit"), "celsius");
      assert.match(url.searchParams.get("current"), /weather_code,is_day$/);
      assert.match(url.searchParams.get("daily"), /,weather_code$/);
      return { ok: true, json: async () => ({
        current: { time: "2026-12-08T12:00", temperature_2m: 24, weather_code: 0, is_day: 1 },
        daily: { time: ["2026-12-07", "2026-12-08", "2026-12-09"], precipitation_sum: [3.5, 1],
          et0_fao_evapotranspiration: [2, 4], weather_code: [3, 61, null] },
      }) };
    },
  });
  await assert.rejects(() => service.getWeather(8, 1), { status: 404 });
  assert.equal(calls, 0);
  const results = await Promise.all([service.getWeather(7, 1), service.getWeather(7, 1)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(calls, 1);
  assert.equal(results[0].precipitacionRecienteMm, 3.5);
  assert.equal(results[0].dias[0].et0, 4);
  assert.equal(results[0].actual.humedad, null);
  assert.equal(results[0].actual.fecha, "2026-12-08");
  assert.equal(results[0].actual.codigoTiempo, 0);
  assert.equal(results[0].actual.esDeDia, true);
  assert.deepEqual(results[0].dias.map(day => day.codigoTiempo), [61, null]);
  const { localidad, origenUbicacion, puntoConsultado, ...data } = results[0];
  assert.equal(localidad, "Ensayo");
  assert.equal(origenUbicacion, "coordenadas_guardadas");
  assert.deepEqual(puntoConsultado, { latitud: "-32.900", longitud: "-68.800" });
  assert.deepEqual(await service.cachedWeather(7, 1), data);
});

test("missing provider responses are explicit and retries use a short cache", async () => {
  let calls = 0;
  const warnings = [];
  const service = createFarmWeatherOperations(null, helpers, {
    enabled: true,
    warn: warning => warnings.push(JSON.parse(warning)),
    async fetchWeather() { calls++; return { ok: false, status: 429 }; },
  });
  assert.equal((await service.getWeather(7, 1)).estado, "no_disponible");
  assert.equal((await service.getWeather(7, 1)).estado, "no_disponible");
  assert.equal(await service.cachedWeather(7, 1), null);
  assert.equal(calls, 1);
  assert.deepEqual(warnings, [
    { event: "farm_weather_unavailable", provider: "Open-Meteo", reason: "http", status: 429 },
  ]);
});

test("provider connection diagnostics record a known code without exposing the request", async () => {
  const warnings = [];
  const service = createFarmWeatherOperations(null, helpers, {
    enabled: true,
    warn: warning => warnings.push(JSON.parse(warning)),
    async fetchWeather(url) {
      throw new Error(url.href, { cause: { code: "ENOTFOUND" } });
    },
  });
  assert.deepEqual(await service.getWeather(7, 1), { estado: "no_disponible", fuente: "Open-Meteo" });
  assert.deepEqual(warnings, [
    { event: "farm_weather_unavailable", provider: "Open-Meteo", reason: "connection", code: "ENOTFOUND" },
  ]);
});

test("the configured Worker receives only the rounded point and its dedicated authorization", async () => {
  const token = "ab".repeat(32);
  const service = createFarmWeatherOperations(null, helpers, {
    enabled: true,
    relayOrigin: "https://riegar-clima.ejemplo.workers.dev",
    relayToken: token,
    warn() {},
    async fetchWeather(url, options) {
      assert.equal(url.href, "https://riegar-clima.ejemplo.workers.dev/v1/forecast");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + token);
      assert.deepEqual(JSON.parse(options.body), { latitude: "-32.900", longitude: "-68.800" });
      return Response.json({ current: { time: "2026-12-08T12:00" }, daily: { time: ["2026-12-08"] } });
    },
  });
  assert.equal((await service.getWeather(7, 1)).estado, "disponible");
});

test("the Worker rejects unauthenticated and invalid requests before calling Open-Meteo", async () => {
  const { default: relay } = await import("../workers/open-meteo-relay.mjs");
  const env = { RIEGAR_WEATHER_RELAY_TOKEN: "test-worker-secret" };
  const endpoint = "https://riegar-clima.ejemplo.workers.dev/v1/forecast";
  assert.equal((await relay.fetch(new Request(endpoint), env)).status, 405);
  assert.equal((await relay.fetch(new Request(endpoint, { method: "POST" }), env)).status, 401);
  const request = new Request(endpoint, {
    method: "POST", headers: { Authorization: "Bearer " + env.RIEGAR_WEATHER_RELAY_TOKEN },
    body: JSON.stringify({ latitude: "33.120", longitude: "-68.407" }),
  });
  assert.equal((await relay.fetch(request, env)).status, 400);
});

test("the Worker refuses an upstream redirect without exposing its destination", async t => {
  const { default: relay } = await import("../workers/open-meteo-relay.mjs");
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.redirect("https://other.example"));
  const env = { RIEGAR_WEATHER_RELAY_TOKEN: "test-worker-secret" };
  const request = new Request("https://riegar-clima.ejemplo.workers.dev/v1/forecast", {
    method: "POST", headers: { Authorization: "Bearer " + env.RIEGAR_WEATHER_RELAY_TOKEN },
    body: JSON.stringify({ latitude: "-33.120", longitude: "-68.407" }),
  });
  const response = await relay.fetch(request, env);
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("Location"), null);
  assert.equal(upstream.mock.callCount(), 1);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url.hostname, "api.open-meteo.com");
  assert.equal(options.redirect, "manual");
});

test("invalid stored coordinates never reach the forecast provider or the report cache", async () => {
  let calls = 0;
  for (const [latitud, longitud] of [[33.154851, 68.356488], [-33.15, 68.35], [-68.35, -33.15], [null, -68.35]]) {
    const service = createFarmWeatherOperations(null, { ...helpers, owned: async () => ({ latitud, longitud }) }, {
      enabled: true, fetchWeather: async () => { calls++; return { ok: false }; },
    });
    assert.equal((await service.getLocation(7, 1)).estadoCoordenadas, "fuera_de_rango");
    assert.equal((await service.getWeather(7, 1)).estado, "ubicacion_invalida");
    assert.equal(await service.cachedWeather(7, 1), null);
  }
  assert.equal(calls, 0);
});

test("only the corrected Mendoza coordinates can be saved for the screenshot example", async () => {
  const updates = [];
  const service = createFarmWeatherOperations(null, {
    ...helpers,
    objectInput() {},
    textField: value => value,
    invalid(field, message) { throw Object.assign(new Error(message), { field }); },
    withinFarm: (_userId, _fincaId, operation) => operation(() => ({
      where: () => ({ update: async values => updates.push(values) }),
    })),
  });
  const correct = { localidad: "Alto Verde", latitud: -33.154851, longitud: -68.356488 };
  await assert.rejects(() => service.updateLocation(7, 1, { ...correct, latitud: 33.154851 }), { field: "latitud" });
  await assert.rejects(() => service.updateLocation(7, 1, { ...correct, longitud: null }), { field: "longitud" });
  assert.equal(updates.length, 0);
  assert.deepEqual(await service.updateLocation(7, 1, correct), { ...correct, estadoCoordenadas: "valida" });
  assert.deepEqual(updates, [correct]);
});

const localityHelpers = {
  ...helpers,
  knownFields() {},
  textField: value => value?.trim() ?? null,
  invalid(field, message) { throw Object.assign(new Error(message), { field }); },
};

test("the bundled locality search verifies ownership and distinguishes official homonyms", async () => {
  const service = createFarmWeatherOperations(null, localityHelpers);
  await assert.rejects(() => service.searchLocalities(8, 1, { q: "Alto Verde" }), { status: 404 });
  await assert.rejects(() => service.searchLocalities(7, 1, { q: "Al" }), { field: "q" });
  const matches = await service.searchLocalities(7, 1, { q: " Alto  Verde " });
  assert.equal(matches.estado, "disponible");
  assert.deepEqual(matches.localidades.slice(0, 2), [
    { id: "50098020", nombre: "Alto Verde", provincia: "Mendoza", departamento: "San Martín", latitud: -33.119571, longitud: -68.406751 },
    { id: "90021020", nombre: "Alto Verde", provincia: "Tucumán", departamento: "Chicligasta", latitud: -27.377627, longitud: -65.608122 },
  ]);
  assert.deepEqual(await service.searchLocalities(7, 1, { q: "alto verde" }), matches);
});

test("locality search accepts province and unaccented department qualifiers and reports missing matches", async () => {
  const service = createFarmWeatherOperations(null, localityHelpers);
  const mendoza = await service.searchLocalities(7, 1, { q: "Alto Verde, San Martin, Mendoza" });
  assert.deepEqual(mendoza.localidades.map(place => place.id), ["50098020"]);
  const tucuman = await service.searchLocalities(7, 1, { q: "Alto Verde, Tucuman" });
  assert.deepEqual(tucuman.localidades.map(place => place.id), ["90021020"]);
  assert.deepEqual(await service.searchLocalities(7, 1, { q: "Localidad inexistente XYZ" }), { estado: "disponible", localidades: [] });
});

test("province options and the separate province filter keep homonyms out of the result", async () => {
  const service = createFarmWeatherOperations(null, localityHelpers);
  const { provincias } = await service.getLocation(7, 1);
  assert.equal(provincias.length, 24);
  assert.ok(provincias.includes("Mendoza"));
  const result = await service.searchLocalities(7, 1, { q: "Montecaseros", provincia: "Mendoza" });
  assert.deepEqual(result.localidades.map(place => [place.nombre, place.departamento, place.provincia]), [
    ["Montecaseros", "San Martín", "Mendoza"],
  ]);
  const mendoza = await service.searchLocalities(7, 1, { q: "Alto Verde", provincia: "Mendoza" });
  assert.deepEqual(mendoza.localidades.map(place => place.id), ["50098020"]);
  const noMatch = await service.searchLocalities(7, 1, { q: "Alto Verde", provincia: "Jujuy" });
  assert.deepEqual(noMatch.localidades, []);
});

test("department options belong to their province and refine homonymous localities", async () => {
  const service = createFarmWeatherOperations(null, localityHelpers);
  const { departamentosPorProvincia } = await service.getLocation(7, 1);
  assert.ok(departamentosPorProvincia.Mendoza.includes("Santa Rosa"));
  assert.ok(departamentosPorProvincia["Buenos Aires"].includes("Saavedra"));
  assert.ok(!departamentosPorProvincia.Mendoza.includes("Saavedra"));
  const query = { q: "Espartillar", provincia: "Buenos Aires" };
  assert.equal((await service.searchLocalities(7, 1, query)).localidades.length, 2);
  const filtered = await service.searchLocalities(7, 1, { ...query, departamento: "Saavedra" });
  assert.deepEqual(filtered.localidades.map(place => place.id), ["06700040"]);
  const accented = await service.searchLocalities(7, 1, { q: "Alto Verde", provincia: "Mendoza", departamento: "San Martin" });
  assert.deepEqual(accented.localidades.map(place => place.id), ["50098020"]);
});

test("a coordinate forecast validates the pair and leaves the saved farm location in place", async () => {
  const calls = [];
  const service = createFarmWeatherOperations(null, localityHelpers, {
    enabled: true,
    async fetchWeather(url) {
      calls.push([url.searchParams.get("latitude"), url.searchParams.get("longitude")]);
      return { ok: true, json: async () => ({
        current: { time: "2026-12-08T12:00", temperature_2m: 24 },
        daily: { time: ["2026-12-08"] },
      }) };
    },
  });
  const point = { latitud: "-33.154851", longitud: "-68.356488" };
  await assert.rejects(() => service.getWeather(8, 1, point), { status: 404 });
  await assert.rejects(() => service.getWeather(7, 1, { latitud: point.latitud }), { field: "longitud" });
  await assert.rejects(() => service.getWeather(7, 1, { ...point, latitud: "33.154851" }), { field: "latitud" });
  await assert.rejects(() => service.getWeather(7, 1, { ...point, longitud: ["-68.3"] }), { field: "longitud" });
  await assert.rejects(() => service.getWeather(7, 1, { ...point, localidadId: "50098020" }), { field: "localidadId" });
  assert.equal(calls.length, 0);
  const preview = await service.getWeather(7, 1, point);
  assert.equal(preview.estado, "disponible");
  assert.equal(preview.origenUbicacion, "coordenadas_consulta");
  assert.deepEqual(preview.puntoConsultado, { latitud: "-33.155", longitud: "-68.356" });
  assert.deepEqual(calls, [["-33.155", "-68.356"]]);
  assert.equal(await service.cachedWeather(7, 1), null);
  assert.equal((await service.getLocation(7, 1)).latitud, -32.9);
});

test("a locality forecast uses the catalog point and leaves the saved farm location in place", async () => {
  const calls = [];
  const service = createFarmWeatherOperations(null, localityHelpers, {
    enabled: true,
    async fetchWeather(url) {
      calls.push([url.searchParams.get("latitude"), url.searchParams.get("longitude")]);
      return { ok: true, json: async () => ({
        current: { time: "2026-12-08T12:00", temperature_2m: 24 },
        daily: { time: ["2026-12-08"] },
      }) };
    },
  });
  await assert.rejects(() => service.getWeather(8, 1, { localidadId: "50098020" }), { status: 404 });
  await assert.rejects(() => service.getWeather(7, 1, { localidadId: "not-a-locality" }), { field: "localidadId" });
  assert.equal(calls.length, 0);
  const preview = await service.getWeather(7, 1, { localidadId: "50098020" });
  assert.equal(preview.localidad, "Alto Verde");
  assert.deepEqual(calls[0], ["-33.120", "-68.407"]);
  assert.equal((await service.getLocation(7, 1)).localidad, "Ensayo");
  const saved = await service.getWeather(7, 1);
  assert.equal(saved.localidad, "Ensayo");
  assert.deepEqual(calls[1], ["-32.900", "-68.800"]);
});

test("a profile locality resolves without coordinates, while a saved point takes precedence", async () => {
  const row = { localidad_finca: " Alto Verde ", departamento: "san martin", provincia: "Mendoza" };
  const calls = [];
  const service = createFarmWeatherOperations(null, { ...helpers, owned: async () => row }, {
    enabled: true,
    async fetchWeather(url) {
      calls.push([url.searchParams.get("latitude"), url.searchParams.get("longitude")]);
      return { ok: true, json: async () => ({
        current: { time: "2026-12-08T12:00", temperature_2m: 24 },
        daily: { time: ["2026-12-08"] },
      }) };
    },
  });
  const location = await service.getLocation(7, 1);
  assert.equal(location.perfil.localidad_finca, " Alto Verde ");
  assert.equal(location.centroLocalidad.id, "50098020");
  assert.equal(location.latitud, null);
  const derived = await service.getWeather(7, 1);
  assert.equal(derived.origenUbicacion, "centro_localidad");
  assert.equal(derived.localidad, "Alto Verde, San Martín, Mendoza");
  assert.deepEqual(calls[0], ["-33.120", "-68.407"]);
  assert.equal((await service.cachedWeather(7, 1)).actual.temperatura, 24);
  Object.assign(row, { latitud: "-32.9", longitud: "-68.8", localidad: "Punto del campo" });
  assert.equal((await service.getWeather(7, 1)).origenUbicacion, "coordenadas_guardadas");
  assert.deepEqual(calls[1], ["-32.900", "-68.800"]);
});

test("the forecast does not guess from a partial place name or an ambiguous department", async () => {
  const row = { localidad_finca: "Espartillar", provincia: "Buenos Aires" };
  let calls = 0;
  const service = createFarmWeatherOperations(null, { ...helpers, owned: async () => row }, {
    enabled: true, fetchWeather: async () => { calls++; return { ok: false }; },
  });
  assert.equal((await service.getLocation(7, 1)).centroLocalidad, null);
  assert.equal((await service.getWeather(7, 1)).estado, "sin_ubicacion");
  row.departamento = "Adolfo Alsina";
  assert.equal((await service.getLocation(7, 1)).centroLocalidad.id, "06007040");
  row.localidad_finca = "Espart";
  assert.equal((await service.getWeather(7, 1)).estado, "sin_ubicacion");
  assert.equal(calls, 0);
});
