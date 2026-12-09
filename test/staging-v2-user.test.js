const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const jwt = require("jsonwebtoken");
const golden = require("./fixtures/irrigation-v2-golden");
const { ACTIVE_V1, ACTIVE_V2, ACTIVE_DESCRIPTOR } = require("../src/services/irrigation-simulations.versions");
const { mapCalculationToSnapshotVersioned } = require("../src/services/irrigation-simulations.versioned-mapper");
const { trialOptions, signChallenge } = require("./helpers/staging-trial-fixture.cjs");

const secret = "offline-trial-guard-key-not-a-real-secret";
const origin = "https://riegar-academico.netlify.app";
const state = { rows: [], calls: 0, inserts: 0 };
const pilotSaves = new Set();
const farms = [{ id: 7, user_id: 2 }, { id: 8, user_id: 1 }, { id: 9, user_id: 3 }];
function db(table) {
  state.calls++;
  let filters = {};
  const selected = () => (table === "fincas" ? farms : state.rows).filter(row => Object.entries(filters).every(([key, value]) =>
    key === "f.user_id" ? farms.some(farm => farm.id === row.finca_id && farm.user_id === value) : row[key.replace(/^s\./, "")] === value));
  const chain = {
    where(value) { filters = value; return chain; }, forShare() { return chain; }, join() { return chain; }, select() { return chain; }, orderBy() { return chain; },
    async first() { return selected()[0]; }, async limit(count) { return selected().slice(0, count); },
    async insert(snapshot) {
      if (table === "irrigation_pilot_saves") {
        if (pilotSaves.has(snapshot.user_id)) throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
        pilotSaves.add(snapshot.user_id);
        return [snapshot.user_id];
      }
      const id = 101 + state.inserts++; state.rows.push({ id, ...snapshot }); return [id]; },
  };
  return chain;
}
db.transaction = callback => callback(db);
const filename = require.resolve("../src/config/knex");
require.cache[filename] = { id: filename, filename, loaded: true, exports: db };
const { createApp } = require("../src/app");
const base = "/api/fincas/7/irrigation-simulations";
const capability = "/api/capabilities/irrigation";
const payload = () => ({ ...structuredClone(golden.input), name: "Ensayo offline autorizado" });

async function scenario(policy, check) {
  state.rows = []; state.calls = 0; state.inserts = 0; pilotSaves.clear();
  const prior = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  const server = createApp({ staging: { origin, ready: async () => {}, log: () => {}, creationEnabled: true,
    ...(policy.creationScope === undefined || policy.creationScope === "trial" ? trialOptions(2, 7) : {}), ...policy } }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = "http://127.0.0.1:" + server.address().port;
    let challenge;
    const request = async (path, userId, options = {}) => {
      const response = await fetch(address + path, {
        ...options, headers: { Origin: origin, ...(userId === undefined ? {} : { Authorization: "Bearer " + jwt.sign({ userId }, secret, { expiresIn: "5m" }) }),
          ...(options.method === "POST" && userId === 2 && challenge ? { "X-Riegar-Trial-Permit": signChallenge(challenge) } : {}), ...options.headers },
      });
      if (path.startsWith(capability) && response.status === 200) challenge = (await response.clone().json()).trial;
      return response;
    };
    await check(request);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (prior === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prior;
  }
}
const post = body => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("owner policy: two authenticated owners calculate on their own farms and read the saved snapshots", async () => {
  await scenario({ creationScope: "owners" }, async request => {
    const owners = [[2, 7], [1, 8]];
    const snapshots = await Promise.all(owners.map(async ([userId, fincaId]) => {
      const path = `/api/fincas/${fincaId}/irrigation-simulations`;
      const declared = await request(capability, userId);
      assert.equal(declared.status, 200);
      assert.deepEqual(await declared.json(), {
        contractVersion: ACTIVE_V2.contractVersion, modelVersion: ACTIVE_V2.modelVersion, sourceHash: ACTIVE_V2.sourceHash,
        creationEnabled: true, creationScope: "owners", frontendOrigin: origin, irrigationDate: true,
      });
      const irrigatedAt = "2026-12-08T11:30:00.000Z";
      const response = await request(path, userId, post({ ...payload(), irrigatedAt }));
      assert.equal(response.status, 201);
      const snapshot = await response.json();
      assert.equal(snapshot.simulation.fincaId, fincaId);
      assert.equal(snapshot.simulation.irrigatedAt, irrigatedAt);
      assert.deepEqual(snapshot.input, golden.input);
      assert.deepEqual(snapshot.output, golden.output);
      const history = await request(path, userId);
      assert.equal(history.status, 200);
      const first = (await history.json()).items[0].simulation;
      assert.equal(first.id, snapshot.simulation.id);
      assert.equal(first.irrigatedAt, irrigatedAt);
      const detail = await request(`${path}/${snapshot.simulation.id}`, userId);
      assert.equal(detail.status, 200);
      assert.deepEqual(await detail.json(), snapshot);
      const other = userId === 1 ? 2 : 1;
      assert.equal((await request(path, other)).status, 404);
      assert.equal((await request(`${path}/${snapshot.simulation.id}`, other)).status, 404);
      assert.equal((await request(path, other, post(payload()))).status, 404);
      const again = await request(path, userId, post(payload()));
      assert.equal(again.status, 201);
      const undated = (await again.json()).simulation;
      assert.notEqual(undated.id, snapshot.simulation.id);
      assert.equal(undated.irrigatedAt, undefined);
      const historyAfterSave = await request(path, userId);
      assert.equal((await historyAfterSave.json()).items.length, 2);
      return snapshot.simulation.id;
    }));
    assert.equal(new Set(snapshots).size, 2);
    assert.equal(state.inserts, 4);
  });
});

test("pilot policy: two allowed JWT identities and an excluded third owner", async () => {
  await scenario({ creationScope: "pilot", pilotUserIds: [2, 1] }, async request => {
    const capabilityFor = async userId => (await request(capability, userId)).json();
    for (const userId of [2, 1]) {
      const declared = await capabilityFor(userId);
      assert.equal(declared.creationEnabled, true);
      assert.equal(declared.creationScope, "pilot");
      assert.ok(!Object.hasOwn(declared, "pilotUserIds"));
    }
    for (const userId of [3, "2"]) {
      const declared = await capabilityFor(userId);
      assert.equal(declared.creationEnabled, false);
      assert.ok(!Object.hasOwn(declared, "creationScope"));
    }
    const thirdFarm = "/api/fincas/9/irrigation-simulations";
    const calls = state.calls;
    assert.equal((await request(thirdFarm, 3, post({ ...payload(), userId: 2 }))).status, 403);
    assert.equal(state.calls, calls);
    assert.equal((await request(thirdFarm, 3)).status, 200);
    assert.equal((await request(base, 1, post(payload()))).status, 404);
    const snapshots = await Promise.all([[base, 2], ["/api/fincas/8/irrigation-simulations", 1]]
      .map(async ([route, userId]) => {
        const response = await request(route, userId, post(payload()));
        assert.equal(response.status, 201);
        return response.json();
      }));
    assert.equal(new Set(snapshots.map(snapshot => snapshot.simulation.id)).size, 2);
    const retry = await request(base, 2, post(payload()));
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, "PILOT_ALREADY_SAVED");
    assert.equal(pilotSaves.size, 2);
    assert.equal((await request(`${base}/${snapshots[0].simulation.id}`, 3)).status, 404);
    assert.equal(state.inserts, 2);
  });
});

test("pilot policy: invalid, mixed or disabled settings cannot reach SQL", async () => {
  const invalidPolicies = [
    { creationScope: "pilot" },
    { creationScope: "pilot", pilotUserIds: [2, 2] },
    { creationScope: "pilot", pilotUserIds: [2, "1"] },
    { creationScope: "pilot", pilotUserIds: [2, 1], creationUserId: 2 },
    { creationScope: "pilot", pilotUserIds: [2, 1], creationEnabled: false },
    { creationScope: "owners", pilotUserIds: [2, 1] },
    { creationScope: "trial", pilotUserIds: [2, 1] },
  ];
  for (const policy of invalidPolicies) {
    await scenario(policy, async request => {
      assert.equal((await (await request(capability, 2)).json()).creationEnabled, false);
      assert.equal((await request(base, 2, post(payload()))).status, 403);
      assert.equal(state.calls, 0);
    });
  }
});

test("owner policy: gate verifies JWT and Origin and delegates payload validation before writing", async () => {
  await scenario({ creationScope: "owners" }, async request => {
    assert.equal((await request(capability, undefined)).status, 401);
    assert.equal((await request(base, undefined, post(payload()))).status, 401);
    const foreignToken = jwt.sign({ userId: 2 }, "other-offline-key");
    const forged = post(payload());
    forged.headers.Authorization = `Bearer ${foreignToken}`;
    assert.equal((await request(base, undefined, forged)).status, 403);
    for (const userId of ["2", 0, null, -1, 4294967296]) {
      assert.equal((await (await request(capability, userId)).json()).creationEnabled, false);
      assert.equal((await request(base, userId, post(payload()))).status, 403);
    }
    for (const Origin of ["", "https://foreign.invalid"]) {
      const attempt = post(payload());
      attempt.headers.Origin = Origin;
      assert.equal((await request(base, 2, attempt)).status, 403);
    }
    for (const field of ["userId", "contractVersion", "modelVersion", "sourceHash"]) {
      assert.equal((await request(base, 2, post({ ...payload(), [field]: "invalid" }))).status, 400);
    }
    const invalid = payload();
    invalid.furrow.furrowCount = -1;
    assert.equal((await request(base, 2, post(invalid))).status, 400);
    assert.equal(state.inserts, 0);
  });
});

test("owner policy: disabled or conflicting settings close writes, and lost readiness closes capability", async () => {
  for (const extra of [{ creationEnabled: false }, { creationUserId: 2 }]) {
    await scenario({ creationScope: "owners", ...extra }, async request => {
      assert.equal((await (await request(capability, 2)).json()).creationEnabled, false);
      assert.equal((await request(base, 2, post(payload()))).status, 403);
      assert.equal(state.calls, 0);
    });
  }
  await scenario({ creationScope: "owners", ready: async () => { throw new Error("offline"); } }, async request => {
    const response = await request(capability, 2);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "IRRIGATION_MODEL_UNAVAILABLE");
  });
});

test("trial guard: la cuenta configurada obtiene capacidad y 201 con el motor V2 existente", async () => {
  await scenario({}, async request => {
    const declared = await request(capability, 2);
    assert.equal(declared.status, 200);
    assert.equal((await declared.json()).creationEnabled, true);
    const response = await request(base, 2, post(payload()));
    assert.equal(response.status, 201);
    const snapshot = await response.json();
    assert.equal(snapshot.simulation.id, 101);
    assert.deepEqual(snapshot.input, golden.input);
    assert.deepEqual(snapshot.output, golden.output);
    assert.equal(snapshot.model.contractVersion, ACTIVE_V2.contractVersion);
    assert.equal(state.inserts, 1);
    const calls = state.calls;
    const repeated = await request(base, 2, post(payload()));
    assert.equal(repeated.status, 403);
    assert.equal(state.calls, calls);
    assert.equal(state.inserts, 1);
    assert.equal((await (await request(capability, 2)).json()).creationEnabled, false);
  });
});

for (const userId of [1, 3, "2", null]) test(`trial guard: JWT válido de usuario ${JSON.stringify(userId)} no habilita creación`, async () => {
  await scenario({}, async request => {
    const declared = await (await request(capability + "?userId=2", userId)).json();
    assert.equal(declared.creationEnabled, false);
    assert.ok(!Object.hasOwn(declared, "creationUserId"));
    assert.ok(!Object.hasOwn(declared, "userId"));
    const response = await request("/api/fincas/8/irrigation-simulations", userId, post(payload()));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "SIMULATION_CREATION_DISABLED");
    assert.equal(state.calls, 0, "Rechazo anterior a consultas, cálculo o inserción");
    assert.equal(state.inserts, 0);
  });
});

for (const path of [base + "?creationUserId=2", base + "/", "/api/FINCAS/7/irrigation-simulations"]) test(`trial guard: cuerpo, cabecera y URL no sustituyen el usuario autenticado ${path}`, async () => {
  await scenario({}, async request => {
    const response = await request(path, 1, { ...post({ ...payload(), userId: 2, creationUserId: 2 }), headers: { "Content-Type": "application/json", "X-Riegar-User-Id": "2" } });
    assert.equal(response.status, 403);
    assert.equal(state.calls, 0);
  });
});

for (const creationUserId of [undefined, null, 0, -1, "2", NaN, 4294967296]) test(`trial guard: composición directa sin ID numérico válido ${String(creationUserId)} bloquea`, async () => {
  await scenario({ creationUserId }, async request => {
    assert.equal((await (await request(capability, 2)).json()).creationEnabled, false);
    assert.equal((await request(base, 2, post(payload()))).status, 403);
    assert.equal(state.calls, 0);
  });
});

test("trial guard: bandera apagada bloquea incluso a la cuenta autorizada", async () => {
  await scenario({ creationEnabled: false }, async request => {
    const declared = await (await request(capability, 2)).json();
    assert.equal(declared.creationEnabled, false);
    assert.equal(declared.contractVersion, ACTIVE_V1.contractVersion);
    assert.equal((await request(base, 2, post(payload()))).status, 403);
    assert.equal(state.calls, 0);
  });
});

test("trial guard: falta de JWT o firma ajena no autentica a la cuenta configurada", async () => {
  await scenario({}, async request => {
    assert.equal((await request(capability, undefined)).status, 401);
    assert.equal((await request(base, undefined, post(payload()))).status, 401);
    const invalid = jwt.sign({ userId: 2 }, "other-offline-key", { expiresIn: "5m" });
    assert.equal((await request(base, undefined, { ...post(payload()), headers: { Authorization: "Bearer " + invalid, "Content-Type": "application/json" } })).status, 403);
    assert.equal(state.calls, 0);
  });
});

test("trial guard: la cuenta autorizada conserva Origin obligatorio y ownership", async () => {
  await scenario({}, async request => {
    for (const Origin of ["", "https://foreign.invalid"]) {
      assert.equal((await request(base, 2, { ...post(payload()), headers: { Origin, "Content-Type": "application/json" } })).status, 403);
      assert.equal(state.calls, 0);
    }
    assert.equal((await request("/api/fincas/8/irrigation-simulations", 2, post(payload()))).status, 403);
    assert.equal((await request("/api/fincas/8/irrigation-simulations/101", 2)).status, 404);
    assert.equal(state.inserts, 0);
  });
});

test("trial guard: otros usuarios mantienen HISTORY y DETAIL propios sin permiso de creación", async () => {
  await scenario({}, async request => {
    const result = ACTIVE_V2.calculate(structuredClone(golden.input));
    const snapshot = mapCalculationToSnapshotVersioned({ fincaId: 8, name: "Histórico offline", calculationResult: result, createdAt: new Date("2026-11-18T12:00:00.000Z") }, { descriptor: ACTIVE_V2 });
    state.rows.push({ id: 202, ...snapshot });
    const history = await request("/api/fincas/8/irrigation-simulations", 1);
    assert.equal(history.status, 200);
    assert.equal((await history.json()).items[0].simulation.id, 202);
    const detail = await request("/api/fincas/8/irrigation-simulations/202", 1);
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).output, golden.output);
    assert.equal((await request("/api/fincas/8/irrigation-simulations/202", 2)).status, 404);
    const calls = state.calls;
    assert.equal((await request("/api/fincas/8/irrigation-simulations", 1, post(payload()))).status, 403);
    assert.equal(state.calls, calls);
    assert.equal(state.inserts, 0);
  });
  assert.equal(ACTIVE_DESCRIPTOR, ACTIVE_V1);
});
