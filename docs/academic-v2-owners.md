# Guardado V2 para propietarios en la demo académica

`node src/staging-server.js` mantiene las escrituras V2 cerradas por defecto. El alcance `trial` conserva el ensayo firmado de un solo uso. Es el alcance predeterminado y requiere sus cuatro variables de ensayo cuando se enciende el flag.

El alcance general exige `RIEGAR_DEMO_V2_SCOPE=owners` y `RIEGAR_DEMO_ENABLE_V2=true`. Quitá del servicio `RIEGAR_DEMO_V2_USER_ID`, `RIEGAR_DEMO_V2_FARM_ID`, `RIEGAR_DEMO_V2_TRIAL_ID` y `RIEGAR_DEMO_V2_PUBLIC_KEY` antes de habilitarlo. El arranque rechaza una configuración mixta y cualquier valor de alcance distinto de `trial` u `owners`.

La capacidad autenticada anuncia `creationScope: "owners"` con el modelo, contrato y hash V2 después del control de disponibilidad. El frontend académico debe requerir ese alcance junto con su opt-in `VITE_RIEGAR_REAL_V2=true`. Cada POST sigue requiriendo JWT con ID entero, `Origin` académico exacto y el contrato JSON V2. El router fija el descriptor en el servidor. La transacción comprueba el propietario real de la finca antes de calcular e insertar.

Publicá el backend y el frontend con los flags de escritura apagados antes de autorizar una prueba pública. Confirmá los commits desplegados, el origen, `/api/health`, `/api/ready`, el alcance efectivo de SQL y la lectura autenticada del historial existente. Activá el backend primero y el frontend después solo en la ventana autorizada. El conjunto de permisos del runtime debe permitir `SELECT` e `INSERT` en `riegar_academic_staging.irrigation_simulations` y conservar los permisos previos sobre las demás tablas. Este cambio no incluye grants ni migraciones.

Para cerrar la escritura, configurá `RIEGAR_DEMO_ENABLE_V2=false` en Render y desplegá. Comprobá capacidad autenticada cerrada y el mismo snapshot en HISTORY y DETAIL. Volvé a compilar Netlify con `VITE_RIEGAR_REAL_V2=false`. Los lectores eligen el descriptor por la versión guardada.

El asistente bloquea duplicados en la sesión y evita reintentos automáticos de POST inciertos. Cada POST válido independiente en alcance `owners` puede guardar una fila nueva. Para un resultado incierto, consultá el historial antes de repetirlo. La idempotencia duradera requeriría una clave por intento, un índice único con alcance de finca y un replay que devuelva el snapshot original después de verificar identidad y huella del payload. Evaluá ese cambio de esquema por separado.
