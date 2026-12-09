exports.config = { transaction: false };

exports.up = knex => knex.raw(`
  CREATE TABLE tareas_finca (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    finca_id INT UNSIGNED NOT NULL,
    titulo VARCHAR(120) NOT NULL,
    tipo ENUM('general', 'riego') NOT NULL DEFAULT 'general',
    programada_en DATETIME(3) NULL,
    observaciones VARCHAR(1500) NULL,
    estado ENUM('pendiente', 'completada', 'cancelada') NOT NULL DEFAULT 'pendiente',
    cerrada_en DATETIME(3) NULL,
    riego_id INT UNSIGNED NULL,
    registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    creado_en DATETIME(3) NOT NULL,
    actualizado_en DATETIME(3) NOT NULL,
    CONSTRAINT tareas_finca_fk FOREIGN KEY (finca_id) REFERENCES fincas (id) ON DELETE RESTRICT,
    CONSTRAINT tareas_riego_fk FOREIGN KEY (riego_id, finca_id) REFERENCES riegos (id, finca_id) ON DELETE RESTRICT,
    CONSTRAINT tareas_cierre_ck CHECK ((estado = 'pendiente') = (cerrada_en IS NULL)),
    CONSTRAINT tareas_riego_ck CHECK (riego_id IS NULL OR (tipo = 'riego' AND estado = 'completada')),
    UNIQUE KEY tareas_finca_registro_uq (finca_id, registro_id),
    UNIQUE KEY tareas_riego_uq (riego_id, finca_id),
    KEY tareas_finca_estado_fecha_ix (finca_id, estado, programada_en, id)
  ) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4
`);

exports.down = knex => knex.raw("DROP TABLE tareas_finca");
