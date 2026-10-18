# Objetivo y arquitectura

La plantilla debe permitir iniciar cualquier proyecto web mediante un fork y llegar a una demostración funcional en local, Dinahosting y AWS. Su alcance termina al demostrar comunicación frontend/backend, login, almacenamiento NoSQL, ficheros y acceso a secretos. A partir de ese punto cada fork añade su negocio.

La [guía de proyectos derivados](forks.md) define el flujo del fork: probar la demo generada en `product/` y reemplazarla por negocio, conservando la API pública de composición de la plantilla.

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

| Servicio   | Local por defecto | Dinahosting por defecto | AWS por defecto         | Opciones implementadas      |
| ---------- | ----------------- | ----------------------- | ----------------------- | --------------------------- |
| Ejecución  | Node              | Node/Passenger          | Lambda Docker           | node, passenger, lambda     |
| Frontend   | Servido por Node  | Servido por Passenger   | S3 privado + CloudFront | Mismo frontend compilado    |
| Ficheros   | Disco privado     | Disco privado           | S3                      | none, local, s3             |
| Documentos | NeDB embebida     | MySQL/MariaDB           | DynamoDB                | none, nedb, dynamodb, mysql |
| Secretos   | Fichero cifrado   | Fichero cifrado         | Secrets Manager         | file, aws-secrets-manager   |
| Login      | Google directo    | Google directo          | Cognito                 | none, google, cognito       |

La selección de los servicios es independiente del hosting, con los límites de persistencia de cada runtime. NeDB sirve para conjuntos pequeños y un proceso por fichero; no se admite en Lambda. AWS exige almacenamiento remoto cuando se habilitan ficheros. No se migra automáticamente información entre proveedores.

Base de datos y ficheros admiten `provider: none` de forma independiente. No se crea adaptador persistente, recurso AWS ni permiso para el servicio desactivado. El login puede desactivarse con `auth.provider: none` y necesita base de datos cuando está habilitado, porque las sesiones y el estado OAuth siguen siendo persistentes y atómicos. Una web sin base de datos debe desactivar el login. Los valores iniciales mantienen la demo completa; los [ejemplos de recursos opcionales](configuracion.md#recursos-opcionales) detallan composición, capacidades y retención.

El perfil versionado Dinahosting selecciona `mysql`; configura el nombre real de la base en la capa privada. El adaptador conserva el contrato de documentos sobre una tabla InnoDB con claves binarias, valores JSON, revisión y caducidad. Usa SQL común a ambos motores con el conector MariaDB; implementa las operaciones del puerto, sin reproducir funcionalidades adicionales de DynamoDB. [Estado](estado.md) concentra la evidencia de integración y [la guía del destino](dinahosting.md) explica la publicación.

Local y Dinahosting pueden tener todas las funciones de la demo sin cuenta AWS usando Google directo. También pueden conectarse a Cognito: si se elige en local, utiliza el pool `dev` e indica explícitamente su issuer/clientId y retorno autorizado. Cognito sigue siendo un servicio AWS aunque la aplicación se ejecute fuera de AWS.

## Configuración y secretos

[Configuración](configuracion.md) define el contrato completo: YAML base → entorno → destino → montaje → archivo privado seleccionado explícitamente. El catálogo de recursos resuelve los IDs generados por AWS y comprueba a qué proyecto/entorno/destino pertenecen.

En local la raíz privada predeterminada es `.local/local/`: almacén unificado y ficheros compartidos entre ramas, con NeDB por proyecto/entorno. El sobre del servidor es selectivo y pertenece a una generación por entorno, separado del unificado; su ruta se calcula y no se puede declarar en las capas editables de Local. Las rutas de datos privadas explícitas prevalecen; Dinahosting define `app.homeDir` absoluto por instalación, solo en despliegue; el almacenamiento relativo parte de él, aunque su ruta difiera de SFTP. Sus datos y generaciones quedan bajo `.local/`. AWS conserva la raíz por entorno/destino.

El launcher utiliza `.local/local/secrets.enc.json` como fuente única de secretos locales para todos los destinos. El usuario nombra las entradas y las referencia con `${secret.nombre}`; el acceso SFTP pertenece a `infrastructure.sftp`, con `infrastructure.provider: sftp_copy`. El servidor local arranca con una generación derivada y exige desbloquear el almacén central, también al forzarlo. La capa de montaje solo participa en el despliegue; la compilación no la lee ni la incorpora al paquete.

Local/Dinahosting exportan la configuración con referencias y solo las entradas usadas por el runtime. Cada generación tiene una contraseña independiente guardada cifrada en el almacén central; no reemplaza generaciones anteriores. La clave maestra permanece en el navegador. Rutas, activación, recuperación y sesiones de otros sobres se describen en [la guía del launcher](../utils/deploy-assistant/README.md#secretos-del-runtime).

`${config.<ruta>}` referencia campos escalares del árbol compuesto, con detección de ciclos y la misma restricción de secretos públicos. El launcher asigna `${deployment.id}` al generar runtime; el snapshot conserva ese identificador como metadato separado del acceso de publicación. Local utiliza UUID y Dinahosting ocho caracteres alfanuméricos en las generaciones nuevas. El cargador no genera IDs al arrancar.

El editor valida con el cargador del servicio y muestra mezcla/orígenes; puede resolver secretos en el navegador. AWS conserva el editor tentativo sin catálogo. CDK suministra la configuración con referencias a Lambda mediante su entorno de despliegue, y el runtime usa Secrets Manager. El proceso AWS del launcher y la publicación de subconjuntos a ese servicio siguen pendientes.

El YAML versionado guarda selección y nombres lógicos, nunca valores secretos. El proveedor de fichero utiliza un sobre JSON versionado con AES-256-GCM y scrypt; su clave llega en memoria desde el fichero privado de arranque de Dinahosting, o mediante una variable de entorno en los demás arranques. El fichero de arranque no añade la clave a process.env. Secrets Manager contiene el mismo diccionario de claves lógicas. No se incorpora la clave de cifrado en una URI ni en el sobre.

## Identidad, sesión y datos

Google directo y Cognito utilizan OIDC con código de autorización y PKCE. El backend genera y verifica state/nonce y valida firma, emisor, audiencia y caducidad. El estado de la transacción se almacena en el repositorio de documentos y se consume de forma atómica; no se puede reutilizar.

El backend actúa como BFF: el navegador conserva una cookie de sesión HttpOnly, SameSite=Lax, Secure bajo HTTPS y sin Domain. La sesión persistente se consulta en cada acceso, incluido su vencimiento. La duración predeterminada es ocho horas; no hay renovación automática con refresh tokens. Logout elimina la sesión de la aplicación, sin cerrar la sesión del proveedor.

Las escrituras autenticadas requieren Origin permitido y cabecera `X-CSRF-Token`. La identidad estable es `issuer + sub`, no el email. Cambiar de proveedor no fusiona usuarios ni migra sus datos.

Cuando la API devuelve 401, la UI limpia sesión, nota, fichero y prueba HMAC, y vuelve a ofrecer login. Las respuestas pendientes de la sesión anterior no restauran datos. Ante un conflicto de revisión de la nota, conserva el borrador, bloquea nuevos guardados y permite consultar la versión actual; el usuario elige cargarla o conservar su texto con la revisión actual antes de volver a guardar. Esa elección no escribe automáticamente.

El puerto de documentos almacena valores por clave y ofrece revisión, caducidad, actualización condicional, consumo atómico y borrado. `expectedRevision: 0` exige que no exista el registro físico, incluso si está caducado; una revisión incompatible provoca conflicto. Las sesiones y la demo comparten este contrato en NeDB, DynamoDB y MySQL/MariaDB. La limpieza física elimina registros, pero la comprobación de caducidad pertenece también a la aplicación.

Sin `expectedRevision`, la escritura es incondicional y atómica: actualiza el valor e incrementa la revisión del registro físico existente, sin CAS implícito. Si no se aporta `expiresAt`, elimina la caducidad anterior. Una escritura incondicional puede reemplazar un registro caducado que el TTL todavía no haya eliminado.

`expiresAt` expresa segundos desde Unix epoch. El valor `0` es una caducidad pasada, no ausencia de TTL: `get` y `consume` no devuelven ese registro aunque la limpieza física aún no se haya ejecutado. Esta semántica se conserva en escrituras incondicionales y condicionales de todos los adaptadores. Los valores no numéricos, no finitos o fuera del rango de fechas JavaScript se rechazan antes de modificar el registro.

MySQL/MariaDB utiliza transacciones InnoDB: actualización con condición de revisión, upsert seguido de lectura de revisión en la misma conexión y consumo mediante `SELECT ... FOR UPDATE` y borrado antes de confirmar. El dato consumido se entrega después de `COMMIT`. Solo los errores de bloqueo anteriores al commit y con rollback confirmado admiten hasta dos reintentos; un commit de resultado desconocido falla sin repetir. La limpieza física de caducados se programa fuera del adaptador, según [desarrollo local](desarrollo-local.md), y no determina la validez de las sesiones.

## Hello world y contrato HTTP

`deployment.environment`, `deployment.destination` y `deployment.id` agrupan los metadatos automáticos del runtime. `app.basePath`, `app.origin` y `app.apiBase` se calculan desde `app.publicUrl` y `app.apiPath`; ninguno admite declaraciones en capas editables. Los snapshots mantienen el contexto fuera de `configuration` y excluyen el acceso de publicación; el cargador admite el formato anterior. UI y API comparten origen. El prefijo es `/api` en raíz y `<basePath>/api` en un montaje como `/demo`. Las rutas actuales están en [app.ts](../apps/backend/src/app.ts); los siguientes sufijos se añaden a ese prefijo.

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
| POST `/product/secret`                  | Prueba HMAC con `demo.signingKey`, sin devolver el secreto         | Sesión + Origin/CSRF                      |
| WS `/product/echo/ws`                   | Eco de texto de la demo, solo Local/Dinahosting                    | Sesión + Origin; revalidación por mensaje |
| GET `/openapi.json`, GET `/docs`        | Contrato OpenAPI 3.1 y Swagger UI                                  | Público                                   |

Swagger describe hello, health, autenticación y demo; config sigue siendo una ruta auxiliar fuera del documento OpenAPI. Sus CSS/JS se sirven desde la aplicación y se incluyen en ambos paquetes. «Try it out» utiliza la cookie de la web y obtiene el CSRF actual antes de escribir; hay que iniciar sesión previamente.

Los errores API son JSON con código. Swagger y sus assets son rutas HTML/estáticas explícitas. La reescritura SPA pertenece solo al frontend; una ruta API desconocida devuelve 404 JSON.

JSON malformado devuelve 400 y un cuerpo demasiado grande devuelve 413. Hello, config, OpenAPI y Swagger no consultan la sesión ni sus proveedores aunque llegue una cookie; la sesión se carga en las rutas de autenticación que la necesitan y en la demo. Health consulta los recursos de forma independiente, sin sesión ni inicio de login.

La UI carga nota y fichero de forma independiente y conserva cada respuesta correcta aunque falle la otra. Cada recurso mantiene su edición, guardado y borrado bloqueados hasta completar una lectura válida, y ofrece reintentar si falla. Un fichero vacío recibido correctamente sí se puede editar; una lectura fallida no se interpreta como contenido vacío. Las respuestas pendientes no restauran datos privados después del logout.

El eco WebSocket añade un campo de escritura, Enviar/Enter, estado/reconexión y un cuadro de respuesta de solo lectura. Solo muestra mensajes recibidos del servidor; no persiste ni difunde mensajes. Se cierra al desmontar la vista o cerrar sesión y descarta eventos tardíos. AWS mantiene la demo HTTP e indica que esta prueba requiere Node. El handshake no pertenece al documento OpenAPI HTTP; [transportes Node](forks.md#transportes-node-http-sse-y-websocket) define su contrato y seguridad.

El contrato de `GET <apiBase>/health` está en [health.ts](../apps/backend/src/health.ts) y el esquema compartido. Devuelve `DISABLED` sin consultar servicios desactivados, 200 si todos los recursos habilitados responden `OK`, o 503 con el mismo JSON si alguno devuelve `ERROR`:

```json
{
  "ok": false,
  "revision": "SHA",
  "resources": { "secrets": "OK", "files": "OK", "database": "ERROR", "auth": "OK" }
}
```

Cada comprobación tiene un límite de 12 segundos; las peticiones concurrentes comparten trabajo y la siguiente vuelve a comprobar. Secretos abre/descifra el proveedor y valida los nombres necesarios; disco comprueba acceso de lectura/escritura/travesía al directorio, S3 consulta [HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html); documentos lee una clave interna y puede inicializar `records` InnoDB; identidad comprueba cliente, secreto y discovery OIDC actual. No escribe registros ni objetos de prueba, ni inicia OAuth. No acredita CRUD completo ni validez de credenciales Google en el intercambio de códigos. La página principal presenta los estados y permite reintentar, incluso si falla la carga de sesión. El JSON público no incluye valores, nombres lógicos de secretos, rutas ni errores originales. `/hello` permanece como comprobación básica del proceso y la identidad.

## Empaquetado y despliegue

Dinahosting bloquea el acceso HTTP sustituyendo todo el `.htaccess` raíz antes de enumerar y borrar en Desinstalación. Actualización termina limpiando las carpetas obsoletas de `.local/runtime` después de reinicio, smoke y aceptación; conserva la generación seleccionada por Passenger. Los nuevos IDs de ese destino usan ocho caracteres alfanuméricos, con compatibilidad para UUID anteriores. [Alcance y recuperación](dinahosting.md#limpieza-de-runtimes-tras-actualizar).

Todos los pasos del launcher admiten **Saltar paso**, registrado como resultado distinto de ejecución/aceptación. La omisión no crea recursos ni acredita la tarea; las acciones posteriores conservan sus requisitos. La comprobación inicial de Git siempre se realiza, también al saltarla, y exige consentimiento si hay cambios. En AWS Git, configuración, herramientas locales, identidad STS y rama remota tienen comprobaciones reales; los demás pasos están pendientes de implementación y no se simulan como completados. El [flujo del launcher](../utils/deploy-assistant/README.md#procesos-y-consola) detalla continuación y recuperación.

`npm run release` genera un bundle Node/Passenger autocontenido con backend, frontend, configuración y Swagger, y un bundle Lambda con API, configuración y Swagger. No llevan datos privados ni requieren instalar dependencias en Dinahosting. Los Dockerfiles declaran las bases usadas en construcción y Lambda; fijarlas por digest sigue pendiente.

El HTML compilado incluye una base de assets y metadatos públicos de proyecto, entorno y revisión. Node adapta la base al montaje; CloudFront utiliza la base de raíz compilada. Así las rutas anidadas del fallback SPA resuelven los mismos assets que la página principal. El smoke comprueba esa identidad frente al backend y descarga los scripts y hojas de estilo enlazados.

El build captura SHA Git y sufijo `-dirty` si hay cambios no ignorados, salvo revisión explícita de CI/pruebas. Persiste en `.generated/REVISION` y en `REVISION` de los paquetes; hello/health devuelven esa revisión al arrancar, sin consultar Git en runtime. Una variable `APP_REVISION` incompatible se rechaza. El [contrato operativo](deployment/README.md#revisión-que-se-publica) precisa límites y comandos.

Instalación/actualización empiezan comprobando Git: limpio continúa; con cambios exige aceptar que la versión podría no ser trazable. Cancelar detiene el avance y el consentimiento se liga al estado revisado. El [contrato operativo](deployment/README.md#revisión-que-se-publica) define cambios contemplados y límites de identidad.

El proveedor de ficheros `local` admite `services.files.directory` absoluto o relativo a la raíz de la aplicación (`rootDir` en Local, `app.homeDir` en Dinahosting), independientemente del cwd de Passenger. Las claves de objetos siguen rechazando traversal y enlaces. Dos instalaciones requieren directorios privados y bases propios: copiar un paquete a otra ruta no convierte dev en main ni separa rutas absolutas compartidas.

El plan **Desinstalación** de Dinahosting vacía únicamente la carpeta SFTP seleccionada, conservando su raíz. Primero exige detener Passenger y revisar copias, enumera todo el contenido por nombres/metadatos y solicita confirmar ese inventario. Borra entradas secuencialmente, sin seguir enlaces ni usar borrado recursivo del servidor. Si falla una entrada, registra el motivo y continúa con las demás; conserva `.htaccess` mientras proteja contenido pendiente. Al terminar consulta los restos y los muestra con sus motivos; si no puede verificarlos, lo indica explícitamente. Un cambio observado de ruta/metadatos detiene el borrado. Reintentar exige enumerar y confirmar de nuevo. Incluye archivos ocultos, datos y generaciones remotas. La aplicación del panel, SQL, OAuth y otros recursos o rutas externos se retiran manualmente según [la guía de retirada](dinahosting.md#desinstalación).

En AWS CloudFront sirve el frontend S3 privado y enruta `/api` y `/api/*` a HTTP API → Lambda Docker. Esos comportamientos API no tienen caché y conservan cookies, consultas y cabeceras necesarias para la sesión. El backend Lambda no sirve el frontend.

CDK tiene cuatro stacks por entorno: plataforma, recursos persistentes, certificado en us-east-1 y aplicación. La plataforma inicia CodeBuild administrado para construir las herramientas en ECR; los builds posteriores usan esa imagen para crear recursos, construir y publicar la aplicación. Las imágenes de backend se etiquetan con el SHA completo del commit.

Main publica `<proyecto>.lavandadev.net` y dev `<proyecto>-dev.lavandadev.net`; el dominio se ajusta en la configuración si cambia la zona. No hay subdominio separado de API. Los detalles de preparación, IAM, actualización y recuperación están en [AWS](aws.md).

## Aislamiento de producto

El núcleo (`apps/`, `packages/`, `modules/`, `config/`, `infra/`, `scripts/`, `docker/`, `utils/` y sus pruebas) pertenece a web-template. Upstream no mantiene archivos dentro de `product/`: `fork:init` copia allí el esqueleto y la demo de `modules/demo/`. El fork los prueba y sustituye siguiendo el [mapa de personalización](forks.md#reemplazar-la-demo). Los paquetes internos conservan `@web-template-project/*`; el producto usa `@project/*` y declara su identidad en `project.name`.

La API pública de [extension-api](../packages/extension-api/package.json) tiene versión mayor **1**:

| Entrada         | Contrato                                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend         | `createProductBackend` recibe rutas, documentos/ficheros con prefijo de proyecto/entorno, secretos por alias, configuración y `onDispose`. Admite inicialización asíncrona y `dispose`.              |
| Frontend        | `mountProduct` recibe `PlatformClient`, configuración pública, proyecto y montaje; devuelve un `HTMLElement`.                                                                                        |
| Definición      | `definition/index.cjs` declara API, versión/esquemas de configuración, alias de secretos y destinos. CJS permite validación síncrona y recarga desde el editor. Sin disco, red o variables privadas. |
| Infraestructura | Hooks `permissions`, `foundation` y `application`, con contexto de proyecto/entorno/cuenta/región y catálogo cuando está disponible.                                                                 |

[createApplication](../apps/backend/src/application.ts) compone Node/Passenger y Lambda: configura proveedores, prepara el producto y crea HTTP. Los recursos se registran al adquirirse y se liberan en orden inverso ante fallo. El cierre es idempotente y cierra el repositorio compartido aunque falle un cierre propio. Lambda comparte la inicialización y permite reintentar si falla.

Las rutas relativas a `/product` declaran método, acceso y esquemas. Solo GET puede ser público; todas las rutas privadas cargan sesión y las escrituras conservan Origin/CSRF y límites JSON. El producto autoriza sus recursos con el principal validado `issuer + subject`. Las respuestas se validan y documentan en OpenAPI. El producto no recibe el router raíz, las sesiones ni el cierre del repositorio compartido; las rutas técnicas y el fallback pertenecen al núcleo. Los puertos de documentos conservan revisión, caducidad y consumo atómico; consultas o transacciones adicionales requieren adaptadores propios.

La API mayor 1 incorpora de forma aditiva `runtime` y transportes Node de HTTP/SSE/WebSocket bajo un prefijo propio del producto. La sesión, Origin/CSRF, revalidación y credenciales máquina opcionales quedan en el núcleo; el producto autoriza y define el protocolo. Lambda rechaza esos transportes. Los [paquetes compartidos y aplicaciones locales](forks.md#paquetes-compartidos-y-aplicaciones-locales) permiten conservar herramientas independientes sin incorporarlas al runtime publicado.

`PlatformClient` mantiene cookies del mismo origen y CSRF sin exponer el token en su estado público. Logout y 401 invalidan respuestas anteriores y hacen que el host reemplace el árbol. Las cachés externas deben atender al mismo cambio. El [arranque del navegador](../apps/frontend/src/browser-runtime.ts) configura Zod sin JIT antes de los esquemas y mantiene `script-src 'self'`. La [guía de frontend](forks.md#usar-frontend-y-configuración) explica la inicialización de propiedades Lit.

### Configuración, build y permisos

[Configuración](configuracion.md#selección-y-precedencia) define las capas y la validación del bloque `product`; el launcher, CLI, arranque y CDK comparten el contrato. El build omite montajes, privados, catálogo y secretos.

El build valida tipos/frontera, genera entradas CJS autocontenidas y selecciona el frontend mediante import estático de Vite. `APPLICATION` fija modo/API del paquete; `_product/` transporta backend y definición. Un producto incompleto falla sin volver a la demo. Node/Lambda incluyen solo los seis YAML públicos de cada raíz y los bundles; Docker usa una lista permitida. La huella cubre definición, fuentes, manifiestos, contratos, assets y pruebas.

Los permisos de runtime se aplican al rol y su frontera; los de aprovisionamiento, al rol de su fase. Se rechazan ARNs fuera de proyecto/entorno/cuenta/región. Los hooks conservan IDs lógicos y retenciones de los recursos base; `foundation` puede añadir un bloque público al catálogo AWS.

### Frontera y actualización

`check:boundaries` rechaza imports internos/calculados, módulos de servidor desde el navegador y cambios en el núcleo respecto a `acceptedRevision`. Es una restricción de arquitectura sobre código de confianza. `product/template.json` registra revisión de origen/incorporada, API y suites; las suites declaradas se suman a las de plantilla y fallan si están vacías.

La [actualización](forks.md#actualizar-web-template) conserva fuentes y configuración funcional de `product/`; cambian los metadatos y el lockfile reconciliado. API o configuración incompatibles fallan explícitamente. El [ensayo con Git real](../tests/product-update.test.mjs) verifica merge, dependencia propia, conflicto de lockfile, hashes del producto y paquetes Node/Lambda. La aceptación del negocio y las migraciones de datos pertenecen al fork; la evidencia vigente está en [estado](estado.md).

## Límites de alcance

[Estado](estado.md) concentra evidencia, pendientes y aceptación. No forman parte del alcance actual el negocio de una web concreta, nuevos proveedores, migración de datos, previews de PR ni un sistema general de cuentas multiusuario. El repositorio funciona sin las carpetas de referencia audiogap/aws-template.
