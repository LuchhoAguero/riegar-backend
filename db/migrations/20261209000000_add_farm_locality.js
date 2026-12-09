exports.up = knex => knex.raw("ALTER TABLE fincas ADD COLUMN localidad_finca VARCHAR(120) NULL");

exports.down = async () => {
  throw new Error("Volvé a la versión anterior de la aplicación conservando las localidades cargadas.");
};
