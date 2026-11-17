# Configuración

El contrato ejecutable está en [packages/config/src/index.ts](../packages/config/src/index.ts). Los perfiles iniciales están en [config](../config/base.yaml).

Lee [selección y precedencia](#selección-y-precedencia) para elegir capas; [variables de proceso](#variables-de-proceso) para arrancar; [proveedores](#proveedores) para cambiar servicios; [referencias y catálogo](#referencias-y-catálogo) para resolver valores. Para configurar desde la UI, sigue la [guía del launcher](../utils/deploy-assistant/README.md#configuración-yaml).

## Selección y precedencia

El login Google/Cognito y las [API keys de aplicaciones](autenticacion.md) son servicios independientes: `services.auth` y `services.apiKeys`. El segundo queda desactivado si no se configura.

El destino predeterminado es `local`; selecciona `WEB_TEMPLATE_DESTINATION=local|dinahosting|aws` cuando corresponda. En local/Dinahosting el build infiere `main` de la rama `main` y `dev` de cualquier otra rama con nombre. HEAD separado requiere seleccionar una rama. Guarda el entorno en `.generated/ENVIRONMENT` y `ENVIRONMENT` del paquete; Passenger lo carga sin Git. Si el entorno del checkout contradice el del build, recompila. La selección explícita sigue disponible para CI/pruebas.

`WEB_TEMPLATE_ENVIRONMENT=dev|main` permite seleccionar el entorno en CI/pruebas y fuentes sin Git; el pipeline AWS la fija a su rama. Si se define al arrancar un paquete, debe coincidir con `ENVIRONMENT`.

Orden de menor a mayor prioridad:

1. `config/base.yaml`, obligatorio.
2. `config/environments/<entorno>.yaml`, obligatorio.
3. `config/destinations/<destino>.yaml`, obligatorio.
4. `config/deployments/<entorno>/<destino>.yaml`, opcional y exclusivo del despliegue.
5. YAML privado seleccionado con `WEB_TEMPLATE_PRIVATE_CONFIG`, opcional y sin búsqueda automática.

En un fork inicializado, cada nivel de plantilla se combina inmediatamente con su equivalente en `product/config/`: base, entorno, destino y montaje. El YAML privado sigue siendo el último nivel. Personaliza esas capas del producto para conservar el núcleo actualizable; el launcher muestra ambas raíces y sus orígenes. El [inicializador y la demo reemplazable](forks.md) describen el arranque del fork.

Cada nivel contiene lo que conoce su ámbito:

| Fichero                                       | Contenido inicial                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/base.yaml`                            | Versión de esquema, proyecto y ruta API.                                                                                                               |
| `config/environments/{dev,main}.yaml`         | Política de sesión independiente del destino; ambos conservan ocho horas.                                                                              |
| `config/destinations/local.yaml`              | Node, SQLite, disco, sobre cifrado y Google; parámetros completos.                                                                                     |
| `config/destinations/dinahosting.yaml`        | Passenger, MySQL/MariaDB, disco, sobre cifrado y Google; base parametrizada por proyecto/entorno.                                                      |
| `config/destinations/aws.yaml`                | Lambda, DynamoDB, S3, Secrets Manager y Cognito; referencias al catálogo, cuenta/región, zona, repositorio y herramientas comunes.                     |
| `config/deployments/<entorno>/<destino>.yaml` | URL y directorio app.homeDir de Dinahosting; retornos adicionales Cognito en AWS. Las seis combinaciones están incluidas.                              |
| YAML privado seleccionado                     | Particularidades de la instalación: ID OAuth público, base asignada, URL/montaje o rutas reales. Los valores secretos pertenecen al sobre del runtime. |

Los montajes Dinahosting dev/main contienen valores de referencia; configura los del producto según [la guía del destino](dinahosting.md). AWS conserva marcadores públicos pendientes de personalizar y obtiene los identificadores reales del catálogo. Local utiliza la misma URL en ambas ramas porque ejecuta el checkout actual. El montaje es opcional si otra capa proporciona la URL y, en Dinahosting, app.homeDir; una mezcla sin URL válida falla.

Las URL de los montajes AWS se derivan de `project.name` y `infrastructure.aws.dns.zoneName`; cambiar esos campos actualiza el dominio calculado. Las pruebas de protocolos generan perfiles ficticios independientes de esta instalación y una comprobación adicional valida las seis composiciones públicas versionadas.

Los mapas se combinan; las listas y escalares se sustituyen. Si cambia `provider`, se reemplaza todo ese bloque: hay que aportar los campos del nuevo proveedor. Se resuelven referencias y se valida el resultado compuesto con un esquema estricto. Los campos desconocidos producen errores con ruta/código, sin imprimir su valor. CDK valida la parte de infraestructura por separado antes de disponer del catálogo.

El [asistente](../utils/deploy-assistant/README.md#configuración-yaml) edita estas capas y valida borradores con el mismo cargador del servicio. La mezcla es de solo lectura. En Dinahosting, las capas versionadas son locales y el YAML privado seleccionado se transfiere por SFTP; en Local/AWS los archivos son locales. El catálogo solo está disponible en AWS; su vista sin catálogo es explícitamente tentativa, solo en memoria.

El [editor](../utils/deploy-assistant/README.md#configuración-yaml) permite previsualizar sin montaje y resolver secretos en el navegador. La vista parcial no acredita ejecución: guardar o generar runtime siempre valida todas las capas.

La compilación usa `loadBuildConfig`: solo las capas 1–3 de ambas raíces y los datos públicos necesarios para identidad y base del frontend. No lee montaje, YAML privado ni snapshots de runtime, ni necesita secretos o catálogo AWS. El despliegue compone todas las capas. `runtimeSnapshot` conserva referencias y exporta esquema, proyecto, app, runtime, servicios, demo y el bloque `product` cuando existe; excluye infraestructura y acceso de publicación. En ejecución, `WEB_TEMPLATE_RUNTIME_CONFIG` selecciona ese YAML efectivo en lugar de recomponer las capas.

La definición del fork en `product/definition/index.cjs` declara la API requerida, versión de configuración, esquemas estrictos `publicSchema`/`serverSchema`, alias de secretos y destinos soportados. El bloque YAML `product` contiene `configVersion`, `public`, `server` y `secrets`. Solo `public` aparece en la proyección HTTP; los valores secretos se referencian exclusivamente por alias en `secrets`, con una referencia completa `${secret.nombre}`. No se admiten referencias secretas en `public` o `server`, tampoco a través de `${config.*}`. El launcher, el runtime y la CLI validan la misma definición; los alias participan en el sobre selectivo y health.

Local/Dinahosting generan `runtime.yaml` con referencias y un subconjunto cifrado. La preparación exige resolver las variables de configuración y disponer de todas las entradas de secretos, sin valores vacíos; un cambio de configuración exige regenerar y un cambio del almacén no altera generaciones existentes. Rutas, claves, arranque y recuperación están en [Secretos del runtime](../utils/deploy-assistant/README.md#secretos-del-runtime); el [gestor](../utils/deploy-assistant/README.md#gestor-de-secretos-independiente) enumera referencias pendientes para introducirlas.

En AWS, el editor comprueba además las restricciones de despliegue compartidas con CDK: HTTPS en la raíz, dominio de proyecto/entorno, longitud de nombres y cuenta/región comunes a dev/main. No acredita permisos ni recursos reales.

Para Secrets Manager, el editor y CDK rechazan un `services.secrets.secretId` ajeno al secreto `<proyecto>-<entorno>-secrets` que crea foundation y autoriza IAM. Utiliza `${resources.secrets.application}`; también se admite el nombre propio o su ARN completo en la cuenta/región configuradas. Esta comprobación funciona sin catálogo real y no consulta valores secretos. Reutilizar un secreto externo requiere adaptar infraestructura y permisos; cambiar solo `secretId` no basta.

El empaquetado copia exclusivamente `base.yaml`, los dos entornos y los perfiles de los destinos habilitados de la plantilla y del producto inicializado. Omite montajes, YAML privados, catálogos y cualquier entrada adicional; rechaza enlaces en las rutas permitidas. La imagen Lambda usa el paquete público ya verificado como contexto Docker. Las entradas del producto se compilan y transportan explícitamente en `_product`, con el modo/API registrado en `APPLICATION`. Mantén las capas públicas sin valores secretos.

CDK entrega a Lambda la configuración compuesta con referencias mediante `WEB_TEMPLATE_RUNTIME_CONFIGURATION`, junto al catálogo `WEB_TEMPLATE_RESOURCES`. La imagen omite montaje y valores secretos. Un YAML privado seleccionado al ejecutar CDK participa en esa composición y debe contener referencias. CodePipeline usa las capas versionadas. El launcher puede preparar sus entradas en [Secrets Manager](aws.md#runtime-y-fuente-de-secretos), que resuelve los valores en ejecución.

Ubicación y consumidores:

| Datos                                 | Ubicación                                                                  | Consumidor                                            |
| ------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| Proveedores, URLs y rutas del runtime | YAML con referencias y catálogo                                            | Composición de despliegue y aplicación.               |
| Todos los secretos locales            | `.local/local/secrets.enc.json`, nombres elegidos por el usuario           | Fuente única del launcher para preparar generaciones. |
| Acceso de publicación                 | Bloque YAML `infrastructure.sftp`, con `${secret.*}` para sus credenciales | Launcher; se excluye del snapshot del servidor.       |
| Secretos publicados                   | Subconjunto cifrado por generación, o Secrets Manager                      | Servidor en ejecución.                                |

El desbloqueo y la generación del runtime están en la [guía del asistente](../utils/deploy-assistant/README.md#secretos-del-runtime). Las claves de apertura de generaciones se guardan cifradas en el almacén unificado; la contraseña de ese mismo almacén permanece en memoria, fuera de su contenido.

Las opciones explícitas de `loadConfig/loadLayers` prevalecen sobre las variables de entorno; las pruebas las utilizan para aislar perfiles.

## Destinos habilitados

Local (`local`), Dinahosting (`dinahosting`) y AWS (`aws`) están habilitados de forma predeterminada. Edita `config/base.yaml` en la plantilla o `product/config/base.yaml` en un fork. Por ejemplo, para excluir AWS en ambos entornos:

```yaml
destinations:
  aws:
    enable: false
```

El valor es booleano y solo se declara en las capas base versionadas. La base del producto prevalece para cada destino. La definición del producto debe admitir también el destino. Para volver a habilitarlo, declara `enable: true` o retira el ajuste si la capa inferior ya lo habilita.

El asistente oculta los destinos deshabilitados, omite sus perfiles del inventario de referencias a secretos y rechaza nuevas operaciones de despliegue para ellos. El almacén unificado sigue disponible, incluso con los tres destinos deshabilitados. Los comandos que requieren un destino devuelven `DESTINATION_DISABLED` cuando se selecciona uno deshabilitado. El build genérico sin selección usa el primero habilitado en el orden Local, Dinahosting, AWS. El arranque sin selección conserva Local como destino predeterminado y falla si está deshabilitado.

`npm run release` genera `release/node` cuando está habilitado Local o Dinahosting, y `release/aws` junto a `release/frontend` cuando está habilitado AWS. El build y el empaquetado requieren al menos un destino habilitado. Los paquetes contienen la política de su revisión. Para detener o retirar una instalación existente, sigue el [checklist de su destino](deployment/README.md).

## Variables de proceso

No hay carga automática de `.env`. Define las variables en la terminal, Passenger o el mecanismo del despliegue. Bajo Passenger, `start.cjs` exige destino y snapshot explícitos; el plan Dinahosting [configura SetEnv automáticamente por SFTP](dinahosting.md#crear-y-publicar-el-paquete) antes del reinicio manual.

| Variable                             | Función y valor por defecto                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_TEMPLATE_ROOT`                  | Raíz donde se busca `config/`; el cargador usa cwd si no se define. `start.cjs` la fija al directorio del paquete                                                                                                                                                               |
| `WEB_TEMPLATE_ENVIRONMENT`           | Opcional para CI/pruebas; rama Git en local, archivo `ENVIRONMENT` en paquetes                                                                                                                                                                                                  |
| `WEB_TEMPLATE_DESTINATION`           | `local` por defecto; admite `local/dinahosting/aws`                                                                                                                                                                                                                             |
| `WEB_TEMPLATE_PRIVATE_DIR`           | Raíz privada; por defecto `<raíz>/.local/local` para local; `<app.homeDir>/.local` en Dinahosting; `<raíz>/.local/<entorno>/aws` en AWS                                                                                                                                         |
| `WEB_TEMPLATE_PRIVATE_CONFIG`        | Archivo YAML privado explícito; no se lee solo por estar en la raíz privada                                                                                                                                                                                                     |
| `WEB_TEMPLATE_RUNTIME_CONFIG`        | Snapshot YAML de runtime; sustituye las capas y comprueba destino/entorno. Passenger lo selecciona al activar una generación.                                                                                                                                                   |
| `WEB_TEMPLATE_RUNTIME_CONFIGURATION` | Snapshot JSON equivalente, suministrado a Lambda por CDK.                                                                                                                                                                                                                       |
| `WEB_TEMPLATE_SECRETS_KEY`           | Clave del sobre cuando el proveedor file usa el `keyEnv` inicial                                                                                                                                                                                                                |
| `WEB_TEMPLATE_SECRETS_KEY_FILE`      | Fichero JSON privado `{keyEnv, password}` leído por `start.cjs`; inyecta la clave directamente en el proveedor file sin modificar process.env y prevalece sobre una variable de clave anterior. El plan Dinahosting lo genera con permisos 0600; .htaccess solo guarda su ruta. |
| `WEB_TEMPLATE_NEW_SECRETS_KEY`       | Nueva clave para la operación `secrets -- rekey`                                                                                                                                                                                                                                |
| `WEB_TEMPLATE_RESOURCES`             | Solo AWS: catálogo JSON; prevalece sobre la variable de archivo                                                                                                                                                                                                                 |
| `WEB_TEMPLATE_RESOURCES_FILE`        | Solo AWS: ruta de catálogo YAML/JSON                                                                                                                                                                                                                                            |
| `APP_REVISION`                       | Revisión explícita para CI/pruebas; sin ella el build captura SHA Git y `-dirty`. El runtime valida que coincida con la revisión guardada                                                                                                                                       |
| `WEB_TEMPLATE_RUN_MYSQL_TESTS`       | `1` activa la integración MySQL/MariaDB externa con el perfil seleccionado; no es configuración del servidor                                                                                                                                                                    |

Usa rutas absolutas para raíz, directorio privado, archivo privado y catálogo. Las rutas relativas de directorio privado, YAML privado y catálogo seleccionadas en variables se resuelven desde el cwd; el snapshot relativo parte de `WEB_TEMPLATE_ROOT`. Se recomienda seleccionar todas estas rutas como absolutas. Para rutas privadas portables dentro del YAML utiliza `${paths.privateDir}`. En local la raíz privada y `files/` se comparten entre ramas; las bases SQLite y los sobres de runtime se distinguen por entorno. Una ruta explícita para los datos sigue prevaleciendo sobre su valor por defecto.

En Dinahosting, `app.homeDir` es obligatorio y absoluto: el directorio que ve el proceso Node/Passenger, equivalente a la carpeta de `infrastructure.sftp.url` vista por SFTP. Pueden tener nombres distintos si SFTP restringe su raíz. Se declara solo en Montaje o YAML privado; no se lee al compilar. Las rutas relativas de almacenamiento (`services.files.directory`, SQLite y el sobre cifrado) se resuelven desde `app.homeDir`, independientemente del cwd o de dónde esté el paquete. En Local parten de `rootDir` (`WEB_TEMPLATE_ROOT`). Las rutas de las capas YAML siguen partiendo de la raíz del proyecto.

Los directorios de ficheros y SQLite admiten rutas absolutas para datos externos. El valor inicial Dinahosting para ficheros es `.local/files`; `${paths.privateDir}` equivale por defecto a `<app.homeDir>/.local`. Una ruta absoluta idéntica en dos instalaciones comparte datos: utiliza otra por entorno.

En Local, `services.secrets.file` es calculado y de solo lectura: declararlo en Base, Entorno, Destino, Montaje o YAML privado produce un error, incluso si otra capa lo reemplaza o se declara el mismo valor. El resultado efectivo del launcher muestra `.local/<entorno>/local/deployments/${deployment.id}/secrets.enc.json`; al generar `runtime.yaml`, se fija el UUID concreto. El snapshot es la entrada que admite ese campo para ejecutar el servidor. Sin snapshot, el arranque manual calcula `.local/<entorno>/local/secrets.enc.json`. Ninguna de estas rutas apunta al almacén unificado `.local/local/secrets.enc.json`.

En Dinahosting se aplica la misma regla de solo lectura y rechazo en las cinco capas. El resultado efectivo muestra `.local/runtime/${deployment.id}/secrets.enc.json`; el snapshot sustituye el marcador por un ID aleatorio de ocho caracteres alfanuméricos. La ruta es relativa a `app.homeDir` y no admite rutas absolutas ni salidas de ese directorio. La transferencia la sitúa bajo la carpeta SFTP equivalente. Sin snapshot, el cargador calcula `.local/secrets.enc.json` dentro de `app.homeDir`. El launcher muestra para `WEB_TEMPLATE_RUNTIME_CONFIG` la ruta absoluta que ve Passenger, aunque sea distinta de SFTP.

El build conserva entorno/revisión para frontend y backend; cambiarlos exige recompilar. El HTML solo incorpora identidad pública, sin secretos ni catálogo. Consulta el [contrato de revisión y smoke](deployment/README.md#revisión-que-se-publica) para selección Git, CI y paquetes sin Git.

Las variables específicas de CDK/publicación, como `WEB_TEMPLATE_BUILD_ARTIFACT`, se explican en [AWS](aws.md). Región/credenciales de los SDK AWS proceden de la cadena estándar de AWS. `infrastructure.aws.region` configura el aprovisionamiento, pero no configura por sí sola los clientes SDK de un proceso local/Dinahosting.

## Campos comunes

```yaml
schemaVersion: 1
project:
  name: mi-proyecto
app:
  publicUrl: http://localhost:3000
  apiPath: /api
  sessionSeconds: 28800
runtime:
  mode: node
  host: 127.0.0.1
  port: 3000
```

Este fragmento muestra los campos comunes; un perfil completo también necesita `services`. El nombre comienza por letra minúscula y admite letras, números y guiones separadores, hasta 32 caracteres. Para AWS con dev/main usa **hasta 27**: el prefijo proyecto-entorno no puede superar 32.

`app.basePath` es calculado y de solo lectura en todos los destinos: se deriva del pathname de `app.publicUrl`, sin barra final, con `/` para raíz. Declararlo en cualquiera de las cinco capas falla aunque coincida; un snapshot debe mantener el valor derivado. Sin URL en las capas de compilación, el build usa raíz; Node adapta la base de assets al montaje del runtime. `publicUrl` no admite credenciales, consulta ni fragmento. HTTP solo se admite para localhost, 127.0.0.1 y [::1]. Un montaje `/demo` implica URL `https://dominio/demo` y API `/demo/api`; `apiPath` es siempre `/api`. CDK exige HTTPS, dominio esperado y montaje en raíz para AWS.

`runtime.mode` admite node, passenger y lambda. Host/puerto son los del servidor Node; Passenger utiliza su socket cuando el proceso está bajo Passenger. `sessionSeconds` admite de 60 a 86400 segundos.

`runtime.lanHost` es opcional y exclusivo de Local/Node con host de loopback.
Selecciona una IPv4 privada de la interfaz para el puente TCP automático, en
el mismo puerto del runtime. Se conserva en el snapshot y no se proyecta al
frontend. El servidor crea y cierra el puente junto con la aplicación; si no
puede abrirlo, rechaza el arranque. Su origen exacto se admite para sesiones y
WebSocket sin modificar el callback OAuth. Consulta [acceso LAN](desarrollo-local.md#acceso-desde-la-lan).

`app.additionalOrigins` permite orígenes adicionales para escrituras de sesión y handshakes WebSocket; por defecto es `[]` y `app.origin` siempre está permitido. Cada entrada debe ser un origen exacto, sin ruta, barra final, credenciales, consulta, fragmento ni comodines. HTTP adicional solo se admite en Local; los demás destinos exigen HTTPS. No habilita CORS ni cambia el callback OAuth, las cookies, los permisos o CSRF. Consulta [acceso LAN](desarrollo-local.md#acceso-desde-la-lan).

## Proveedores

| Bloque en services | provider              | Campos obligatorios                                                              |
| ------------------ | --------------------- | -------------------------------------------------------------------------------- |
| secrets            | `file`                | `keyEnv`; `file` calculado en Local/Dinahosting                                  |
| secrets            | `aws-secrets-manager` | `secretId`                                                                       |
| files              | `local`               | `directory`                                                                      |
| files              | `s3`                  | `bucket`                                                                         |
| files              | `none`                | Ninguno; sin almacenamiento de ficheros                                          |
| database           | `sqlite`              | `file`                                                                           |
| database           | `mysql`               | `connectionSecret`, `database`; `connectionLimit` opcional (1–20, por defecto 5) |
| database           | `dynamodb`            | `table`                                                                          |
| database           | `none`                | Ninguno; sin repositorio de documentos                                           |
| auth               | `google`              | `clientId`, `clientSecret`                                                       |
| auth               | `cognito`             | `issuer`, `clientId`                                                             |
| auth               | `none`                | Ninguno; sin login ni sesiones                                                   |

Los campos privados de texto de los servicios, `demo.signingSecret` y `infrastructure.sftp` admiten `${secret.nombre}`, completa o dentro de otros strings. `services.secrets`, los selectores `provider` y los metadatos `deployment` no admiten secretos. Los campos numéricos siguen siendo numéricos y los valores públicos de app/proyecto no admiten secretos.

La plantilla usa esta convención para nombres lógicos:

| Alcance                                 | Patrón                                   | Ejemplo                        |
| --------------------------------------- | ---------------------------------------- | ------------------------------ |
| Común a varios destinos                 | `global.<servicio>.<campo>`              | `global.demo.signingKey`       |
| Compartido entre entornos de un destino | `<destino>.<servicio>.<campo>`           | `local.google.clientSecret`    |
| Propio de un destino y entorno          | `<destino>.<entorno>.<servicio>.<campo>` | `aws.main.google.clientSecret` |

El prefijo expresa el alcance de la referencia. El proveedor de cada despliegue resuelve el nombre en su propio almacén. Para aplicar un cambio de nombre en Local o Dinahosting, prepara las entradas con el nombre vigente en el almacén unificado y genera otra vez el runtime. En AWS prepara las entradas en [Secrets Manager](aws.md#api-e-identidad).

Node y Lambda resuelven los parámetros privados de servicios en memoria al arrancar. `auth.clientSecret`, `database.connectionSecret` y la firma de la demo exigen referencias explícitas `${secret.nombre}` y se consultan al consumirlos. `demo.signingSecret` vale inicialmente `${secret.global.demo.signingKey}`. La proyección pública omite estos valores. El login Google permite clientId vacío en el perfil inicial y requiere completarlo y disponer de su secreto para autenticar.

```yaml
services:
  auth:
    provider: google
    clientId: CLIENT_ID_PUBLICO
    clientSecret: ${secret.local.google.clientSecret}
```

El acceso SFTP se configura en montaje u otra capa de despliegue:

```yaml
infrastructure:
  provider: sftp_copy
  sftp:
    url: sftp://${secret.dinahosting.dev.sftp.user}@example.invalid:22/home/usuario/app
    password: ${secret.dinahosting.dev.sftp.password}
    fingerprint: SHA256:HUELLA_VERIFICADA
```

El bloque `deployment` contiene únicamente los metadatos calculados `environment`, `destination` e `id`. Los parámetros de publicación se declaran exclusivamente en `infrastructure` y quedan fuera del runtime.

La contraseña separada se codifica como componente URL antes de conectar. Si interpolas credenciales dentro de `url`, guarda sus componentes con percent-encoding. Estos secretos se usan para publicar y no se incluyen en el sobre remoto salvo que un campo del runtime también los referencie.

`mysql` selecciona el mismo adaptador para MySQL y MariaDB, con el conector `mariadb`. El secreto contiene una URI `mysql://USUARIO:CONTRASEÑA@HOST:3306/BASE` o `mariadb://...`; codifica usuario/contraseña como componentes URL. La base de la URI puede omitirse; si aparece, debe coincidir con `database` del YAML. El único parámetro URI admitido es `ssl=true|false`: `ssl=true` activa TLS con validación de certificado; sin parámetro no se activa TLS. El pool tiene límites de conexión (5 s), adquisición (10 s) y socket (10 s). Selecciona una base propia por proyecto/entorno y un servidor con InnoDB; consulta [desarrollo local](desarrollo-local.md) para permisos, limpieza y pruebas.

La configuración se valida al cargarla, pero algunas conexiones y secretos se abren al primer uso. `config:check` no acredita proveedores operativos. `/health` comprueba secretos, ficheros, base de datos e identidad sin iniciar sesión; devuelve estados individuales y 503 si falla alguno. Smoke y la página principal utilizan ese contrato; consulta [alcance de las comprobaciones](arquitectura.md#hello-world-y-contrato-http). No hay fallback silencioso entre proveedores.

Los bloques completos están en [local](../config/destinations/local.yaml), [Dinahosting](../config/destinations/dinahosting.yaml) y [AWS](../config/destinations/aws.yaml).

La API de documentos 2 usa `sqlite`, `mysql` o `dynamodb`. Local crea `<proyecto>-<entorno>.sqlite`; SQLite/MySQL usan `document_records_v2` y DynamoDB una tabla con `pk/sk`. Los runtimes y productos deben corresponder a esa API; cambiar de esquema no convierte datos automáticamente.

### Recursos opcionales

Los perfiles iniciales conservan todos los recursos de la demo. Cada proyecto puede desactivar base de datos y ficheros por separado mediante `provider: none`, en su capa de destino o montaje. Cambiar de proveedor reemplaza el bloque completo: no conserva rutas, tabla, bucket ni referencias a secretos del proveedor anterior. `none` no admite parámetros adicionales; omitir el bloque en una capa conserva el valor heredado.

Una web sin ficheros mantiene la base de datos y el login:

```yaml
services:
  files:
    provider: none
```

Una web sin base de datos ni ficheros:

```yaml
services:
  database:
    provider: none
  files:
    provider: none
  auth:
    provider: none
```

El login necesita un repositorio persistente para sesiones y consumo atómico de estado OAuth. `database: {provider: none}` con Google o Cognito se rechaza al validar; no existe sustitución en memoria. `auth: {provider: none}` conserva `/auth/session` con `authenticated: false`, sin consultar cookies ni proveedores, y retira login/callback/logout de OpenAPI. La demo privada de la plantilla y su secreto HMAC quedan desactivados. Las rutas públicas del producto, hello, health y Swagger continúan disponibles. También se admite una web con ficheros y sin base de datos/login; el producto utiliza su puerto de ficheros desde el servidor.

Health devuelve `DISABLED` para cada servicio desactivado y no lo consulta; responde 200 si los recursos habilitados están `OK`. El frontend y smoke aceptan ese estado. `/config` y los contextos de producto exponen `capabilities: {database, files, auth}` como booleanos. La demo oculta los controles desactivados y no intenta cargarlos. El contexto mantiene los puertos de documentos y ficheros; usarlos estando desactivados falla explícitamente con `DATABASE_DISABLED` o `FILES_DISABLED`, sin descartar escrituras ni crear almacenamiento alternativo.

AWS omite la tabla DynamoDB y el bucket S3 de datos desactivados, sus entradas del catálogo y sus permisos de runtime/aprovisionamiento; también omite Cognito si auth es `none`. El bucket S3 del frontend sigue siendo necesario. Los recursos persistentes creados antes de desactivarlos mantienen la política de retención: desactivar no borra sus datos ni migra información. En Local/Dinahosting tampoco se eliminan bases o directorios existentes.

En un fork, declara estos cambios bajo `product/config/` y adapta sus rutas según `capabilities`. Si has conservado código de la demo, actualiza su registro condicional o retíralo; elimina también el alias/referencia `signingKey` de tu producto si ya no utiliza HMAC. El launcher permite aceptar una configuración con auth desactivado; verifica únicamente las funciones y la persistencia de los recursos habilitados. El almacén de secretos continúa configurándose con su proveedor habitual.

Dinahosting selecciona `mysql` en su capa de destino con nombre `${project.name}_${deployment.environment}` y secreto lógico `mysql.connection`. Sustituye `database` por el nombre real asignado por el hosting en el YAML privado. La cuenta concreta debe ofrecer una base independiente para cada proyecto/entorno. Mantén también directorios privados propios por proyecto. SQLite requiere disco persistente y no se admite en Lambda. El destino AWS rechaza disco local como almacén persistente de ficheros.

## Referencias y catálogo

El árbol efectivo agrupa el contexto en `deployment.environment`, `deployment.destination` y `deployment.id`; no añade `environment`, `destination`, `apiBase` ni `origin` en la raíz. Entorno/destino proceden del build o de la selección del cargador. La referencia al entorno es `${deployment.environment}`, sin alias plano. Declarar esos metadatos en una capa editable falla, incluso con su valor calculado o `null`.

`app.basePath` y `app.origin` se calculan desde `app.publicUrl`; `app.apiBase` concatena el montaje con `app.apiPath` (`/api`). Los tres son de solo lectura y se pueden referenciar desde otros campos. Sin montaje ni URL, la vista parcial puede calcular basePath/apiBase, pero no origin. **Fuente** no incorpora estos campos calculados.

El snapshot guarda `deployment: {environment, destination, id?}` junto a `configuration`, excluyendo el acceso de publicación. Solo se admite esa estructura: los metadatos deben coincidir con el destino/entorno seleccionado y los valores derivados con su URL. Regenera el runtime al cambiar de contrato.

Se admiten `${project.name}`, `${paths.privateDir}`, `${resources.<ruta>}`, `${deployment.environment}`, `${deployment.destination}`, `${deployment.id}`, `${config.<ruta>}` y las referencias `${secret.*}` descritas arriba. No se ejecutan expresiones ni se expanden variables de entorno arbitrarias.

`${config.<ruta>}` consulta un campo escalar del árbol final tras combinar las capas. Resuelve cadenas de referencias y detecta ciclos, campos ausentes y claves reservadas; no copia mapas ni listas. Una referencia completa conserva el tipo de una cadena, número o booleano; dentro de un string lo convierte a texto. Los campos calculados, como `${config.app.basePath}`, `${config.app.apiBase}`, `${config.app.origin}` y `${config.services.secrets.file}`, también se pueden consultar. Las referencias indirectas a secretos siguen prohibidas en app/proyecto, selectores de proveedor y configuración del almacén.

```yaml
runtime:
  port: 3000
app:
  publicUrl: http://localhost:${config.runtime.port}
services:
  files:
    directory: .local/data/${config.project.name}
```

`${deployment.id}` es de solo lectura y no se declara en ninguna capa. Al generar runtime, el launcher asigna un UUID en Local y un ID aleatorio de ocho caracteres alfanuméricos en Dinahosting. Antes de generar, Resultado efectivo conserva la referencia pendiente. La generación resuelve las referencias config/deployment y guarda el ID en `deployment.id` **del nivel superior del snapshot**, separado de `configuration` y del acceso de publicación, que se excluye. Las referencias secret se conservan para ejecución. Reiniciar o recuperar utiliza el ID guardado; generar de nuevo asigna otro. El cargador nunca crea IDs al arrancar ni al compilar; una referencia al ID sin metadatos ni contexto de generación falla. AWS no genera aún IDs desde el launcher. El acceso SFTP debe estar definido antes de generar runtime; sus campos no pueden depender de un ID pendiente.

La ruta calculada del sobre utiliza el ID: `.local/runtime/${deployment.id}/secrets.enc.json` en Dinahosting y `.local/<entorno>/local/deployments/${deployment.id}/secrets.enc.json` en Local. Ese uso no convierte el campo en editable. El ID es opcional cuando no se utilizan referencias de generación.

El catálogo contiene IDs reales asignados tras crear recursos. Ejemplo de forma, con valores ilustrativos:

```yaml
project: mi-proyecto
environment: dev
destination: aws
resources:
  files:
    bucket: BUCKET_PROPIO
  database:
    table: TABLA_PROPIA
  secrets:
    application: NOMBRE_O_ARN_SECRETS_MANAGER
  auth:
    issuer: https://cognito-idp.eu-west-1.amazonaws.com/POOL_ID
    clientId: CLIENT_ID
```

Solo AWS admite catálogo. Se entrega mediante archivo YAML/JSON, JSON en variable o la opción explícita `catalog` del cargador. La prioridad es opción explícita → JSON en variable → archivo. Local y Dinahosting rechazan esas entradas antes de leer el archivo o interpretar el JSON; sus proveedores se configuran directamente mediante YAML y referencias a secretos. Se rechaza un catálogo de otro proyecto, entorno o destino. Una referencia ausente falla; el catálogo no selecciona proveedores ni sobrescribe YAML.

La carga de infraestructura resuelve solo `infrastructure` y los campos públicos necesarios para el dominio: plataforma/foundation no evalúan las referencias de servicios a recursos que aún no existen. Las referencias usadas por infraestructura deben estar disponibles al aprovisionar. La publicación lee los outputs de CloudFormation y pasa el catálogo real a Lambda.

## Aprovisionamiento y exposición pública

`infrastructure.aws` contiene `accountId`, `region`, `dns.zoneName`, `dns.hostedZoneId`, `repository.owner`, `repository.name`, `repository.connectionArn` opcional, `toolsVersion` y `cognitoCallbacks`. Cuenta/región deben coincidir entre dev/main. No almacenes secretos en esos campos; los valores iniciales de cuenta/zona/repositorio son marcadores de preparación.

`GET <apiBase>/config` expone proyecto, entorno, destino, basePath, apiBase, proveedor de identidad, `demoEnabled`, capacidades y configuración pública del producto si existe. No devuelve credenciales, rutas privadas ni catálogo. La UI obtiene el saludo y la sesión mediante sus rutas.

Tras compilar, `npm run config:check` valida el perfil seleccionado y muestra solo la proyección pública y los nombres de proveedores. Para preparar credenciales consulta [desarrollo local](desarrollo-local.md), [Dinahosting](dinahosting.md) o [AWS](aws.md).

## Puente LAN local

`runtime.lanHost` es opcional y exclusivo de Local/Node con host de loopback.
Selecciona una IPv4 privada de la interfaz para el puente TCP automático, en
el mismo puerto del runtime. Se conserva en el snapshot y no se proyecta al
frontend. El servidor crea y cierra el puente junto con la aplicación; si no
puede abrirlo, rechaza el arranque. Su origen exacto se admite para sesiones y
WebSocket sin modificar el callback OAuth. Consulta [acceso LAN](desarrollo-local.md#acceso-desde-la-lan).
