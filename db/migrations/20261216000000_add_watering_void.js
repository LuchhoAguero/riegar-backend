exports.config = { transaction: false };

exports.up = knex => knex.raw(`
  ALTER TABLE riegos
    ADD COLUMN anulado_en DATETIME(3) NULL,
    ADD COLUMN motivo_anulacion VARCHAR(500) NULL,
    ADD CONSTRAINT riegos_anulacion_ck CHECK (
      (anulado_en IS NULL AND motivo_anulacion IS NULL)
      OR (anulado_en IS NOT NULL AND motivo_anulacion IS NOT NULL AND CHAR_LENGTH(TRIM(motivo_anulacion)) > 0)
    )
`);

exports.down = async () => {
  throw new Error("La reversión de la aplicación debe conservar el historial de anulaciones.");
};
