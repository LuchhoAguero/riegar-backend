exports.config = { transaction: false };

exports.up = async knex => {
  await knex.raw(`ALTER TABLE riegos
    ADD COLUMN finalizado_en DATETIME(3) NULL,
    ADD COLUMN sistema_riego VARCHAR(120) NULL,
    ADD COLUMN superficie_ha DECIMAL(12,3) NULL,
    ADD COLUMN caudal_lps DECIMAL(12,3) NULL,
    ADD COLUMN fuente VARCHAR(24) NULL,
    ADD COLUMN metodo_volumen VARCHAR(16) NULL,
    ADD COLUMN responsable VARCHAR(120) NULL`);
  await knex.raw(`ALTER TABLE tareas_finca
    MODIFY COLUMN estado ENUM('pendiente','completada','cancelada','en_progreso') NOT NULL DEFAULT 'pendiente',
    ADD COLUMN categoria VARCHAR(32) NULL,
    ADD COLUMN prioridad VARCHAR(12) NOT NULL DEFAULT 'media',
    ADD COLUMN descripcion VARCHAR(1500) NULL,
    ADD COLUMN limite_en DATETIME(3) NULL,
    ADD COLUMN responsable VARCHAR(120) NULL,
    ADD COLUMN observacion_final VARCHAR(1500) NULL,
    ADD COLUMN motivo_cancelacion VARCHAR(1500) NULL`);
  // Both open states require a null close time. Historic rows already satisfy this rule.
  await knex.raw(`ALTER TABLE tareas_finca DROP CHECK tareas_cierre_ck,
    ADD CONSTRAINT tareas_estado_cierre_ck CHECK ((estado IN ('pendiente','en_progreso')) = (cerrada_en IS NULL))`);
  await knex.raw(`
    CREATE TABLE turnos_agua (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, finca_id INT UNSIGNED NOT NULL,
      sector_id INT UNSIGNED NULL, inicio_en DATETIME(3) NOT NULL, fin_en DATETIME(3) NOT NULL,
      caudal_lps DECIMAL(12,3) NULL, fuente VARCHAR(24) NULL, observaciones VARCHAR(1500) NULL,
      estado ENUM('programado','en_curso','finalizado','cancelado') NOT NULL DEFAULT 'programado',
      riego_id INT UNSIGNED NULL,
      registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      creado_en DATETIME(3) NOT NULL, actualizado_en DATETIME(3) NOT NULL,
      FOREIGN KEY (finca_id) REFERENCES fincas(id),
      FOREIGN KEY (sector_id, finca_id) REFERENCES sectores_finca(id, finca_id),
      FOREIGN KEY (riego_id, finca_id) REFERENCES riegos(id, finca_id),
      CONSTRAINT turnos_periodo_ck CHECK (fin_en > inicio_en),
      UNIQUE KEY turnos_registro (finca_id, registro_id),
      UNIQUE KEY turnos_riego (riego_id, finca_id),
      KEY turnos_busqueda (finca_id, estado, inicio_en, id)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4
  `);
};

exports.down = async () => {
  throw new Error("Volvé a la versión anterior de la aplicación conservando los datos y el esquema aditivo.");
};
