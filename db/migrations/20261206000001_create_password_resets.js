exports.up = (knex) => knex.schema.createTable("password_resets", (table) => {
  table.integer("user_id").unsigned().primary().references("users.id").onDelete("CASCADE");
  table.string("token_hash", 64).notNullable().unique();
  table.dateTime("requested_at", { precision: 3 }).notNullable();
  table.dateTime("expires_at", { precision: 3 }).notNullable();
});

exports.down = (knex) => knex.schema.dropTable("password_resets");
