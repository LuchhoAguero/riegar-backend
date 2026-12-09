exports.up = knex => knex.raw(`
  ALTER TABLE fincas
    ADD COLUMN superficie_ha DECIMAL(10, 3) NULL,
    ADD CONSTRAINT fincas_superficie_positiva_ck CHECK (superficie_ha > 0)
`);

exports.down = knex => knex.raw(`
  ALTER TABLE fincas
    DROP CHECK fincas_superficie_positiva_ck,
    DROP COLUMN superficie_ha
`);
