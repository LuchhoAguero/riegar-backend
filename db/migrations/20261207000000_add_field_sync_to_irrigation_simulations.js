// Keep the columns and their unique index in the same atomic MySQL DDL statement.
exports.up = knex => knex.raw(`
  ALTER TABLE irrigation_simulations
    ADD COLUMN field_record_id VARCHAR(36) NULL,
    ADD COLUMN field_record_hash VARCHAR(64) NULL,
    ADD UNIQUE INDEX irrigation_field_record_unique (finca_id, field_record_id)
`);

exports.down = knex => knex.raw(`
  ALTER TABLE irrigation_simulations
    DROP INDEX irrigation_field_record_unique,
    DROP COLUMN field_record_id,
    DROP COLUMN field_record_hash
`);
