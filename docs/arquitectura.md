# Objetivo y arquitectura

La plantilla debe permitir iniciar cualquier proyecto web mediante un fork y llegar a una demostración funcional en local, Dinahosting y AWS. Su alcance termina al demostrar comunicación frontend/backend, login, almacenamiento NoSQL, ficheros y acceso a secretos. A partir de ese punto cada fork añade su negocio.

La [guía de proyectos derivados](forks.md) define el flujo del fork: probar la demo generada en `product/` y reemplazarla por negocio, conservando la API pública de composición de la plantilla.

Argos es el único consumidor actual. Los contratos pueden cambiar junto con ese producto: se mantiene una sola implementación vigente, sin lectores, alias ni migradores para formatos retirados. La versión de API identifica el contrato exigido; no promete retrocompatibilidad. Los futuros productos usan los mismos puertos y declaran su negocio en `product/`.

El [contrato de aislamiento](#aislamiento-de-producto) define propiedad de archivos, registro de rutas, configuración y transporte del producto.

Consulta solo el contrato que vayas a cambiar: [entornos](#identidad-de-proyecto-y-entornos), [proveedores](#componentes-y-proveedores), [configuración/secretos](#configuración-y-secretos), [sesión/datos](#identidad-sesión-y-datos), [API/UI](#hello-world-y-contrato-http) o [empaquetado/despliegue](#empaquetado-y-despliegue). La evidencia y las prioridades están en [estado](estado.md).

## Identidad de proyecto y entornos

El nombre Unix del proyecto es el prefijo de recursos. `npm run fork:init -- mi-proyecto` crea la demo y la configuración propias bajo `product/`, mediante [el inicializador](../scripts/product.mjs). Los paquetes internos conservan su nombre; no hay renombrado global de imports o manifiestos.

Solo existen `dev` y `main`; producción se llama main. AWS publica desde sus ramas homónimas. Local/Dinahosting infieren main de la rama main y dev de cualquier otra rama con nombre; HEAD separado exige selección explícita para CI/pruebas. El build guarda el entorno en `ENVIRONMENT` y lo conserva sin Git en el servidor. Las ramas auxiliares comparten dev: no hay previews ni pipelines de PR. Cambiar de rama exige reconstruir; el [launcher](../utils/deploy-assistant/README.md#rama-y-entorno) gestiona el cambio y la invalidación del proceso.

Varios proyectos y ambos entornos conviven en la misma cuenta/región AWS. Cada pareja proyecto/entorno tiene recursos propios: base de datos, archivos y User Pool Cognito cuando están habilitados, además de secretos, ECR de herramientas/backend, imágenes y pipeline. La zona Route 53 existente y el toolkit CDK estándar se comparten. Las imágenes de diferentes proyectos pueden contener versiones distintas.

El esquema general acepta nombres de hasta 32 caracteres; AWS limita el prefijo `<proyecto>-<entorno>` a 32, por lo que un proyecto que utilice también `main` debe tener **hasta 27 caracteres**.

Local separa preparación y ejecución dentro del plan: Instalación, Actualización y Test preparan el runtime y esperan el arranque manual desde el switch de la cabecera, que controla un único proceso propio en loopback. El paso se completa al confirmar el proceso que está listo; el plan continúa con comprobación pública y aceptación funcional manual. Arrancar requiere una generación válida y el almacén desbloqueado, también al forzar el build disponible. El [flujo operativo](../utils/deploy-assistant/README.md#servidor-local) detalla reutilización e invalidación.

## Componentes y proveedores

Backend Node/TypeScript con Hono, Zod y OpenAPI. Frontend Lit/TypeScript con Vite; Node ejecuta sus herramientas de construcción y el navegador ejecuta la UI. Los esquemas de intercambio viven en [packages/contracts](../packages/contracts/src/index.ts).

La aplicación depende de tres puertos pequeños: repositorio de documentos, almacén de ficheros y almacén de secretos. [runtime.ts](../apps/backend/src/runtime.ts) construye sus adaptadores a partir del YAML. La identidad tiene un proveedor OIDC separado.

| Servicio   | Local por defecto | Dinahosting por defecto | AWS por defecto         | Opciones implementadas        |
| ---------- | ----------------- | ----------------------- | ----------------------- | ----------------------------- |
| Ejecución  | Node              | Node/Passenger          | Lambda Docker           | node, passenger, lambda       |
| Frontend   | Servido por Node  | Servido por Passenger   | S3 privado + CloudFront | Mismo frontend compilado      |
| Ficheros   | Disco privado     | Disco privado           | S3                      | none, local, s3               |
| Documentos | SQLite embebida   | MySQL/MariaDB           | DynamoDB                | none, sqlite, dynamodb, mysql |
| Secretos   | Fichero cifrado   | Fichero cifrado         | Secrets Manager         | file, aws-secrets-manager     |
| Login      | Google directo    | Google directo          | Cognito                 | none, google, cognito         |

La selección de los servicios es independiente del hosting, con los límites de persistencia de cada runtime. SQLite utiliza disco persistente y transacciones WAL; no se admite en Lambda. AWS exige almacenamiento remoto cuando se habilitan ficheros. No se migra automáticamente información entre proveedores.

Base de datos y ficheros admiten `provider: none` de forma independiente. No se crea adaptador persistente, recurso AWS ni permiso para el servicio desactivado. El login puede desactivarse con `auth.provider: none` y necesita base de datos cuando está habilitado, porque las sesiones y el estado OAuth siguen siendo persistentes y atómicos. Una web sin base de datos debe desactivar el login. Los valores iniciales mantienen la demo completa; los [ejemplos de recursos opcionales](configuracion.md#recursos-opcionales) detallan composición, capacidades y retención.

El perfil versionado Dinahosting selecciona `mysql`; configura el nombre real de la base en la capa privada. El adaptador conserva el contrato de documentos sobre una tabla InnoDB con claves binarias, valores JSON, revisión y caducidad. Usa SQL común a ambos motores con el conector MariaDB; implementa las operaciones del puerto, sin reproducir funcionalidades adicionales de DynamoDB. [Estado](estado.md) concentra la evidencia de integración y [la guía del destino](dinahosting.md) explica la publicación.

Local y Dinahosting pueden tener todas las funciones de la demo sin cuenta AWS usando Google directo. También pueden conectarse a Cognito: si se elige en local, utiliza el pool `dev` e indica explícitamente su issuer/clientId y retorno autorizado. Cognito sigue siendo un servicio AWS aunque la aplicación se ejecute fuera de AWS.

## Configuración y secretos

[Configuración](configuracion.md) define el contrato completo: YAML base → entorno → destino → montaje → archivo privado seleccionado explícitamente. El catálogo de recursos resuelve los IDs generados por AWS y comprueba a qué proyecto/entorno/destino pertenecen.

Las capas base versionadas declaran los [destinos habilitados](configuracion.md#destinos-habilitados) para dev y main. El cargador, el empaquetado y el asistente aplican esa selección antes de utilizar el perfil de destino. Los snapshots contienen la configuración del despliegue y el paquete transporta la política en sus capas base.

En local la raíz privada predeterminada es `.local/local/`: almacén unificado y ficheros compartidos entre ramas, con SQLite por proyecto/entorno. El sobre del servidor es selectivo y pertenece a una generación por entorno, separado del unificado; su ruta se calcula y no se puede declarar en las capas editables de Local. Las rutas de datos privadas explícitas prevalecen; Dinahosting define `app.homeDir` absoluto por instalación, solo en despliegue; el almacenamiento relativo parte de él, aunque su ruta difiera de SFTP. Sus datos y generaciones quedan bajo `.local/`. AWS conserva la raíz por entorno/destino.

El launcher utiliza `.local/local/secrets.enc.json` como fuente única de secretos locales para todos los destinos. El usuario nombra las entradas y las referencia con `${secret.nombre}`; el acceso SFTP pertenece a `infrastructure.sftp`, con `infrastructure.provider: sftp_copy`. El servidor local arranca con una generación derivada y exige desbloquear el almacén central, también al forzarlo. La capa de montaje solo participa en el despliegue; la compilación no la lee ni la incorpora al paquete.

Local/Dinahosting exportan la configuración con referencias y solo las entradas usadas por el runtime. Cada generación tiene una contraseña independiente guardada cifrada en el almacén central; no reemplaza generaciones anteriores. La clave maestra permanece en memoria del cliente: navegador o [CLI del asistente](../utils/deploy-assistant/CLI.md), que usa la misma API HTTP y no la envía al launcher. Rutas, activación, recuperación y sesiones de otros sobres se describen en [la guía del launcher](../utils/deploy-assistant/README.md#secretos-del-runtime).

La web puede delegar la apertura al CLI mediante un [token temporal](#tokens-temporales-del-launcher).

`${config.<ruta>}` referencia campos escalares del árbol compuesto, con detección de ciclos y la misma restricción de secretos públicos. El launcher asigna `${deployment.id}` al generar runtime; el snapshot conserva ese identificador como metadato separado del acceso de publicación. Local utiliza UUID y Dinahosting ocho caracteres alfanuméricos en las generaciones nuevas. El cargador no genera IDs al arrancar.

El editor valida con el cargador del servicio y muestra mezcla y orígenes. AWS usa recursos tentativos en el editor hasta disponer de un catálogo. El launcher obtiene el catálogo de Foundation y prepara las referencias versionadas en Secrets Manager. La fusión conserva el diccionario remoto y condiciona la promoción a la versión comparada. Publish verifica las entradas antes de publicar, y Lambda utiliza `AWSCURRENT` en ejecución.

El YAML versionado guarda selección y nombres lógicos, nunca valores secretos. El proveedor de fichero utiliza un sobre JSON versionado con AES-256-GCM y scrypt; su clave llega en memoria desde el fichero privado de arranque de Dinahosting, o mediante una variable de entorno en los demás arranques. El fichero de arranque no añade la clave a process.env. Secrets Manager contiene el mismo diccionario de claves lógicas. No se incorpora la clave de cifrado en una URI ni en el sobre.

### Tokens temporales del launcher

La operación se describe en la [guía del CLI](../utils/deploy-assistant/CLI.md#token-temporal-del-almacén).
El navegador solicita un par RSA temporal al launcher y cifra la contraseña del
almacén en el propio navegador. El CLI recupera la privada mediante el prefijo
público y descifra en memoria; el launcher no recibe el token completo ni la
contraseña. No hay emparejamiento previo ni cambio del formato del almacén.

El formato vigente es `da1.<publicKey>.<expiresAt>.<wrappedKey>.<nonce>.<ciphertext>`:

- `publicKey`: RSA de 3072 bits, SPKI en Base64url; identifica el registro temporal.
- `expiresAt`: UTC visible `YYYYMMDDTHHMMSSZ`.
- `wrappedKey`: clave AES aleatoria de 256 bits cifrada con RSA-OAEP/SHA-256.
- `nonce`: 12 bytes aleatorios; `ciphertext` incluye el tag de 128 bits de AES-GCM.
- La cabecera `da1.<publicKey>.<expiresAt>` se autentica como AAD. El contenido vincula la contraseña a la referencia y sal del almacén; cambiar fecha, clave o almacén invalida la apertura.

El launcher conserva solo la privada y metadatos en `.local/local/cli-tokens/`,
con directorio 0700/ficheros 0600 o ACL exclusiva del usuario en Windows. Admite
hasta ocho registros y siete días de vigencia, sin renovación automática. Un
guardado normal conserva la autorización; cambiar la contraseña o reiniciar el
launcher la invalida. La caducidad se valida antes de entregar la privada y no
depende de que haya terminado el borrado físico.

En Windows se reemplazan los permisos heredados por control completo exclusivo
del usuario. Si ya es propietario del directorio, no se reasigna la propiedad:
esa operación exigiría un permiso adicional innecesario y puede devolver acceso
denegado aunque el usuario pueda proteger los permisos del directorio.

La limpieza se ejecuta al vencer, revocar y cerrar; un arranque nuevo descarta
restos de instancias anteriores. Las escrituras parciales quedan inutilizables
y pendientes de limpieza. Si falla un borrado, se intenta el resto y se informa
con un error sin valores privados. El cierre invalida todos los registros y
cierra HTTP y los controladores aunque queden ficheros por eliminar; esos restos
no se adoptan en el siguiente arranque. Con el launcher detenido no hay tarea
de borrado en segundo plano.

Un fallo al inicializar el registro bloquea los tokens e identifica la fase
(directorio, permisos o limpieza), sin exponer rutas ni errores privados. La
siguiente petición vuelve a intentar la inicialización completa; solo puede
emitir o entregar claves cuando los permisos y la limpieza han terminado.

El token delega apertura completa del almacén. La API sigue confiando en el
usuario local del sistema, con Host/Origin/CSRF; el endpoint de tokens se excluye
de `api` y `routes` del CLI para evitar salidas accidentales. Copiar token y
privada permite descifrar fuera del launcher: la expiración no retira claves ya
recuperadas ni termina runtimes o sesiones SFTP existentes. Fuentes:
[cifrado](../utils/deploy-assistant/unlock-token.mjs),
[registro y limpieza](../utils/deploy-assistant/unlock-token-store.mjs) y
[regresiones](../tests/deploy-unlock-token.test.mjs).

## Identidad, sesión y datos

El login de personas (`services.auth`) puede convivir con `services.apiKeys`, desactivado por defecto. Las aplicaciones se identifican por `clientId`, con referencias privadas a secretos, permisos y caducidad opcional; no crean sesiones ni requieren base de datos. Cada ruta/transporte acepta claves expresamente. No se mezclan privilegios de sesión, API key y Bearer. El [contrato de autenticación](autenticacion.md) define validación, revalidación y rotación; el producto autoriza sus recursos.

Google directo y Cognito utilizan OIDC con código de autorización y PKCE. El backend genera y verifica state/nonce y valida firma, emisor, audiencia y caducidad. El estado de la transacción se almacena en el repositorio de documentos y se consume de forma atómica; no se puede reutilizar.

El backend actúa como BFF: el navegador conserva una cookie de sesión HttpOnly, SameSite=Lax, Secure bajo HTTPS y sin Domain. La sesión persistente se consulta en cada acceso, incluido su vencimiento. La duración predeterminada es ocho horas; no hay renovación automática con refresh tokens. Logout elimina la sesión de la aplicación, sin cerrar la sesión del proveedor.

Las escrituras autenticadas con sesión requieren Origin permitido y cabecera `X-CSRF-Token`. Los orígenes permitidos son `app.origin` y las entradas exactas de `app.additionalOrigins`; WebSocket utiliza la misma lista. No se deducen del Host ni de cabeceras de proxy. La identidad estable es `issuer + sub`, no el email. Cambiar de proveedor no fusiona usuarios ni migra sus datos.

Cuando la API devuelve 401, la UI limpia sesión, nota, fichero y prueba HMAC, y vuelve a ofrecer login. Las respuestas pendientes de la sesión anterior no restauran datos. Ante un conflicto de revisión de la nota, conserva el borrador, bloquea nuevos guardados y permite consultar la versión actual; el usuario elige cargarla o conservar su texto con la revisión actual antes de volver a guardar. Esa elección no escribe automáticamente.

El puerto de documentos de la API mayor 2 almacena JSON mediante claves compuestas `{partition, sort}`. Ofrece `get`, `put`, `consume`, `delete`, `query` y `transact`; SQLite, DynamoDB y MySQL/MariaDB implementan el mismo contrato. El SQL queda encapsulado en los proveedores.

- Las claves son cadenas ASCII imprimibles de 1 a 1024 bytes por componente; la partición física incluye el prefijo de proyecto/entorno y no admite el prefijo interno `!`. La ordenación es binaria y distingue mayúsculas y espacios.
- `query({partition,prefix?,after?,before?,order?,limit?,cursor?})` consulta una partición, con prefijo y límites exclusivos. Devuelve `{items,cursor?}`; cada elemento contiene `key,value,revision,expiresAt?`. El tamaño solicitado de página es de 1 a 1000; puede devolver menos elementos. Una página puede estar vacía y tener cursor: continúa hasta que falte. El cursor queda ligado a partición, filtros y dirección; la paginación no es una instantánea de varias páginas.
- `transact({requestId,operations})` acepta una lista declarativa de `put`, `delete` y `check`, con una condición `expectedRevision` obligatoria por clave. Todas las condiciones y escrituras se confirman juntas. No hay callbacks de usuario ni consultas arbitrarias dentro de la transacción. Una clave solo puede aparecer una vez.
- `expectedRevision:0` exige ausencia lógica, incluyendo registros caducados. Un registro vivo debe coincidir con su revisión. La escritura reemplaza el documento y devuelve la revisión siguiente; recrear un registro caducado comienza en 1. Sin condición explícita, `put` resuelve conflictos optimistas con un máximo de 32 intentos. Sin `expiresAt`, retira el TTL anterior.
- `expiresAt` expresa segundos Unix finitos representables como fecha. `0` está caducado. Lectura, consulta, condiciones y consumo aplican la caducidad lógica independientemente de la limpieza física.
- El contrato admite hasta 99 operaciones por transacción, documentos de 384 KiB incluyendo claves y JSON, y 3 MiB de operaciones serializadas. Reserva el elemento restante de DynamoDB para un recibo de idempotencia. No divide silenciosamente transacciones.
- `requestId` identifica el mismo contenido durante 24 horas. Repetirlo confirma la operación anterior; cambiar su contenido produce `DocumentRequestMismatchError`. Un conflicto produce `DocumentConflictError`. Tras perder la respuesta de commit se consulta el recibo; si no se puede confirmar el resultado, `DocumentCommitUnknownError` evita repetir a ciegas. Los identificadores deben ser únicos; la garantía no se extiende más allá de esa ventana. Los errores mantienen su identidad entre bundles. La API HTTP devuelve 409 para reutilización incompatible y 503 con `DOCUMENT_COMMIT_UNKNOWN` para un commit sin confirmar.

SQLite usa `BEGIN IMMEDIATE`, WAL y `synchronous=FULL`. MySQL/MariaDB bloquea las claves en orden con `SELECT ... FOR UPDATE` dentro de una transacción InnoDB con aislamiento `SERIALIZABLE` y confirma también el recibo. Solo reintenta bloqueos antes de commit y con rollback confirmado. DynamoDB usa lecturas fuertes de la tabla, `Query` por clave y `TransactWriteItems`; no depende de índices de consistencia eventual. Los recibos y documentos caducados pueden limpiarse físicamente sin cambiar estas garantías.

El esquema es `document_records_v2` en SQLite/MySQL y una tabla DynamoDB propia `<proyecto>-<entorno>-documents-v2` con `pk/sk`. Cambiar de esquema o proveedor no importa datos; su aceptación y una eventual importación pertenecen a la instalación.

## Hello world y contrato HTTP

`deployment.environment`, `deployment.destination` y `deployment.id` agrupan los metadatos automáticos del runtime. `app.basePath`, `app.origin` y `app.apiBase` se calculan desde `app.publicUrl` y `app.apiPath`; ninguno admite declaraciones en capas editables. El snapshot tiene exactamente `deployment` y `configuration` y excluye el acceso de publicación. UI y API comparten origen. El prefijo es `/api` en raíz y `<basePath>/api` en un montaje como `/demo`. Las rutas actuales están en [app.ts](../apps/backend/src/app.ts); los siguientes sufijos se añaden a ese prefijo.

| Método y ruta                           | Función                                                            | Acceso                                    |
| --------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------- |
| GET `/hello`                            | Saludo, proyecto, entorno, destino y revisión                      | Público                                   |
| GET `/health`                           | Estado individual de secretos, ficheros, base de datos e identidad | Público                                   |
| GET `/config`                           | Proyección pública de configuración                                | Público                                   |
| GET `/auth/session`                     | Estado de sesión; identidad/CSRF si existe                         | Público                                   |
| GET `/auth/login`, GET `/auth/callback` | Inicio y retorno OIDC                                              | Flujo de login                            |
| POST `/auth/logout`                     | Invalidación de sesión                                             | Sesión + Origin/CSRF                      |
| GET/PUT `/product/note`                 | Texto privado por usuario con revisión condicional                 | Sesión; escritura con Origin/CSRF         |
| GET/PUT/DELETE `/product/file`          | Fichero de texto privado por usuario                               | Sesión; escritura/borrado con Origin/CSRF |
| POST `/product/secret`                  | Prueba HMAC con `global.demo.signingKey`, sin devolver el secreto  | Sesión + Origin/CSRF                      |
| WS `/product/echo/ws`                   | Eco de texto de la demo                                            | Sesión + Origin; revalidación por mensaje |
| GET `/openapi.json`, GET `/docs`        | Contrato OpenAPI 3.1 y Swagger UI                                  | Público                                   |

Swagger describe hello, health, autenticación y demo; config sigue siendo una ruta auxiliar fuera del documento OpenAPI. Sus CSS/JS se sirven desde la aplicación y se incluyen en ambos paquetes. «Try it out» utiliza la cookie de la web y obtiene el CSRF actual antes de escribir; hay que iniciar sesión previamente.

Los errores API son JSON con código. Swagger y sus assets son rutas HTML/estáticas explícitas. La reescritura SPA pertenece solo al frontend. Una combinación de método y ruta API que carece de manejador devuelve `404 API_NOT_FOUND` antes de consultar credenciales.

JSON malformado devuelve 400 y un cuerpo demasiado grande devuelve 413. Hello, config, OpenAPI y Swagger no consultan la sesión ni sus proveedores aunque llegue una cookie; la sesión se carga en las rutas de autenticación que la necesitan y en la demo. Health consulta los recursos de forma independiente, sin sesión ni inicio de login.

La UI carga nota y fichero de forma independiente y conserva cada respuesta correcta aunque falle la otra. Cada recurso mantiene su edición, guardado y borrado bloqueados hasta completar una lectura válida, y ofrece reintentar si falla. Un fichero vacío recibido correctamente sí se puede editar; una lectura fallida no se interpreta como contenido vacío. Las respuestas pendientes no restauran datos privados después del logout.

El eco WebSocket añade un campo de escritura, Enviar/Enter, estado/reconexión y un cuadro de respuesta de solo lectura. Solo muestra mensajes recibidos del servidor; no persiste ni difunde mensajes. Se cierra al desmontar la vista o cerrar sesión y descarta eventos tardíos. El handshake no pertenece al documento OpenAPI HTTP; [transportes](forks.md#transportes-http-sse-y-websocket) define su contrato y seguridad.

El contrato de `GET <apiBase>/health` está en [health.ts](../apps/backend/src/health.ts) y el esquema compartido. Devuelve `DISABLED` sin consultar servicios desactivados, 200 si todos los recursos habilitados responden `OK`, o 503 con el mismo JSON si alguno devuelve `ERROR`:

```json
{
  "ok": false,
  "revision": "SHA",
  "resources": { "secrets": "OK", "files": "OK", "database": "ERROR", "auth": "OK" }
}
```

Cada recurso tiene un límite de espera de 12 segundos. Las peticiones concurrentes comparten trabajo y cada instancia reutiliza el último resultado durante un segundo. La respuesta HTTP conserva `Cache-Control: no-store`. Si vence el plazo de un recurso, su estado es `ERROR` y las siguientes rondas conservan ese estado hasta que termine la operación pendiente. Secretos abre el proveedor y valida los nombres necesarios. La derivación de la clave del sobre local es asíncrona. Disco comprueba acceso de lectura, escritura y travesía, S3 consulta [HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html) y documentos lee una clave interna, con inicialización de `document_records_v2` en InnoDB cuando corresponde. Identidad comprueba el cliente, el secreto y el discovery OIDC actual. No se escriben registros ni objetos de prueba ni se inicia OAuth. El JSON público incluye estados por recurso y la revisión. La página principal muestra los estados y permite reintentar. `/hello` comprueba el proceso y su identidad. El CRUD y el intercambio de códigos de Google se comprueban en la aceptación funcional.

## Empaquetado y despliegue

Dinahosting bloquea el acceso HTTP sustituyendo todo el `.htaccess` raíz antes de enumerar y borrar en Desinstalación. Actualización termina limpiando las carpetas obsoletas de `.local/runtime` después de reinicio, smoke y aceptación; conserva la generación seleccionada por Passenger. Los IDs de ese destino usan ocho caracteres alfanuméricos. [Alcance y recuperación](dinahosting.md#limpieza-de-runtimes-tras-actualizar).

**Saltar paso** registra la omisión. Las acciones posteriores conservan sus requisitos. En Local/Dinahosting, la comprobación inicial de Git se realiza también al saltarla y exige consentimiento si hay cambios. AWS valida Git y los recursos compartidos, revisa y despliega la plataforma tras confirmación, y sigue la ejecución del pipeline por SHA e ID. Los planes de Test y retirada tienen pasos pendientes. [Flujo del launcher](../utils/deploy-assistant/README.md#procesos-y-consola).

`npm run release` genera un bundle Node/Passenger autocontenido con backend, frontend, configuración y Swagger, y un bundle Lambda con API, configuración y Swagger. No llevan datos privados ni requieren instalar dependencias en Dinahosting. CodeBuild verifica el checkout y prueba el bundle Lambda antes de incorporarlo a la imagen. Los Dockerfiles fijan las bases de herramientas CodeBuild y Lambda por digest.

El HTML compilado incluye una base de assets y metadatos públicos de proyecto, entorno y revisión. Node adapta la base al montaje; CloudFront utiliza la base de raíz compilada. Así las rutas anidadas del fallback SPA resuelven los mismos assets que la página principal. El smoke comprueba esa identidad frente al backend y descarga los scripts y hojas de estilo enlazados.

El build captura SHA Git y sufijo `-dirty` si hay cambios no ignorados, salvo revisión explícita de CI/pruebas. Persiste en `.generated/REVISION` y en `REVISION` de los paquetes; hello/health devuelven esa revisión al arrancar, sin consultar Git en runtime. Una variable `APP_REVISION` incompatible se rechaza. El [contrato operativo](deployment/README.md#revisión-que-se-publica) precisa límites y comandos.

En Local/Dinahosting, instalación y actualización comienzan comprobando Git. Un checkout con cambios exige aceptar que la versión podría no ser trazable. El consentimiento se liga al estado revisado y cancelar detiene el avance. AWS comprueba también `origin` y que `HEAD` coincide con la rama remota del entorno. El consentimiento de cambios locales cubre la revisión de plataforma en el launcher. CodePipeline publica el commit remoto. [Contrato de revisión](deployment/README.md#revisión-que-se-publica).

El proveedor de ficheros `local` admite `services.files.directory` absoluto o relativo a la raíz de la aplicación (`rootDir` en Local, `app.homeDir` en Dinahosting), independientemente del cwd de Passenger. Las claves de objetos siguen rechazando traversal y enlaces. Dos instalaciones requieren directorios privados y bases propios: copiar un paquete a otra ruta no convierte dev en main ni separa rutas absolutas compartidas.

El plan **Desinstalación** de Dinahosting vacía únicamente la carpeta SFTP seleccionada, conservando su raíz. Primero exige detener Passenger y revisar copias, enumera todo el contenido por nombres/metadatos y solicita confirmar ese inventario. Borra entradas secuencialmente, sin seguir enlaces ni usar borrado recursivo del servidor. Si falla una entrada, registra el motivo y continúa con las demás; conserva `.htaccess` mientras proteja contenido pendiente. Al terminar consulta los restos y los muestra con sus motivos; si no puede verificarlos, lo indica explícitamente. Un cambio observado de ruta/metadatos detiene el borrado. Reintentar exige enumerar y confirmar de nuevo. Incluye archivos ocultos, datos y generaciones remotas. La aplicación del panel, SQL, OAuth y otros recursos o rutas externos se retiran manualmente según [la guía de retirada](dinahosting.md#desinstalación).

En AWS CloudFront sirve el frontend S3 privado y enruta `/api` y `/api/*` a HTTP API → Lambda Docker. Esos comportamientos API no tienen caché y conservan cookies, consultas y cabeceras necesarias para la sesión. El backend Lambda no sirve el frontend.

CDK tiene cuatro stacks por entorno: plataforma, recursos persistentes, certificado en us-east-1 y aplicación. La plataforma inicia CodeBuild administrado para construir las herramientas en ECR; los builds posteriores usan esa imagen para crear recursos, construir y publicar la aplicación. Las imágenes de backend se etiquetan con el SHA completo del commit.

Main publica `<proyecto>.lavandadev.net` y dev `<proyecto>-dev.lavandadev.net`; el dominio se ajusta en la configuración si cambia la zona. No hay subdominio separado de API. Los detalles de preparación, IAM, actualización y recuperación están en [AWS](aws.md).

## Aislamiento de producto

El núcleo (`apps/`, `packages/`, `modules/`, `config/`, `infra/`, `scripts/`, `docker/`, `utils/` y sus pruebas) pertenece a web-template. Upstream no mantiene archivos dentro de `product/`: `fork:init` copia allí el esqueleto y la demo de `modules/demo/`. El fork los prueba y sustituye siguiendo el [mapa de personalización](forks.md#reemplazar-la-demo). Los paquetes internos conservan `@web-template-project/*`; el producto usa `@project/*` y declara su identidad en `project.name`.

La API pública de [extension-api](../packages/extension-api/package.json) tiene versión mayor **2**:

| Entrada         | Contrato                                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend         | `createProductBackend` recibe rutas, documentos/ficheros con prefijo de proyecto/entorno, secretos por alias, configuración y `onDispose`. Admite inicialización asíncrona y `dispose`.              |
| Frontend        | `mountProduct` recibe `PlatformClient`, configuración pública, proyecto y montaje; devuelve un `HTMLElement`.                                                                                        |
| Definición      | `definition/index.cjs` declara API, versión/esquemas de configuración, alias de secretos y destinos. CJS permite validación síncrona y recarga desde el editor. Sin disco, red o variables privadas. |
| Infraestructura | Hooks `permissions`, `foundation` y `application`, con contexto de proyecto/entorno/cuenta/región y catálogo cuando está disponible.                                                                 |

[createApplication](../apps/backend/src/application.ts) compone Node/Passenger y Lambda: configura proveedores, prepara el producto y crea HTTP. Los recursos se registran al adquirirse y se liberan en orden inverso ante fallo. El cierre es idempotente y cierra el repositorio compartido aunque falle un cierre propio. Lambda comparte la inicialización y permite reintentar si falla.

Las rutas relativas a `/product` declaran método, acceso y esquemas. Solo GET puede ser público; las rutas privadas declaran sesión, API key o ambas, según [autenticación](autenticacion.md). Las escrituras de sesión conservan Origin/CSRF. El producto autoriza sus recursos con el principal validado o la aplicación y sus permisos. Las respuestas se validan y documentan en OpenAPI. El producto no recibe el router raíz, las sesiones ni el cierre del repositorio compartido; las rutas técnicas y el fallback pertenecen al núcleo. Los puertos de documentos conservan revisión, caducidad, consumo atómico, consultas ordenadas y transacciones declarativas.

La API mayor 2 conserva `runtime` y transportes de HTTP/SSE/WebSocket bajo un prefijo propio del producto. La sesión, Origin/CSRF, revalidación y credenciales máquina opcionales quedan en el núcleo; el producto autoriza y define el protocolo. En Local y Dinahosting se emula el gateway con Node y en AWS se integra con API Gateway WebSocket API y Lambda. Los [paquetes compartidos y aplicaciones locales](forks.md#paquetes-compartidos-y-aplicaciones-locales) permiten conservar herramientas independientes sin incorporarlas al runtime publicado.

`PlatformClient` mantiene cookies del mismo origen y CSRF sin exponer el token en su estado público. Logout y 401 invalidan respuestas anteriores y hacen que el host reemplace el árbol. Las cachés externas deben atender al mismo cambio. El [arranque del navegador](../apps/frontend/src/browser-runtime.ts) configura Zod sin JIT antes de los esquemas y mantiene `script-src 'self'`. La [guía de frontend](forks.md#usar-frontend-y-configuración) explica la inicialización de propiedades Lit.

`ApiError` conserva su identidad mediante `instanceof` aunque cliente y producto
carguen copias independientes de la API pública. Así los manejadores de 401 y
409 siguen reconociendo caducidad de sesión y conflictos de revisión entre
bundles; un error genérico o un objeto con `status` y `code` no es un `ApiError`.

### Configuración, build y permisos

[Configuración](configuracion.md#selección-y-precedencia) define las capas y la validación del bloque `product`; el launcher, CLI, arranque y CDK comparten el contrato. El build omite montajes, privados, catálogo y secretos.

El build valida tipos/frontera, genera entradas CJS autocontenidas y selecciona el frontend mediante import estático de Vite. `APPLICATION` fija modo/API del paquete; `_product/` transporta backend y definición. Un producto incompleto falla sin volver a la demo. Node/Lambda incluyen solo los seis YAML públicos de cada raíz y los bundles; Docker usa una lista permitida. La huella cubre definición, fuentes, manifiestos, contratos, assets y pruebas.

Los permisos de runtime se aplican al rol y su frontera; los de aprovisionamiento, al rol de su fase. Se rechazan ARNs fuera de proyecto/entorno/cuenta/región. Los hooks conservan IDs lógicos y retenciones de los recursos base; `foundation` puede añadir un bloque público al catálogo AWS.

### Frontera y actualización

`check:boundaries` rechaza imports internos/calculados, módulos de servidor desde el navegador y cambios en el núcleo respecto a `acceptedRevision`. Es una restricción de arquitectura sobre código de confianza. `product/template.json` registra revisión de origen/incorporada, API y suites; las suites declaradas se suman a las de plantilla y fallan si están vacías.

La [actualización](forks.md#actualizar-web-template) conserva fuentes y configuración funcional de `product/`; cambian los metadatos y el lockfile reconciliado. API o configuración incompatibles fallan explícitamente. El [ensayo con Git real](../tests/product-update.test.mjs) verifica merge, dependencia propia, conflicto de lockfile, hashes del producto y paquetes Node/Lambda. La aceptación del negocio y las migraciones de datos pertenecen al fork; la evidencia vigente está en [estado](estado.md).

## Límites de alcance

[Estado](estado.md) concentra evidencia, pendientes y aceptación. No forman parte del alcance actual el negocio de una web concreta, nuevos proveedores, migración de datos, previews de PR ni un sistema general de cuentas multiusuario. El repositorio funciona sin las carpetas de referencia audiogap/aws-template.
