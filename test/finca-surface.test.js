const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const rows = [
  { id: 1, user_id: 12, nombre_finca: "Histórica", superficie_ha: null },
  { id: 2, user_id: 25, nombre_finca: "De otra cuenta", superficie_ha: "7.100" },
];

function fakeKnex(table) {
  assert.equal(table, "fincas");
  return {
    where(filters) {
      const matches = rows.filter(row => Object.entries(filters)
        .every(([key, value]) => String(row[key]) === String(value)));
      return {
        then(resolve) { return Promise.resolve(matches).then(resolve); },
        async first() { return matches[0]; },
        async update(values) {
          assert.ok(Object.hasOwn(filters, "user_id"));
          for (const row of matches) Object.assign(row, values);
          return matches.length;
        },
      };
    },
    async insert(values) {
      const id = rows.length + 1;
      rows.push({ id, superficie_ha: null, ...values });
      return [id];
    },
  };
}
fakeKnex.fn = { now: () => "2026-12-07T15:00:00.000Z" };

const knexPath = require.resolve("../src/config/knex");
require.cache[knexPath] = { id: knexPath, filename: knexPath, loaded: true, exports: fakeKnex };
process.env.JWT_SECRET = "surface-test-only";
process.env.RIEGAR_VERIFY_REGISTRATION_EMAIL = "false";
const router = require("../src/routes/fincas.routes");
const authorization = "Bearer " + jwt.sign({ userId: 12 }, process.env.JWT_SECRET);

function request(method, url = "/api/fincas", body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); },
    };
    router.handle({ method, url, body, headers: { authorization } }, res,
      error => reject(error || new Error("Route missing")));
  });
}

test("superficie se normaliza, se conserva si no se envía y se puede quitar", async () => {
  const body = { nombre_finca: "Nueva", ubicacion: "Mendoza" };
  const created = await request("POST", "/api/fincas", { ...body, superficie_ha: "12,125" });
  assert.equal(created.status, 201);
  const id = created.body.fincaId;
  const own = await request("GET");
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.map(row => row.superficie_ha), [null, "12.125"]);
  const path = "/api/fincas/" + id;
  assert.equal((await request("PUT", path, { ...body, superficie_ha: 0.005 })).status, 200);
  assert.equal((await request("PUT", path, { ...body, ubicacion: "San Martín" })).status, 200);
  assert.equal((await request("GET")).body.find(row => row.id === id).superficie_ha, "0.005");
  assert.equal((await request("PUT", path, { ...body, superficie_ha: null })).status, 200);
  assert.equal((await request("GET")).body.find(row => row.id === id).superficie_ha, null);
});

test("superficies inválidas y fincas ajenas se rechazan sin escrituras", async () => {
  const before = structuredClone(rows);
  for (const superficie_ha of ["-1", "0.000", "1.0029", "10000000", "1e2", true, { value: 1 }]) {
    const body = { nombre_finca: "Ensayo", superficie_ha };
    assert.equal((await request("POST", "/api/fincas", body)).status, 400);
    assert.equal((await request("PUT", "/api/fincas/1", body)).status, 400);
  }
  assert.equal((await request("PUT", "/api/fincas/2", { superficie_ha: 9 })).status, 404);
  assert.deepEqual(rows, before);
});

test("la migración agrega una columna nullable y el chequeo positivo juntos", async () => {
  const migration = require("../db/migrations/20261207000000_add_farm_surface");
  const capture = { raw: sql => sql };
  assert.match(migration.up(capture), /ALTER TABLE fincas\s+ADD COLUMN superficie_ha DECIMAL\(10, 3\) NULL,\s+ADD CONSTRAINT fincas_superficie_positiva_ck CHECK \(superficie_ha > 0\)/);
  assert.match(migration.down(capture), /DROP CHECK fincas_superficie_positiva_ck,\s+DROP COLUMN superficie_ha/);
});

test("el perfil agrícola se guarda por propietario y permite modificar o limpiar datos puntuales", async () => {
  const profile = {
    nombre_finca: "Viñedo",
    provincia: " Mendoza ",
    departamento: "San Martín",
    localidad_finca: " Alto Verde ",
    superficie_ha: "12,5",
    superficie_irrigada_ha: "10",
    cultivo_principal: "Vid",
    sistema_riego: "Por surcos",
    observaciones: "Cuartel norte\nSuelo franco",
    user_id: 25,
    proporcion_irrigada: 77,
  };
  const created = await request("POST", "/api/fincas", profile);
  assert.equal(created.status, 201);
  const id = created.body.fincaId;
  const stored = async () => (await request("GET")).body.find(farm => farm.id === id);
  assert.deepEqual(await stored(), {
    id,
    user_id: 12,
    nombre_finca: "Viñedo",
    provincia: "Mendoza",
    departamento: "San Martín",
    localidad_finca: "Alto Verde",
    superficie_ha: "12.5",
    superficie_irrigada_ha: "10",
    cultivo_principal: "Vid",
    sistema_riego: "Por surcos",
    observaciones: "Cuartel norte\nSuelo franco",
  });
  assert.equal((await request("PUT", `/api/fincas/${id}`, { superficie_irrigada_ha: 0, observaciones: null })).status, 200);
  const edited = await stored();
  assert.equal(edited.superficie_irrigada_ha, "0");
  assert.equal(edited.cultivo_principal, "Vid");
  assert.equal(edited.observaciones, null);
  assert.equal(edited.localidad_finca, "Alto Verde");
  const path = `/api/fincas/${id}`;
  assert.equal((await request("PUT", path, { localidad_finca: " Montecaseros " })).status, 200);
  assert.equal((await stored()).localidad_finca, "Montecaseros");
  assert.equal((await request("PUT", path, { localidad_finca: null })).status, 200);
  assert.equal((await stored()).localidad_finca, null);
});

test("las hectáreas irrigadas se validan también cuando se edita solo la superficie total", async () => {
  const created = await request("POST", "/api/fincas", {
    nombre_finca: "Parcela irrigada", superficie_ha: 12.5, superficie_irrigada_ha: 10,
  });
  assert.equal(created.status, 201);
  const path = `/api/fincas/${created.body.fincaId}`;
  const before = structuredClone(rows);
  for (const body of [
    { superficie_irrigada_ha: "12,501" },
    { superficie_ha: 9 },
    { superficie_irrigada_ha: -1 },
    { superficie_irrigada_ha: "1,0055" },
    { departamento: {} },
    { localidad_finca: "a".repeat(121) },
    { observaciones: "a".repeat(1501) },
  ]) {
    assert.equal((await request("PUT", path, body)).status, 400);
  }
  assert.equal((await request("POST", "/api/fincas", { nombre_finca: "Inválida", superficie_ha: 1, superficie_irrigada_ha: 2 })).status, 400);
  assert.equal((await request("PUT", "/api/fincas/2", { provincia: "Mendoza" })).status, 404);
  assert.deepEqual(rows, before);
  assert.equal((await request("PUT", path, { superficie_ha: 9, superficie_irrigada_ha: 8 })).status, 200);
});
