exports.config = { transaction: false };

exports.up = async knex => {
  await knex.raw(`
    CREATE TABLE sectores_finca (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      finca_id INT UNSIGNED NOT NULL,
      nombre VARCHAR(120) NOT NULL,
      codigo VARCHAR(32) NULL,
      superficie_ha DECIMAL(12,3) NOT NULL,
      cultivo VARCHAR(120) NOT NULL,
      variedad VARCHAR(120) NULL,
      sistema_riego VARCHAR(120) NULL,
      implantacion DATE NULL,
      estado_productivo ENUM('implantacion','produccion','descanso','otro') NOT NULL,
      tipo_suelo VARCHAR(120) NULL,
      observaciones VARCHAR(1500) NULL,
      archivado_en DATETIME(3) NULL,
      registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      creado_en DATETIME(3) NOT NULL,
      actualizado_en DATETIME(3) NOT NULL,
      CONSTRAINT sectores_finca_fk FOREIGN KEY (finca_id) REFERENCES fincas(id),
      CONSTRAINT sectores_superficie_ck CHECK (superficie_ha > 0),
      UNIQUE KEY sectores_id_finca (id, finca_id),
      UNIQUE KEY sectores_registro (finca_id, registro_id),
      KEY sectores_activos (finca_id, archivado_en, id)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4
  `);
  for (const [table, prefix] of [["riegos", "riego"], ["tareas_finca", "tarea"], ["irrigation_simulations", "simulacion"]]) {
    await knex.raw(`ALTER TABLE ${table}
      ADD COLUMN sector_id INT UNSIGNED NULL,
      ADD CONSTRAINT ${prefix}_sector_fk FOREIGN KEY (sector_id, finca_id) REFERENCES sectores_finca(id, finca_id)`);
  }
};

exports.down = async knex => {
  for (const [table, prefix] of [["irrigation_simulations", "simulacion"], ["tareas_finca", "tarea"], ["riegos", "riego"]]) {
    await knex.raw(`ALTER TABLE ${table} DROP FOREIGN KEY ${prefix}_sector_fk, DROP COLUMN sector_id`);
  }
  await knex.raw("DROP TABLE sectores_finca");
};
