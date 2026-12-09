exports.config = { transaction: false };

exports.up = knex => knex.raw(`
  CREATE TABLE riegos (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    finca_id INT UNSIGNED NOT NULL,
    realizado_en DATETIME(3) NOT NULL,
    sector VARCHAR(120) NULL,
    duracion_min DECIMAL(9, 3) NULL,
    volumen_m3 DECIMAL(12, 3) NULL,
    observaciones VARCHAR(1500) NULL,
    registro_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    registro_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    creado_en DATETIME(3) NOT NULL,
    actualizado_en DATETIME(3) NOT NULL,
    CONSTRAINT riegos_finca_fk FOREIGN KEY (finca_id) REFERENCES fincas (id) ON DELETE RESTRICT,
    CONSTRAINT riegos_duracion_ck CHECK (duracion_min > 0),
    CONSTRAINT riegos_volumen_ck CHECK (volumen_m3 > 0),
    UNIQUE KEY riegos_finca_registro_uq (finca_id, registro_id),
    UNIQUE KEY riegos_id_finca_uq (id, finca_id),
    KEY riegos_finca_fecha_ix (finca_id, realizado_en, id)
  ) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4
`);

exports.down = knex => knex.raw("DROP TABLE riegos");
