exports.up = knex => knex.schema.alterTable("irrigation_simulations", table => {
  table.datetime("field_irrigated_at", { precision: 3 }).nullable();
});

exports.down = knex => knex.schema.alterTable("irrigation_simulations", table => {
  table.dropColumn("field_irrigated_at");
});
