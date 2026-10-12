# Checklist: Dinahosting

[Índice](README.md) · [Contrato del hosting](../dinahosting.md)

Flujo habitual: **compilar en local → comparar y subir `release/node/` por SFTP desde el asistente → reiniciar desde el panel → comprobar**. El servidor solo necesita Node/Passenger compatible; el bundle incorpora las dependencias JavaScript y no requiere instalar ni compilar en el hosting.

Perfil predeterminado: Passenger, **MySQL/MariaDB** (`mysql`), disco privado, sobre cifrado y Google directo, sin cuenta AWS. El entorno se infiere de la rama Git al compilar: `main` para producción y cualquier otra rama para desarrollo. El servidor lo lee del paquete copiado. La URL de ejemplo necesita sustituirse por tu dominio.

## Preparación del hosting — una vez por entorno

- [ ] Confirmar Node **>= 22.16**, Passenger, HTTPS, acceso SFTP y una base MySQL/MariaDB propia con InnoDB. Confirmar versión y conectividad en tu cuenta; las pruebas locales no acreditan el hosting.
- [ ] Elegir `<RUTA_APP>` para el paquete y `<RUTA_PRIVADA>` fuera de la carpeta pública. Usar otra base, URL y raíz privada para main.
- [ ] Crear el YAML privado siguiendo [configuración](../configuracion.md) y [Dinahosting](../dinahosting.md). Para el montaje por defecto en raíz:

  ```yaml
  app:
    publicUrl: https://TU_DOMINIO
    basePath: /
  services:
    database:
      provider: mysql
      connectionSecret: mysql.connection
      database: BASE_ASIGNADA_POR_EL_HOSTING
      connectionLimit: 5
    auth:
      provider: google
      clientId: CLIENTE_GOOGLE_PUBLICO
      clientSecret: google.clientSecret
  ```

  Para `/demo`, usar `publicUrl: https://TU_DOMINIO/demo` y `basePath: /demo`. El frontend con base relativa admite ambos montajes; la URL y el prefijo del proxy deben coincidir.

- [ ] Registrar el retorno exacto `https://TU_DOMINIO/api/auth/callback` en Google (añadir `/demo` para subcarpeta).
- [ ] Crear/provisionar el sobre cifrado mediante **Secretos** del asistente (descarga/subida por SFTP con huella verificada y ruta privada de la instalación), o por canal privado con `mysql.connection`, `google.clientSecret` y `demo.signingKey`, siguiendo la [CLI de secretos](../desarrollo-local.md#gestionar-el-sobre-cifrado). La URI SQL debe corresponder a la base configurada. Proteger el directorio/sobre y dar al usuario Node lectura, y escritura en `files/`.
- [ ] Configurar las variables persistentes del proceso Passenger mediante el mecanismo que ofrezca tu hosting. Si el panel no permite introducirlas, acordar con soporte la configuración de Passenger antes de arrancar. La aplicación no carga `.env`.

  ```text
  WEB_TEMPLATE_DESTINATION=dinahosting
  WEB_TEMPLATE_PRIVATE_DIR=<RUTA_PRIVADA>
  WEB_TEMPLATE_PRIVATE_CONFIG=<RUTA_PRIVADA>/private.yaml
  WEB_TEMPLATE_SECRETS_KEY=<introducida por un canal privado>
  ```

  Dejar `WEB_TEMPLATE_ENVIRONMENT` y `APP_REVISION` sin definir: se leen de `ENVIRONMENT` y `REVISION` del paquete. Quitar valores heredados; una variable diferente impide el arranque. No hace falta exponer un puerto 3000.

## Construir en local

- [ ] Instalar dependencias con `npm.cmd ci` y seleccionar la identidad del paquete. No seleccionar el YAML privado del servidor durante el build local:

  ```powershell
  Remove-Item Env:WEB_TEMPLATE_ENVIRONMENT -ErrorAction SilentlyContinue
  $env:WEB_TEMPLATE_DESTINATION = 'dinahosting'
  Remove-Item Env:WEB_TEMPLATE_PRIVATE_CONFIG -ErrorAction SilentlyContinue
  Remove-Item Env:APP_REVISION -ErrorAction SilentlyContinue
  npm.cmd run test:release
  $revision = (Get-Content release/node/REVISION -Raw).Trim()
  $entorno = (Get-Content release/node/ENVIRONMENT -Raw).Trim()
  $revision
  ```

  Comprobar `git branch --show-current` antes de construir. `test:release` construye y verifica el paquete. Para una actualización ya validada, `npm.cmd run release` genera los mismos artefactos sin ejecutar esas pruebas. Ambos capturan rama, SHA y `-dirty` automáticamente. Preferir un commit limpio para producción. El build público usa el YAML versionado y no necesita secretos reales.

- [ ] Conservar una copia completa del paquete anterior fuera de `release/`, que se reconstruye en cada ejecución. Copiar desde Windows es válido para este bundle JavaScript; confirmar siempre el runtime Linux con smoke.
- [ ] Comprobar la estructura local que se enviará:

  ```text
  release/node/
    start.cjs
    package.json
    REVISION
    ENVIRONMENT
    config/
    swagger-ui/
    apps/backend/dist/server.js
    apps/frontend/dist/index.html
    apps/frontend/dist/assets/
  ```

  Se envía el contenido completo, sin añadir un nivel `node/` o `release/` en `<RUTA_APP>`. Usar el `package.json` generado. No subir el monorepo, `.git`, `node_modules`, `release/aws/`, datos ni secretos.

## Asistente SFTP — configurar la instalación

- [ ] Instalar y arrancar la herramienta desde la raíz del repositorio:

  ```powershell
  npm.cmd ci --prefix utils/deploy-assistant
  node utils/deploy-assistant/server.mjs --public-only
  ```

  Abrir <http://127.0.0.1:4317>, desbloquear o crear el fichero de despliegue y elegir **Dinahosting → Configuración**. Omitir la contraseña utiliza configuración temporal; `--public-only` también desactiva el editor local del runtime.

- [ ] Revisar la rama Git y el entorno inferido (`main` → main; otras → dev). Para cambiar de entorno, cambiar la rama desde su botón y confirmar el aviso de cambios locales. Introducir la URI `sftp://usuario:contraseña@host[:puerto]/RUTA_APP` en **Acceso y despliegue** (codificar los caracteres especiales de las credenciales con `%`). URL/montaje se definen en `config/deployments/<entorno>/dinahosting.yaml`; base SQL, cliente OAuth y rutas particulares se concretan en el YAML privado seleccionado. La carpeta recibe el contenido del bundle sin otro nivel `release/node`. Las ramas auxiliares comparten el destino dev.
- [ ] Aplicar la configuración. **Consultar huella SSH** obtiene la huella sin autenticar; contrastarla por un canal de confianza y guardarla en Configuración. La conexión exige SHA-256 y rechaza cambios de clave.
- [ ] Usar **Guardar y aplicar** con el fichero de despliegue desbloqueado. Los campos se guardan cifrados bajo `deployment.dinahosting.<entorno>.*`; no se incluyen en el sobre publicado de la aplicación. Sin desbloquear, se aplican solo para la sesión. Las credenciales SFTP del servidor caducan a los 30 minutos y pueden olvidarse: reaplicar la configuración desbloqueada para recuperarlas.

  Secretos descarga y guarda solo el sobre cifrado por SFTP. Su contraseña validada se guarda cifrada en la configuración de despliegue y permanece en el navegador para la edición; Passenger necesita esa clave en su propio panel. El YAML privado y catálogo se editan por SFTP desde Configuración; selecciona sus rutas en Passenger y reinicia. URL y rutas de runtime se definen en YAML, sin duplicarlas en el fichero de despliegue.

- [ ] Elegir **Primera instalación**, **Actualización** o **Test** y ejecutar los pasos en orden. El asistente utiliza el checkout actual, fija entorno/revisión, construye con `npm run test:release` y valida el perfil público Passenger. Test construye, valida, conecta, compara y comprueba la publicación existente; no sube ni reinicia. No incluye toda la suite `npm run check`.
- [ ] Revisar **Plan de subida**. Se compara el contenido por SHA-256, incluso si tamaño/fechas coinciden:

  | Archivo del paquete | Acción                    |
  | ------------------- | ------------------------- |
  | Ausente en servidor | Crear                     |
  | Contenido distinto  | Reemplazar                |
  | Contenido igual     | Conservar                 |
  | Solo en servidor    | Conservar; fuera del plan |

  Se admiten únicamente las rutas públicas del bundle indicadas arriba; se rechazan enlaces, archivos privados, más de 10 000 archivos o archivos mayores de 64 MiB. No se envían `.htaccess`, `tmp/`, datos, sobres ni configuración privada. Los archivos adicionales del servidor no se leen ni se borran. Un cambio del paquete o de los archivos remotos comparados invalida el plan.

- [ ] Confirmar preparación del hosting/copias y mantenimiento antes de **Subir el paquete por SFTP**. Revisar instalación, rama y revisión en el diálogo. La herramienta usa [ssh2-sftp-client](https://github.com/theophilusx/ssh2-sftp-client), copia con `put` y comprueba cada archivo leyendo su hash remoto; `REVISION` se escribe al final. Una copia parcial falla y no habilita el reinicio. Mantener el sitio detenido, corregir y repetir la comparación o recuperar el paquete anterior.

## Primera publicación y cada actualización

- [ ] En la primera publicación, sincronizar el paquete y configurar **Hosting → Servidor → Otras aplicaciones / Ruby & Node**: tipo Node.js, raíz `<RUTA_APP>` y ejecutable de arranque `start.cjs` (ruta completa si la solicita). Confirmar que Passenger utiliza Node compatible. [Guía oficial del panel](https://dinahosting.com/ayuda/como-creo-una-aplicacion-con-node-js/).
- [ ] Antes de actualizar, parar la aplicación desde el panel si la cuenta ofrece esa acción, o activar mantenimiento del sitio. La copia SFTP del paquete no es atómica y puede mezclar archivos mientras se sirve tráfico.
- [ ] Comparar, revisar y confirmar **Subir el paquete por SFTP**. Esperar a que termine y verifique todos los archivos. Conservar variables, `.htaccess`, `tmp/` de Passenger y todos los datos privados/base.
- [ ] Arrancar/reiniciar desde el panel después de completar la copia. Si solo dispone de parar/arrancar, usar esa secuencia. Si no ofrece reinicio, utilizar su gestor de archivos para actualizar `<RUTA_APP>/tmp/restart.txt`; confirmar el mecanismo con soporte. [Reinicio Passenger](https://www.phusionpassenger.com/docs/advanced_guides/troubleshooting/apache/restart_app.html).
- [ ] Conservar las directivas Passenger del hosting, desactivar listados e impedir que Apache sirva fuentes/configuración directamente. Los accesos públicos a `/config/base.yaml`, `/apps/backend/dist/server.js`, `/start.cjs` y a cualquier ruta privada deben responder 403/404. Mantener `/api/docs` y sus assets accesibles a través de la aplicación.

## Aceptación y recuperación

- [ ] Abrir `https://TU_DOMINIO/`, `/api/health`, `/api/docs` y `/api/openapi.json`; añadir el prefijo si usas subcarpeta. Confirmar HTTPS y que no se cachea la API.
- [ ] Desde local, exigir la revisión del paquete enviado (mismo proyecto/entorno):

  ```powershell
  $revision = (Get-Content release/node/REVISION -Raw).Trim()
  $entorno = (Get-Content release/node/ENVIRONMENT -Raw).Trim()
  npm.cmd run smoke -- https://TU_DOMINIO web-template-project $entorno $revision
  ```

- [ ] Probar Google, nota, fichero y HMAC. Reiniciar desde el panel y comprobar sesión/datos/fichero, logout/nuevo login y aislamiento dev/main. Health/smoke no comprueban SQL, Google ni los secretos.
- [ ] Confirmar TLS/conectividad SQL, programar limpieza de caducados y copias/restauración siguiendo [operación SQL](../desarrollo-local.md#mysql-y-mariadb-desde-local). Registrar solo evidencia real en [estado](../estado.md).
- [ ] Si falla la actualización, parar/mantener el sitio, restaurar por SFTP la copia completa del paquete anterior, reiniciar y ejecutar smoke con su `REVISION`. Recuperar juntos backend/frontend/configuración del paquete; los datos permanecen fuera de él. Si cambió configuración privada, recuperar su versión compatible por canal privado.

La subida conserva assets antiguos; su limpieza es una operación separada tras confirmar que ya no se usan. La restauración desde una copia anterior requiere un cliente SFTP externo: el asistente solo publica el paquete construido desde el checkout actual. Este procedimiento permite evitar compilaciones y `npm install` en el servidor; las capacidades concretas del panel y los permisos de Apache deben comprobarse en la cuenta real.

Si una actualización elimina un YAML de montaje versionado, revisar y retirar ese archivo concreto en el servidor durante mantenimiento: conservarlo podría mantener una capa de configuración antigua. Las reglas de copia no eliminan archivos ausentes automáticamente.

## Dos instalaciones en el mismo hosting

- [ ] Crear dos aplicaciones Passenger y las configuraciones dev y main del asistente con rutas destino distintas. Compilar la rama dev y copiar su paquete a la primera; compilar main y copiar su paquete a la segunda. Conservar cada paquete fuera de `release/` antes de reconstruir el siguiente.
- [ ] Asignar URL/retorno Google, YAML privado, directorio privado y base SQL propios a cada aplicación. Copiar el mismo paquete a otra ruta conserva su entorno; la ruta no renombra dev como main.
- [ ] Configurar los ficheros fuera de la raíz pública y comprobar que las rutas absolutas sean distintas. Estas dos formas son válidas, en el YAML privado:

  ```yaml
  services:
    files:
      provider: local
      directory: '../private/${environment}/files'
  ```

  La ruta relativa parte de la raíz de **cada aplicación**, no del cwd de Passenger. Como alternativa absoluta en Linux:

  ```yaml
  services:
    files:
      provider: local
      directory: '/home/USUARIO/private/proyecto/dev/files'
  ```

  Para main, utilizar su directorio propio. También puedes usar `'${paths.privateDir}/files'`, el valor predeterminado, con una raíz privada distinta por aplicación. Ver [rutas configurables](../configuracion.md#variables-de-proceso).
