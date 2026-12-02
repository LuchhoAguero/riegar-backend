const assert = require("node:assert/strict");
const test = require("node:test");
const { createIrrigationSimulationService } = require("../src/services/irrigation-simulations.service");
const { ACTIVE_V2 } = require("../src/services/irrigation-simulations.versions");
const { input } = require("./fixtures/irrigation-v2-golden");

test("pilot budget is atomic with its snapshot, survives service recreation and covers every farm", async () => {
  const farms = [{ id: 7, user_id: 1 }, { id: 8, user_id: 1 }, { id: 9, user_id: 2 }];
  let committed = { owners: new Set(), rows: [] };
  let tail = Promise.resolve(), failNextInsert = true;
  const knex = { transaction(callback) {
    const request = tail.then(async () => {
      const state = structuredClone(committed);
      function trx(table) {
        if (table === "fincas") return { where: ({ id, user_id }) => ({
          forShare() {}, first: async () => farms.find(farm => farm.id === id && farm.user_id === user_id),
        }) };
        if (table === "irrigation_pilot_saves") return { insert: async ({ user_id }) => {
          if (state.owners.has(user_id)) throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
          state.owners.add(user_id);
        } };
        if (table === "irrigation_simulations as s") return { join: () => ({
          where: filter => ({ select: () => ({ first: async () => state.rows.find(row => row.id === filter["s.id"]) }) }),
        }) };
        assert.equal(table, "irrigation_simulations");
        return { insert: async values => {
          if (failNextInsert) {
            failNextInsert = false;
            throw new Error("snapshot write failed");
          }
          const id = state.rows.length + 1;
          state.rows.push({ ...values, id });
          return [id];
        } };
      }
      const result = await callback(trx);
      committed = state;
      return result;
    });
    tail = request.catch(() => {});
    return request;
  } };
  const createService = () => createIrrigationSimulationService(knex, { descriptor: ACTIVE_V2, limitPilotSave: true });
  const create = (userId, fincaId) => createService().create({ userId, fincaId, canonicalInput: input });
  assert.equal((await create(1, 9)).kind, "FARM_NOT_FOUND");
  await assert.rejects(create(1, 7), /snapshot write failed/);
  assert.equal(committed.owners.size, 0);
  const concurrent = await Promise.all([create(1, 7), create(1, 8), create(2, 9)]);
  assert.deepEqual(concurrent.map(result => result.kind).sort(), ["PILOT_ALREADY_SAVED", "SUCCESS", "SUCCESS"]);
  assert.equal((await create(1, 8)).kind, "PILOT_ALREADY_SAVED");
  assert.equal(committed.owners.size, 2);
  assert.equal(committed.rows.length, 2);
});
