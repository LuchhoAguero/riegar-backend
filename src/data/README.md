# Catálogo argentino de localidades

`argentina-localities.json` es una adaptación del [CSV de localidades del catálogo histórico de GeoRef](https://infra.datos.gob.ar/georef/localidades.csv), descargado el 9 de diciembre de 2026. El [conjunto de datos de la Dirección Nacional de Datos e Información Pública](https://datos.gob.ar/dataset/jgm-servicio-normalizacion-datos-geograficos) se publica bajo [Creative Commons Atribución 4.0](https://creativecommons.org/licenses/by/4.0/).

La adaptación conserva los 4.028 registros y seis campos de cada fila. Usa `id`, `nombre`, `provincia_nombre`, `departamento_nombre`, `centroide_lat` y `centroide_lon`. Los centroides se redondean a seis decimales para usar la misma precisión que la ubicación guardada de una finca. El archivo fuente tiene SHA-256 `7743fd6a6af96fce138696680afe297e71fc41f37f8d1986b3763913d0c86197`.
