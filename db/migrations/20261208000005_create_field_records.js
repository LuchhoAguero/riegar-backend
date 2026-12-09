exports.config = { transaction: false };

exports.up = async knex => {
  await knex.raw(`
    CREATE TABLE observaciones_campo (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, finca_id INT UNSIGNED NOT NULL,
      sector_id INT UNSIGNED NULL, autor_id INT UNSIGNED NOT NULL,
      titulo VARCHAR(120) NOT NULL, realizado_en DATETIME(3) NOT NULL, categoria VARCHAR(32) NOT NULL,
      importancia VARCHAR(12) NOT NULL, descripcion VARCHAR(3000) NOT NULL, estado_cultivo VARCHAR(120) NULL,
      problema VARCHAR(1500) NULL, recomendacion VARCHAR(1500) NULL, accion VARCHAR(1500) NULL,
      revision_en DATETIME(3) NULL,
      registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      creado_en DATETIME(3) NOT NULL, actualizado_en DATETIME(3) NOT NULL,
      FOREIGN KEY (finca_id) REFERENCES fincas(id), FOREIGN KEY (autor_id) REFERENCES users(id),
      FOREIGN KEY (sector_id, finca_id) REFERENCES sectores_finca(id, finca_id),
      UNIQUE KEY obs_id_finca (id, finca_id), UNIQUE KEY obs_registro (finca_id, registro_id),
      KEY obs_historial (finca_id, realizado_en, id), KEY obs_revision (finca_id, revision_en)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4
  `);
  await knex.raw(`ALTER TABLE tareas_finca
    ADD COLUMN observacion_id INT UNSIGNED NULL,
    ADD COLUMN frecuencia VARCHAR(12) NULL,
    ADD COLUMN intervalo_dias SMALLINT UNSIGNED NULL,
    ADD COLUMN serie_id INT UNSIGNED NULL,
    ADD COLUMN tarea_previa_id INT UNSIGNED NULL,
    ADD CONSTRAINT tareas_frecuencia_ck CHECK (frecuencia IS NULL OR programada_en IS NOT NULL),
    ADD FOREIGN KEY (observacion_id, finca_id) REFERENCES observaciones_campo(id, finca_id),
    ADD UNIQUE KEY tareas_serie_fecha (finca_id, serie_id, programada_en),
    ADD UNIQUE KEY tareas_siguiente (finca_id, tarea_previa_id),
    ADD UNIQUE KEY tareas_observacion (finca_id, observacion_id),
    ADD UNIQUE KEY tareas_id_finca (id, finca_id)`);
  await knex.raw(`
    CREATE TABLE tareas_historial (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, finca_id INT UNSIGNED NOT NULL, tarea_id INT UNSIGNED NOT NULL,
      estado_anterior VARCHAR(16) NOT NULL, estado_nuevo VARCHAR(16) NOT NULL,
      nota VARCHAR(1500) NULL, ocurrido_en DATETIME(3) NOT NULL,
      FOREIGN KEY (tarea_id, finca_id) REFERENCES tareas_finca(id, finca_id),
      KEY tareas_historial_busqueda (finca_id, tarea_id, ocurrido_en, id)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4
  `);
  await knex.raw(`
    CREATE TABLE tratamientos_finca (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, finca_id INT UNSIGNED NOT NULL, sector_id INT UNSIGNED NULL,
      realizado_en DATETIME(3) NOT NULL, categoria VARCHAR(32) NOT NULL,
      producto VARCHAR(160) NOT NULL, principio_activo VARCHAR(160) NULL, objetivo VARCHAR(500) NULL,
      dosis DECIMAL(12,3) NULL, unidad_dosis VARCHAR(12) NULL, superficie_ha DECIMAL(12,3) NULL,
      cantidad_total DECIMAL(12,3) NULL, unidad_total VARCHAR(12) NULL,
      metodo VARCHAR(120) NULL, responsable VARCHAR(120) NULL, observaciones VARCHAR(2000) NULL,
      carencia_dias SMALLINT UNSIGNED NULL, reingreso_horas SMALLINT UNSIGNED NULL,
      observacion_id INT UNSIGNED NULL, tarea_id INT UNSIGNED NULL,
      registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      creado_en DATETIME(3) NOT NULL, actualizado_en DATETIME(3) NOT NULL,
      FOREIGN KEY (finca_id) REFERENCES fincas(id),
      FOREIGN KEY (sector_id, finca_id) REFERENCES sectores_finca(id, finca_id),
      FOREIGN KEY (observacion_id, finca_id) REFERENCES observaciones_campo(id, finca_id),
      FOREIGN KEY (tarea_id, finca_id) REFERENCES tareas_finca(id, finca_id),
      UNIQUE KEY tratamientos_registro (finca_id, registro_id),
      KEY tratamientos_historial (finca_id, realizado_en, id)
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4
  `);
  await knex.raw(`ALTER TABLE fincas ADD COLUMN localidad VARCHAR(120) NULL,
    ADD COLUMN latitud DECIMAL(9,6) NULL, ADD COLUMN longitud DECIMAL(9,6) NULL`);
};

exports.down = async () => {
  throw new Error("Volvé a la versión anterior de la aplicación conservando los registros de campo.");
};
