# Dinahosting

Destino Node/Passenger con Google directo, MySQL/MariaDB, disco y secretos cifrados; no necesita cuenta AWS. Para ejecutarlo, sigue el [checklist](deployment/dinahosting.md). El contrato común está en [configuración](configuracion.md) y la evidencia/pendientes en [estado](estado.md).

El [CLI de Deploy Assistant](../utils/deploy-assistant/CLI.md) permite operar desde agentes sin navegador: configuración, acceso SFTP, runtime, publicación y seguimiento. Conserva las confirmaciones por revisión/comparación y las intervenciones del panel descritas en el checklist.

## Requisitos

MySQL/MariaDB y ficheros son opcionales con `provider: none`. Sin base de datos desactiva también auth; el launcher no necesitará la conexión SQL ni el secreto Google. La protección del runtime y de sus secretos sigue siendo necesaria. Consulta [recursos opcionales](configuracion.md#recursos-opcionales) y acepta solo los recursos habilitados en el checklist.

Node **>= 22.16**, HTTPS y SFTP con huella SSH verificada. Si seleccionas MySQL/MariaDB, necesitas una base InnoDB propia por entorno. Confirma permisos SQL y conectividad/TLS siguiendo [operación MySQL/MariaDB](desarrollo-local.md#mysql-y-mariadb-desde-local).

Dev/main necesitan aplicaciones Passenger distintas, y bases/directorios de datos distintos cuando estén habilitados. El entorno se guarda al compilar: rama `main` → main; cualquier otra rama con nombre → dev. Copiar el paquete a otra carpeta no cambia su entorno.

## Configuración de la instalación

En un fork, configura los servicios en `product/config/destinations/dinahosting.yaml`. URL, acceso SFTP y particularidades del servidor pertenecen a `product/config/deployments/<entorno>/dinahosting.yaml` o al YAML privado explícito. Las [capas de plantilla](../config/destinations/dinahosting.yaml) aportan los valores base; el build no lee montajes ni privados.

- `app.publicUrl`: URL canónica, incluida la subcarpeta. Google debe autorizar su retorno `<publicUrl>/api/auth/callback`.
- `app.homeDir`: directorio absoluto visto por Passenger, equivalente a la carpeta de `infrastructure.sftp.url` vista por SFTP. Pueden diferir por chroot. Solo se declara en Montaje/YAML privado.
- Las rutas relativas de disco, SQLite y secretos parten de `app.homeDir`; las capas YAML siguen partiendo del proyecto. Disco utiliza `.local/files` inicialmente.
- `app.basePath`, `app.origin`, `app.apiBase` y `services.secrets.file` son calculados y de solo lectura. Declararlos en una capa editable falla.
- Cada generación asigna `deployment.id` y calcula `services.secrets.file` como `.local/runtime/<ID>/secrets.enc.json`. No admite rutas absolutas ni salidas de `app.homeDir`.

Ejemplo de montaje:

```yaml
app:
  publicUrl: https://example.com/demo
  homeDir: /home/USUARIO/www/aplicacion
services:
  database:
    provider: mysql
    connectionSecret: ${secret.dinahosting.dev.mysql.connection}
    database: BASE_ASIGNADA_DEV
    connectionLimit: 5
  auth:
    provider: google
    clientId: CLIENTE_GOOGLE_PUBLICO
    clientSecret: ${secret.dinahosting.dev.google.clientSecret}
```

La API será `/demo/api`, Swagger `/demo/api/docs`. El servidor adapta la base de assets del frontend al montaje, incluidas rutas SPA anidadas.

### Montajes preparados

| Entorno | URL pública                             | Carpeta SFTP y homeDir previstos        |
| ------- | --------------------------------------- | --------------------------------------- |
| dev     | https://lavandadev.com/web-template-dev | `/home/lavandadev/www/web-template-dev` |
| main    | https://lavandadev.com/web-template     | `/home/lavandadev/www/web-template`     |

Confirma las rutas con las aplicaciones del panel y registra ambos retornos Google. Las referencias preparadas utilizan estos nombres, con `<entorno>` sustituido por dev/main:

| Nombre                                      | Contenido                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `dinahosting.<entorno>.google.clientSecret` | Secreto del cliente Google configurado.                                     |
| `dinahosting.<entorno>.mysql.connection`    | URI MySQL/MariaDB con credenciales codificadas como componentes URL.        |
| `dinahosting.<entorno>.mysql.database`      | Base asignada al entorno; debe coincidir con la URI si esta incluye base.   |
| `global.demo.signingKey`                    | Clave HMAC de la demo compartida por Local y ambos entornos de Dinahosting. |
| `dinahosting.<entorno>.sftp.user`           | Usuario SFTP, codificado como componente URL si es necesario.               |
| `dinahosting.<entorno>.sftp.password`       | Contraseña SFTP.                                                            |

Ambos montajes referencian además `dinahosting.sftp.fingerprint`, la huella SSH verificada de lavandadev.com con formato `SHA256:…`. Cada sobre del servidor incluye las cuatro entradas de Google, SQL y HMAC que referencia su montaje. Las entradas SFTP se usan al publicar. Si cambias un nombre, prepara la entrada en el almacén unificado, actualiza la referencia YAML y genera otro runtime.

## Crear y publicar el paquete

Dinahosting no utiliza catálogo de recursos: configura MySQL, disco e identidad mediante YAML y referencias a secretos. Para arranques manuales, retira `WEB_TEMPLATE_RESOURCES` y `WEB_TEMPLATE_RESOURCES_FILE`; el cargador los rechaza en este destino.

El launcher construye y prueba `release/node/`, compara hashes, publica su contenido y la generación preparada, y configura Passenger. El bundle incluye dependencias JavaScript, frontend, Swagger y capas públicas; no requiere `npm install` en el hosting. Usa `start.cjs` como entrada. `ENVIRONMENT` y `REVISION` conservan la identidad compilada; no fijes variables que la contradigan.

`runtime.yaml` contiene el resultado efectivo con referencias a secretos, sin infraestructura ni acceso de publicación. `secrets.enc.json` contiene únicamente sus dependencias cifradas. Cada generación tiene una contraseña independiente guardada cifrada en el almacén unificado. El [launcher](../utils/deploy-assistant/README.md#secretos-del-runtime) describe preparación e invalidación.

Después de **Subir el paquete por SFTP**, **Configurar Passenger automáticamente** verifica snapshot/sobre remotos y actualiza un bloque gestionado del `.htaccess` de la aplicación. Configura:

```text
WEB_TEMPLATE_DESTINATION=dinahosting
WEB_TEMPLATE_RUNTIME_CONFIG=/RUTA_APP/.local/runtime/ID/runtime.yaml
WEB_TEMPLATE_SECRETS_KEY_FILE=/RUTA_APP/.local/runtime/ID/passenger-key.json
```

Las rutas son las vistas por Passenger bajo `app.homeDir`. El cliente (navegador o CLI) entrega transitoriamente al launcher solo la contraseña de esa generación; la contraseña maestra permanece en la memoria del cliente. El launcher escribe `passenger-key.json` con `{keyEnv,password}` y permisos **0600**, sin descifrar el sobre ni conservar la clave en estado, logs o archivos locales. `start.cjs` la entrega en memoria al mismo proveedor file usado al arrancar y durante Google/SQL/HMAC; no la añade a `process.env`.

Los `.htaccess` tienen **0644** para que Apache los lea y no contienen contraseñas. `.local/.htaccess` utiliza `Require all denied`. Snapshot, sobre y clave conservan **0600**; Node debe poder leerlos. El paso preserva directivas existentes, rechaza enlaces/conflictos, reemplaza atómicamente y verifica contenido/permisos. Un fallo bloquea la activación de la aplicación. La cuenta debe admitir [SetEnv](https://httpd.apache.org/docs/2.4/mod/mod_env.html#setenv), mod_rewrite y la protección de `.local`; si los rechaza, consultar soporte. No se genera `PassengerFriendlyErrorPages` porque el hosting lo rechaza en `.htaccess`.

Al reinstalar, **Configurar Passenger automáticamente** retira del `.htaccess` raíz únicamente el bloque completo de denegación que generó la Desinstalación. Conserva las demás reglas del usuario y la protección de `.local`; añadir el bloque de runtime sin retirar aquel bloqueo dejaba toda la aplicación en 403.

Apache puede servir archivos físicos antes de que la petición llegue a Passenger. El bloque gestionado se coloca al principio del `.htaccess` raíz y utiliza [RewriteRule](https://httpd.apache.org/docs/2.4/rewrite/) para enviar la raíz y las rutas SPA de usuario (por ejemplo, `/usuario` o `/usuario/2026/04/10`) a `index.html`, que Passenger resuelve desde el frontend empaquetado. Conserva `/api/` y `/assets/` para que los atienda la aplicación. También bloquea con `F/END` `apps/`, `config/`, `product/`, `_product/`, `swagger-ui/`, rutas ocultas y los archivos raíz `start.cjs`, `package.json`, `package-lock.json`, `REVISION`, `ENVIRONMENT` y `APPLICATION`. No cambia sus permisos de lectura para Node. Swagger permanece bajo `/api/docs`.

En una instalación anterior, reinicia el launcher para cargar el código nuevo y vuelve a ejecutar **Configurar Passenger automáticamente** desde el plan de actualización; después repite **Comprobar la publicación**. El bloqueo de `.local` por sí solo no protege el código ni el YAML del paquete.

El usuario de Passenger puede diferir del usuario SFTP. Comprueba sus permisos efectivos: Node necesita leer el runtime y escribir datos/diagnósticos. Un directorio **0755** solo permite escribir a su propietario. Los diagnósticos creados por Node utilizan directorio 0700 y fichero 0600; otro usuario SFTP puede no poder leerlos. La identidad y el acceso compartido deben acordarse con el hosting; el launcher no los deduce del propietario SFTP ni amplía permisos automáticamente.

Si has abierto temporalmente `.local` con `chmod a+w` para diagnosticar, sustituye ese acceso por permisos del usuario/grupo o ACL acordados con el hosting; no mantengas escritura para todos.

La activación es manual desde **Servidor → Otras aplicaciones / Ruby & Node**, después de publicar el paquete y configurar Passenger. En **Primera instalación**, el paso **Dar de alta a la aplicación en Dinahosting** pide crear la aplicación, seleccionar Node compatible, raíz `app.homeDir` y entrada `start.cjs`, arrancarla y confirmar el alta. En **Actualización**, **Reiniciar Passenger** actúa sobre la aplicación existente. Después, comprobar que Apache transmite las variables y no expone archivos privados. Passenger utiliza su socket especial `passenger`; host/puerto solo se usan al ejecutar el bundle con Node ordinario. No hay carga automática de `.env`.

La conexión y comparación SFTP autentican, enumeran y consultan metadatos/hash sin escribir ni borrar en el servidor. En **Activar mantenimiento**, confirma también que hosting, rutas y variables están preparados y conserva copias recuperables del paquete anterior, la base de datos, ficheros de usuario y generaciones anteriores antes de detener Passenger o activar mantenimiento. Esa única confirmación autoriza tanto **Subir el paquete por SFTP** (que continúa automáticamente sin pedir una segunda confirmación) como la limpieza posterior de los extras enumerados. El paso **Subir el paquete por SFTP** copia y verifica primero todos los archivos del bundle; después vuelve a comprobar la lista original y borra solo los ficheros/enlaces extra confirmados. No sigue enlaces, no borra carpetas y no lee contenidos. Omite rutas privadas/ocultas, el directorio configurado para los ficheros del producto si está dentro de la carpeta de aplicación y directorios comunes de usuario (`uploads`, `photos`, `fotos`, `images`, `media`, `storage`). Si la lista cambió o algún elemento no pudo borrarse, la operación falla y el plan no avanza; mantén el sitio en mantenimiento y compara de nuevo. La copia del paquete no es atómica, pero la limpieza empieza solo después de verificar la subida. Mantén el sitio detenido o en mantenimiento durante la publicación. Las generaciones anteriores se conservan hasta la limpieza final de Actualización descrita abajo; los demás datos se conservan. **Test** verifica la publicación existente, sin generar runtime, subir, configurar ni reiniciar.

## Limpieza de runtimes tras actualizar

**Actualización** termina con **Eliminar runtimes obsoletos**, después de reiniciar, superar el smoke y confirmar la aceptación funcional. El paso exige esos resultados sin omisiones y una generación publicada y configurada. Comprueba en `.htaccess` que Passenger sigue seleccionándola y que existen sus tres archivos; conserva esa carpeta y elimina los demás directorios de `.local/runtime`, incluidos los UUID anteriores. Las nuevas generaciones usan ocho caracteres alfanuméricos aleatorios; no se renombran las existentes.

La limpieza remota consulta nombres y metadatos. Borra secuencialmente los directorios hijos de `.local/runtime` distintos de la generación vigente y conserva los archivos y enlaces situados directamente en esa ruta. Registra eliminaciones y carpetas pendientes. Un fallo de borrado permite continuar con otras generaciones. Si cambia la selección de Passenger, el paso se detiene. Corrige el acceso o los permisos y pulsa **Repetir paso** para limpiar los restos.

El navegador o CLI retira del almacén unificado las claves de las generaciones de ese entorno cuya eliminación confirma el inventario final. Si quedan carpetas pendientes, conserva sus claves. Si falta verificar el inventario completo, aplaza la retirada. La web puede retomarla con **Retirar claves obsoletas** en el resultado del paso. Para recuperar una versión anterior, conserva fuera de `.local/runtime` la copia completa, incluido su `passenger-key.json`. Primera instalación y Test quedan fuera de este paso.

## Diagnóstico

### Forbidden en todas las rutas

Si tanto la web como `/api/hello` devuelven un 403 HTML de Apache, la petición no ha llegado a Node. Comprueba el alta y arranque de la aplicación y las reglas del `.htaccess` raíz. Un resto de Desinstalación tiene exactamente estas cuatro líneas contiguas, fuera del bloque `web-template runtime`:

```apache
RewriteEngine On
RewriteRule ^ - [F,END]
Require all denied
ErrorDocument 403 default
```

Reinicia el launcher con la corrección y ejecuta el proceso de instalación/actualización desde el inicio hasta **Configurar Passenger automáticamente**. Como recuperación inmediata sin generar otro runtime, guarda una copia protegida del `.htaccess` raíz y retira solo ese bloque completo. Conserva el bloque de runtime, sus rutas protegidas y `.local/.htaccess`; no añadas un permiso global ni amplíes permisos de ficheros. Repite la comprobación pública y el smoke antes de aceptar la instalación. No compartas líneas `SetEnv` con valores privados.

Si falla el arranque, `start.cjs` informa una categoría fija de configuración, clave, secretos o escucha y termina con código 1 bajo Passenger. No imprime mensajes originales ni valores privados. El aviso `padLevels` no identifica por sí solo la causa.

### Recursos sin iniciar sesión

Abre `<publicUrl>/api/health`, sin iniciar sesión. En main: [comprobar recursos](https://lavandadev.com/web-template/api/health). **Comprobar la publicación**, `npm run smoke -- URL` y la página principal utilizan esta ruta; sustituye a `/api/health/database`.

Devuelve `ok`, `revision` y `resources` con `secrets`, `files`, `database` y `auth`: `OK` o `ERROR` para los habilitados, `DISABLED` para los desactivados. HTTP 200 indica que todos los habilitados están disponibles; HTTP 503 conserva el JSON completo para identificar los fallos. El [contrato de health](arquitectura.md#hello-world-y-contrato-http) especifica qué verifica cada recurso. No acredita escrituras SQL/S3 ni un login completo con Google.

Consultar los fallos por SFTP en `<app.homeDir>/.local/diagnostics/health.log`: última comprobación fallida, fecha UTC y una línea `[health/check] HEALTH_<RECURSO>_UNAVAILABLE` por recurso fallido con un código permitido. No guarda valores, rutas ni mensajes originales. `X-Health-Diagnostics` indica `file`, `write-failed`, `stderr` o `reporter-failed`, con el significado de la tabla de login siguiente. Un éxito no borra el último fallo: comprobar su fecha.

`ER_DBACCESS_DENIED_ERROR` indica acceso denegado a la **base seleccionada**. Revisar en el panel la base exacta y los privilegios del usuario SQL; la base de la URI, si existe, debe coincidir con `services.database.database`. El adaptador requiere CREATE, SELECT, INSERT, UPDATE y DELETE; no crea la base. Si cambias los secretos `dinahosting.<entorno>.mysql.connection` o `dinahosting.<entorno>.mysql.database`, genera y publica otro runtime y reinicia Passenger. No pegues las credenciales en registros ni conversaciones.

### Login antes de llegar a Google

`PROVIDER_UNAVAILABLE` puede ocurrir al preparar OIDC o al guardar el estado OAuth en SQL. La API mantiene ese error genérico; Passenger registra una línea privada `[auth/login]`:

Node también guarda el último fallo en `<app.homeDir>/.local/diagnostics/auth.log`, con fecha UTC, fase y código permitido. Cada fallo reemplaza el anterior; no registra mensajes originales, direcciones, consultas ni valores secretos. El fichero usa permisos 0600, reemplazo atómico y la protección HTTP de `.local`; el smoke del launcher comprueba que no sea accesible. No depende de que el hosting muestre stderr. Un fallo al escribirlo mantiene el 503 y emite solo `AUTH_DIAGNOSTIC_WRITE_FAILED` en stderr.

Los fallos de `GET <apiBase>/auth/login` que generan `PROVIDER_UNAVAILABLE` intentan registrarse, incluidos errores inesperados fuera de las fases OIDC/SQL. La cabecera `X-Auth-Diagnostics` informa solo del resultado de ese registro; no muestra la fase, rutas ni valores privados:

| Valor             | Significado                                                                 |
| ----------------- | --------------------------------------------------------------------------- |
| `file`            | El registro privado terminó de escribirse antes de responder.               |
| `write-failed`    | Falló la escritura. Revisar ruta, permisos y usuario efectivo de Passenger. |
| `stderr`          | El reporter solo escribe en stderr, sin confirmar un fichero privado.       |
| `reporter-failed` | El reporter falló de forma inesperada; se conserva el 503 genérico.         |

Si falta la carpeta tras reproducir el error, consulta esa cabecera en Red del navegador. Si falta también la cabecera en un 503, comprueba que Passenger cargó el paquete nuevo y que la respuesta procede de Node. La revisión `SHA-dirty` puede repetirse entre builds distintos del mismo checkout.

Después de publicar esta versión y reiniciar Passenger, reproduce el login y consulta ese fichero mediante SFTP/explorador. Comparte únicamente su línea de diagnóstico.

| Fase                             | Comprobación                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| `AUTH_CLIENT_NOT_CONFIGURED`     | Completar clientId público.                                                               |
| `AUTH_SECRET_UNAVAILABLE`        | Referencia Google, subconjunto cifrado, clave y permisos de la generación.                |
| `AUTH_DISCOVERY_UNAVAILABLE`     | HTTPS saliente a accounts.google.com; revisar DNS, conexión y certificado.                |
| `AUTH_AUTHORIZATION_UNAVAILABLE` | Construcción de la URL de autorización.                                                   |
| `AUTH_STATE_STORAGE_UNAVAILABLE` | Acceso SQL y permisos de creación/escritura de document_records_v2.                       |
| `AUTH_LOGIN_UNAVAILABLE`         | Fallo inesperado al preparar el login; revisar el código permitido y stderr de Passenger. |

Solo se añaden códigos de una lista cerrada, como `ENOTFOUND`, `ECONNREFUSED` o `ER_ACCESS_DENIED_ERROR`. Comparte únicamente esa línea, nunca el log completo ni secretos. Un secreto Google incorrecto suele fallar después del retorno; no explica por sí solo un fallo previo a la redirección. Tras cambiar configuración o secretos, generar y publicar otro runtime antes de reiniciar.

## Actualización y comprobación real

Seguir el [checklist de publicación](deployment/dinahosting.md#primera-publicación-y-cada-actualización). Smoke valida identidad/assets y estados de todos los recursos; el launcher comprueba que fuentes, diagnósticos, snapshot, sobre y clave responden 403/404 sin leer sus cuerpos. Esto no acredita login completo ni escrituras/operaciones privadas.

Si falla la protección, el error identifica la ruta y el estado HTTP recibido. Solo 403/404 acreditan el bloqueo; un 200 también podría ser un fallback SPA, y un 500 indica un fallo del hosting. No se leen los cuerpos para distinguirlos. Reaplicar las reglas de Passenger y repetir la comprobación; no dar el despliegue por aceptado mientras falle.

Completar login, nota, fichero y HMAC, reiniciar y comprobar persistencia, logout/nuevo login y aislamiento dev/main. Registrar evidencia en [estado](estado.md).

Para recuperar, mantener Passenger detenido y restaurar juntos paquete, snapshot, sobre cifrado y `passenger-key.json` de la misma generación, además de su selección en `.htaccess`; reiniciar y ejecutar smoke con la revisión restaurada. El launcher publica desde el checkout actual; restaurar una copia anterior requiere un cliente SFTP externo. Las generaciones anteriores solo permanecen en el servidor hasta la [limpieza final de Actualización](#limpieza-de-runtimes-tras-actualizar); la recuperación posterior necesita una copia externa. No hay migración de datos entre proveedores.

## WebSocket y SSE

La demo permite comprobar el eco en `<apiBase>/product/echo/ws` después de iniciar sesión. El navegador usa `wss:` bajo HTTPS y la cookie de la web; no necesita otro secreto. El paquete incluye el manejador Node de upgrade, pero la publicación real exige que el proxy del plan transmita WebSocket y mantenga conexiones abiertas. Para productos con SSE, comprueba también que los eventos llegan sin buffering.

La [guía de Passenger para Apache](https://www.phusionpassenger.com/library/config/apache/tuning_sse_and_websockets/) advierte de problemas con esta integración y recomienda Nginx o Standalone con proxy Apache. La [guía Node de Dinahosting](https://dinahosting.com/ayuda/como-creo-una-aplicacion-con-node-js/) describe Passenger; no acredita estas funciones para un plan concreto. Confirma su soporte con el hosting y ejecuta el eco en el dominio publicado. Las pruebas automatizadas de Passenger simulado no verifican ese proxy real.

## Desinstalación

El plan añade **Bloquear acceso HTTP** después de conectar y antes de enumerar. Sustituye por completo el `.htaccess` raíz por `Require all denied`, una regla `RewriteRule ^ - [F,END]` y `ErrorDocument 403 default`; no conserva las directivas anteriores. Verifica el reemplazo atómico, el contenido y los permisos 0644. El inventario posterior incluye el archivo nuevo. Antes de borrar se comprueba de nuevo que el bloqueo no haya cambiado; omitir el paso no acredita la protección. El efecto HTTP real depende de que Apache aplique `.htaccess`; mantener Passenger detenido y las copias fuera del destino.

En **Dinahosting → Proceso → Desinstalación**, el launcher vacía todo el contenido de la carpeta indicada en `infrastructure.sftp.url` para el entorno de la rama actual. Conserva la carpeta raíz. Incluye archivos adicionales al paquete, ocultos, `.htaccess`, datos, diagnósticos, snapshots, sobres y claves de todas las generaciones remotas dentro de ella. No necesita construir un paquete ni generar o validar el runtime: necesita el acceso SFTP aplicado en la sesión.

1. **Comprobar checkout y destino**: revisar host, entorno y carpeta; debe pertenecer solo a esta instalación.
2. **Detener Passenger y conservar las copias**: detener la aplicación desde el panel y guardar las copias necesarias fuera de la carpeta que se va a vaciar, incluida la base de datos. Confirmar esta tarea manual.
3. **Comprobar conexión SFTP**, **Bloquear acceso HTTP** y **Enumerar todo el contenido SFTP**: sustituir y verificar el `.htaccess` raíz y obtener después la lista completa con rutas relativas, tipo y tamaño, en orden de borrado. El inventario solo consulta nombres y metadatos; no descarga ni descifra archivos. Los enlaces se enumeran como enlaces, sin recorrer su destino.
4. **Borrar el contenido SFTP**: revisar de nuevo el inventario, host, entorno y carpeta del diálogo y pulsar **Confirmar y borrar todo el contenido SFTP**. El plan automático siempre pausa antes de esta confirmación. Se reenumera y contrasta el inventario antes del primer borrado; se usa `delete` para cada fichero/enlace y `rmdir` no recursivo para cada carpeta vacía, después de sus hijos. Cada eliminación se verifica y aparece en el progreso/consola. `.htaccess` se deja para el final de cada carpeta.
5. **Retirar los recursos del panel**: completar la retirada manual y confirmarla en el launcher.

El inventario se compara mediante rutas, tipos, tamaños, fecha de modificación, permisos y propietario; no mediante hashes de contenido. Mantener Passenger detenido y evitar cambios SFTP durante el proceso. Se rechazan raíces genéricas, enlaces en los ancestros, rutas inválidas, tipos especiales y carpetas solapadas con otra instalación conocida por la sesión. El inventario admite hasta 20000 entradas y 64 niveles.

Si falla el borrado de un fichero, enlace o carpeta, se registra su ruta y motivo y se continúa con las demás entradas confirmadas. Las carpetas que conservan hijos y los `.htaccess` que protegen contenido pendiente se mantienen y figuran en los restos. El progreso distingue entradas procesadas, eliminadas y no eliminadas. Al terminar se consulta de nuevo el contenido remoto y se muestra **Pendientes de borrar**, con rutas y motivos. Si falla esa consulta, la lista se marca como no verificada y puede haber otros archivos. Un cambio observado de ruta/metadatos o contenido nuevo en una carpeta detiene el borrado para revisar el consentimiento. Las eliminaciones realizadas no se deshacen y un resultado parcial no acredita una carpeta vacía.

El inventario conserva las entradas eliminadas y ofrece **Volver a enumerar para reintentar** en el detalle del borrado y junto a la lista. Este botón, igual que **Ejecutar plan** tras un borrado fallido, ejecuta solo el inventario de los restos; después hay que revisar y confirmar una lista nueva. Se puede volver al paso de inventario desde la lista de pasos. Si falta o cambió el bloqueo raíz, repetir **Bloquear acceso HTTP** antes de enumerar: el nuevo `.htaccess` forma parte del inventario confirmado. Una sesión SFTP todavía vigente se reutiliza aunque el borrado haya eliminado el YAML privado del runtime; si caducó, hay que desbloquear el almacén y renovar el acceso. Cambiar de plan/destino/rama o reiniciar el launcher invalida el inventario. Tras intentar borrar, hay que preparar una generación nueva para volver a publicar.

**Saltar paso** permite omitir cualquier etapa, incluido el borrado fallido, sin ejecutar SFTP. El historial registra la omisión y el siguiente paso permite continuar. Si se omite el borrado, la retirada manual avisa de que la carpeta puede conservar archivos; no se declara vacía ni se ejecuta una eliminación sin confirmar.

El último paso indica qué puede retirar el usuario: aplicación Node/Passenger y carpeta vacía; base de datos y usuario SQL exclusivos; subdominio/DNS/TLS y acceso SFTP exclusivos que ya no se usen; retorno OAuth de este entorno en Google; datos en rutas externas; y entradas locales del almacén que ya no necesite. Mantener los recursos compartidos con otras instalaciones y las copias que se quieran conservar. El launcher no borra automáticamente esos recursos externos ni el almacén unificado local. Repetir la retirada de forma independiente en dev/main cuando corresponda.

Si falla una entrada durante el borrado, el diagnóstico identifica su ruta relativa y un código SFTP permitido, sin publicar el mensaje original del servidor. `SFTP_PERMISSION_DENIED`, `EACCES` o `EPERM` requieren revisar con el hosting el propietario y los permisos de la carpeta padre para el usuario SFTP. Por ejemplo, `tmp/restart.txt` puede haber sido creado por Passenger con otra identidad. El launcher no amplía permisos automáticamente. Los cambios de interfaz se cargan al recargar la página y conservan el estado del servidor; los cambios del diagnóstico backend requieren reiniciar el launcher y preparar un inventario nuevo.
