exports.up = async function (knex) {
  await knex.schema.createTable("irrigation_pilot_saves", table => {
    table.engine("InnoDB");
    table.integer("user_id").unsigned().primary();
  });
};

exports.down = async function () {
  throw new Error("La reversión de aplicación conserva el registro de consumos del piloto.");
};
