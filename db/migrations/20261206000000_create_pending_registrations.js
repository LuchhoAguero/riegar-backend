exports.up = (knex) => knex.schema.createTable("pending_registrations", (table) => {
  table.string("email", 254).primary();
  table.string("nombre").notNullable();
  table.string("password_hash", 60).notNullable();
  table.string("token_hash", 64).notNullable().unique();
  table.dateTime("requested_at", { precision: 3 }).notNullable();
  table.dateTime("expires_at", { precision: 3 }).notNullable().index();
});

exports.down = (knex) => knex.schema.dropTable("pending_registrations");
