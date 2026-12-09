exports.up = knex => knex.raw(`
  ALTER TABLE fincas
    ADD COLUMN provincia VARCHAR(120) NULL,
    ADD COLUMN departamento VARCHAR(120) NULL,
    ADD COLUMN superficie_irrigada_ha DECIMAL(10, 3) NULL,
    ADD COLUMN cultivo_principal VARCHAR(120) NULL,
    ADD COLUMN sistema_riego VARCHAR(80) NULL,
    ADD COLUMN observaciones VARCHAR(1500) NULL,
    ADD CONSTRAINT fincas_superficie_irrigada_ck
      CHECK (superficie_irrigada_ha >= 0 AND (superficie_ha IS NULL OR superficie_irrigada_ha <= superficie_ha))
`);

exports.down = knex => knex.raw(`
  ALTER TABLE fincas
    DROP CHECK fincas_superficie_irrigada_ck,
    DROP COLUMN provincia,
    DROP COLUMN departamento,
    DROP COLUMN superficie_irrigada_ha,
    DROP COLUMN cultivo_principal,
    DROP COLUMN sistema_riego,
    DROP COLUMN observaciones
`);
