# API de RiegAR

Node.js, Express, Knex y MySQL 8.4. La API pública actual corre en Render y utiliza AWS RDS en Ohio.

| Perfil | Rama | Esquema | Usuario MySQL |
| --- | --- | --- | --- |
| QA | qa | riegar_qa | riegar_qa_runtime |
| Producción | main | riegar_prod | riegar_prod_runtime |

El perfil anterior sigue disponible para el despliegue en uso mientras se prepara la migración. El nombre del esquema anterior se mantiene únicamente para que ese servicio pueda arrancar durante la transición.

## QA en AWS y Render

1. Ejecutá npm ci. Desde una terminal con acceso administrativo a RDS, ejecutá scripts/Preparar-QA-RDS.ps1. Pedirá las claves mediante entrada oculta. Prepara el esquema de QA, aplica las migraciones y comprueba conexión TLS y permisos. Usá la misma clave de QA en Render. Si ya existe el usuario, repetí con su clave vigente.
2. Configurá un servicio independiente en Render conectado a la rama qa, con node src/staging-server.js como comando de arranque. Cargá RIEGAR_RUNTIME=qa, DB_NAME=riegar_qa, DB_USER=riegar_qa_runtime y DB_PASSWORD. Configurá DB_HOST, DB_PORT=3306, RIEGAR_EXPECTED_DB_HOST y RIEGAR_EXPECTED_DB_UUID_SHA256 con la identidad verificada del RDS. Para TLS usá DB_SSL=true, DB_SSL_VERIFY_IDENTITY=true y el paquete de CA de AWS mediante DB_SSL_CA_PEM o DB_SSL_CA_PATH.
3. Usá un JWT_SECRET exclusivo de QA, de al menos 32 bytes, y CORS_ORIGIN=http://localhost:5173. Para un sitio QA en Netlify agregá su origen HTTPS exacto en RIEGAR_QA_WEB_ORIGIN. Habilitá RIEGAR_DEMO_ENABLE_V2=true, RIEGAR_DEMO_V2_SCOPE=owners, RIEGAR_FARM_MANAGEMENT_ENABLED=true y RIEGAR_FIELD_SYNC_ENABLED=true para verificar las operaciones.
4. Comprobá /api/ready. En el frontend apuntá VITE_API_URL a la API de QA y ejecutá npm run dev. Con cuentas ficticias probá login, guardado, historial y aislamiento por propietario.

La API devuelve /api/health cuando Express responde y /api/ready cuando verifica la base. Configurá el correo de QA con credenciales y destinos de prueba únicamente si vas a verificar registro por correo o recuperación.

## Cambio de esquema en producción

Una vez aprobado QA, prepará riegar_prod en RDS con usuario propio. Hacé un respaldo y una restauración de prueba. Verificá migraciones, permisos, conteos y registros conocidos. En la ventana de cambio pausá las escrituras para la copia definitiva y apunta el servicio público al perfil production y al usuario riegar_prod_runtime. Conservá la base anterior para comprobar la transición. Validá el sitio y la persistencia antes de reabrir las escrituras.

## Desarrollo local

Usá npm test para la suite del backend. El lanzador npm run dev:local del frontend administra el backend y MySQL local. Para administrar migraciones directamente, verificá las variables DB_* antes de ejecutar npx knex migrate:status o npx knex migrate:latest. La cuenta del servicio web usa permisos de aplicación y las migraciones se ejecutan con una cuenta administrativa.
