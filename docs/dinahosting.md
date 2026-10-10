# Dinahosting

El destino utiliza **MongoDB de Dinahosting**, con una base propia por proyecto/entorno. El perfil conserva disco privado, secretos cifrados y Google directo, sin cuenta AWS. Cognito y proveedores AWS pueden seleccionarse cuando se quiera usar esos servicios. El contrato está en [configuración](configuracion.md) y los pendientes reales en [estado](estado.md).

## Requisito de versión pendiente de verificar

El artefacto actual requiere Node **22.16 o superior**; desarrollo y simulación se han probado en 24.19.0. Debe comprobarse qué versión ofrece la cuenta concreta de Dinahosting antes de considerar este destino validado. No se presupone que la versión anunciada para un plan coincida con la disponible en esa cuenta. Si no ofrece una versión compatible, habrá que ajustar dependencias/runtime o solicitar una versión compatible antes del despliegue.

## Crear y publicar el paquete

```sh
npm ci
npm run release
```

Antes de `release`, selecciona `WEB_TEMPLATE_ENVIRONMENT=dev|main` y `APP_REVISION` con la revisión que publicarás. El HTML incorpora proyecto/entorno/revisión durante el build; Passenger debe recibir el mismo entorno y revisión para que el smoke confirme su correspondencia.

Copia el **contenido de `release/node/`** al directorio de aplicación Node seleccionado en el panel. Usa `start.cjs` como archivo de arranque. El paquete incluye backend y dependencias JavaScript empaquetadas, frontend compilado, Swagger y YAML versionado. No requiere ejecutar `npm install` en el hosting. La verificación de artefacto arranca ese bundle con Passenger simulado desde otro directorio de trabajo y prueba raíz/subcarpeta.

Configura en el proceso de Passenger:

```text
WEB_TEMPLATE_ENVIRONMENT=dev                   # main para producción
WEB_TEMPLATE_DESTINATION=dinahosting
WEB_TEMPLATE_PRIVATE_DIR=/ruta/privada/web-template-project/dev/dinahosting
WEB_TEMPLATE_PRIVATE_CONFIG=/ruta/privada/web-template-project/dev/dinahosting/private.yaml
WEB_TEMPLATE_SECRETS_KEY=<entregada de forma privada>
APP_REVISION=<revisión Git publicada>
```

No hay puerto público de aplicación fijo para Passenger: el servidor escucha en el socket especial `passenger`. Sin Passenger, usa `runtime.host`/`runtime.port` para poder verificar el mismo paquete mediante Node.

Ubica el directorio privado fuera de la carpeta pública y del paquete que reemplazarás. Su YAML selecciona URL pública, MongoDB asignado por el hosting, cliente OAuth y cualquier ruta particular. Guarda URI MongoDB, secreto Google y secreto de demostración en el sobre cifrado. Ver [configuración local](desarrollo-local.md) para crearlo y renovarlo.

Ejemplo de montaje:

```yaml
app:
  publicUrl: https://web-template-project.example.com/demo
  basePath: /demo
services:
  database:
    provider: mongodb
    connectionSecret: mongodb.connection
    database: BASE_DEV_ASIGNADA_POR_DINAHOSTING
  auth:
    provider: google
    clientId: CLIENTE_GOOGLE_PUBLICO
    clientSecret: google.clientSecret
```

Registra `https://web-template-project.example.com/demo/api/auth/callback` en Google. URL y `basePath` deben coincidir. La API será `/demo/api`, Swagger `/demo/api/docs`. El frontend compilado con base relativa sirve en raíz o subcarpeta; si construyes con un `basePath` explícito en Vite, conserva ese montaje al publicar.

El servidor adapta la etiqueta base del HTML al montaje, incluyendo rutas anidadas como `/demo/ruta/subruta`. No copies un index.html antiguo sin sus assets ni mezcles revisiones.

Para main utiliza otra base, raíz privada y URL/retorno. El hosting asigna los nombres reales de MongoDB; no basta con cambiar el entorno si ambos perfiles privados siguen apuntando a la misma base. La integración optativa está en [desarrollo local](desarrollo-local.md).

## Actualización y comprobación real

Actualiza el contenido de la aplicación y reinicia desde el panel de Dinahosting. Conserva el directorio privado, archivos, base MongoDB y variables. Publica el bundle y su frontend juntos para conservar las referencias a assets.

Ejecuta `npm run smoke -- https://dominio[/subcarpeta]` desde tu equipo. Después comprueba en navegador login, dato, fichero y secreto; reinicia la aplicación y verifica que el dato/fichero siguen presentes, que el logout invalida la sesión y que dev/main mantienen sus usuarios/datos separados.

El smoke compara la identidad/revisión del HTML y backend, y descarga los scripts/hojas de estilo. Para exigir una publicación concreta, añade `proyecto entorno revisión` al comando.

Pendiente: versión Node de la cuenta, copia real, reinicio Passenger, permisos de disco, índice TTL MongoDB y retorno OAuth. El test de Passenger es una simulación, no una prueba del hosting real.
