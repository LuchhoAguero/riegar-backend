exports.config = { transaction: false };

exports.up = knex => knex.raw(`
  ALTER TABLE irrigation_simulations
    ADD COLUMN riego_id INT UNSIGNED NULL,
    ADD CONSTRAINT irr_sim_riego_finca_fk
      FOREIGN KEY (riego_id, finca_id) REFERENCES riegos (id, finca_id) ON DELETE RESTRICT
`);

exports.down = knex => knex.raw(`
  ALTER TABLE irrigation_simulations
    DROP FOREIGN KEY irr_sim_riego_finca_fk,
    DROP COLUMN riego_id
`);
