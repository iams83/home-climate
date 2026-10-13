# Configuración

El contrato ejecutable está en [packages/config/src/index.ts](../packages/config/src/index.ts). Los perfiles iniciales están en [config](../config/base.yaml).

## Selección y precedencia

El destino predeterminado es `local`; selecciona `WEB_TEMPLATE_DESTINATION=local|dinahosting|aws` cuando corresponda. En local/Dinahosting el build infiere `main` de la rama `main` y `dev` de cualquier otra rama con nombre. HEAD separado requiere seleccionar una rama. Guarda el entorno en `.generated/ENVIRONMENT` y `ENVIRONMENT` del paquete; Passenger lo carga sin Git. Si el entorno del checkout contradice el del build, recompila. La selección explícita sigue disponible para CI/pruebas.

`WEB_TEMPLATE_ENVIRONMENT=dev|main` permite seleccionar el entorno en CI/pruebas y fuentes sin Git; el pipeline AWS la fija a su rama. Si se define al arrancar un paquete, debe coincidir con `ENVIRONMENT`.

Orden de menor a mayor prioridad:

1. `config/base.yaml`, obligatorio.
2. `config/environments/<entorno>.yaml`, obligatorio.
3. `config/destinations/<destino>.yaml`, obligatorio.
4. `config/deployments/<entorno>/<destino>.yaml`, opcional y exclusivo del despliegue.
5. YAML privado seleccionado con `WEB_TEMPLATE_PRIVATE_CONFIG`, opcional y sin búsqueda automática.

Cada nivel contiene lo que conoce su ámbito:

| Fichero                                       | Contenido inicial                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/base.yaml`                            | Versión de esquema, proyecto, ruta API y montaje raíz predeterminado.                                                                                  |
| `config/environments/{dev,main}.yaml`         | Política de sesión independiente del destino; ambos conservan ocho horas.                                                                              |
| `config/destinations/local.yaml`              | Node, NeDB, disco, sobre cifrado y Google; parámetros completos.                                                                                       |
| `config/destinations/dinahosting.yaml`        | Passenger, MySQL/MariaDB, disco, sobre cifrado y Google; base parametrizada por proyecto/entorno.                                                      |
| `config/destinations/aws.yaml`                | Lambda, DynamoDB, S3, Secrets Manager y Cognito; referencias al catálogo, cuenta/región, zona, repositorio y herramientas comunes.                     |
| `config/deployments/<entorno>/<destino>.yaml` | URL y montaje de cada instalación; retornos adicionales Cognito en AWS. Las seis combinaciones están incluidas.                                        |
| YAML privado seleccionado                     | Particularidades de la instalación: ID OAuth público, base asignada, URL/montaje o rutas reales. Los valores secretos pertenecen al sobre del runtime. |

Los montajes Dinahosting dev/main están preparados para esta instalación; confirma sus rutas según [la guía del destino](dinahosting.md). AWS conserva marcadores públicos pendientes de personalizar y obtiene los identificadores reales del catálogo. Local utiliza la misma URL en ambas ramas porque ejecuta el checkout actual. El montaje es opcional si otra capa proporciona la URL; una mezcla sin URL válida falla.

Los mapas se combinan; las listas y escalares se sustituyen. Si cambia `provider`, se reemplaza todo ese bloque: hay que aportar los campos del nuevo proveedor. Se resuelven referencias y se valida el resultado compuesto con un esquema estricto. Los campos desconocidos producen errores con ruta/código, sin imprimir su valor. CDK valida la parte de infraestructura por separado antes de disponer del catálogo.

El [asistente](../utils/deploy-assistant/README.md#configuración-yaml) edita estas capas y valida borradores con el mismo cargador del servicio. La mezcla es de solo lectura. En Dinahosting, las capas versionadas son locales y el YAML privado/catálogo seleccionados se transfieren por SFTP; en Local/AWS todos son locales. La vista AWS sin catálogo es explícitamente tentativa, solo en memoria.

El [editor](../utils/deploy-assistant/README.md#configuración-yaml) permite previsualizar sin montaje y resolver secretos en el navegador. La vista parcial no acredita ejecución: guardar o generar runtime siempre valida todas las capas.

La compilación usa `loadBuildConfig`: solo las capas 1–3 y los datos públicos necesarios para identidad y base del frontend. No lee montaje, YAML privado ni snapshots de runtime, ni necesita secretos o catálogo AWS. El despliegue compone todas las capas. `runtimeSnapshot` conserva referencias y exporta únicamente esquema, proyecto, app, runtime, servicios y demo; excluye infraestructura y acceso de publicación. En ejecución, `WEB_TEMPLATE_RUNTIME_CONFIG` selecciona ese YAML efectivo en lugar de recomponer las capas.

Local/Dinahosting generan `runtime.yaml` con referencias y un subconjunto cifrado. La preparación exige resolver las variables de configuración y disponer de todas las entradas de secretos, sin valores vacíos; un cambio de configuración exige regenerar y un cambio del almacén no altera generaciones existentes. Rutas, claves, arranque y recuperación están en [Secretos del runtime](../utils/deploy-assistant/README.md#secretos-del-runtime); el [gestor](../utils/deploy-assistant/README.md#gestor-de-secretos-independiente) enumera referencias pendientes para introducirlas.

En AWS, el editor comprueba además las restricciones de despliegue compartidas con CDK: HTTPS en la raíz, dominio de proyecto/entorno, longitud de nombres y cuenta/región comunes a dev/main. No acredita permisos ni recursos reales.

El empaquetado copia exclusivamente `base.yaml`, los dos entornos y los tres destinos. Omite montajes, YAML privados, catálogos y cualquier entrada adicional; rechaza enlaces en las rutas permitidas. Docker aplica la misma selección. Mantén las capas públicas sin valores secretos.

CDK entrega a Lambda la configuración compuesta con referencias mediante `WEB_TEMPLATE_RUNTIME_CONFIGURATION`, junto al catálogo `WEB_TEMPLATE_RESOURCES`. La imagen no incluye montaje ni valores secretos. Un YAML privado seleccionado al ejecutar CDK participa en esa composición: sus valores de configuración llegan al entorno de Lambda, por lo que debe contener referencias, nunca contraseñas en plano. Secrets Manager resuelve los valores en ejecución. La publicación de subconjuntos desde el launcher a AWS sigue pendiente.

Ubicación y consumidores:

| Datos                                 | Ubicación                                                         | Consumidor                                            |
| ------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| Proveedores, URLs y rutas del runtime | YAML con referencias y catálogo                                   | Composición de despliegue y aplicación.               |
| Todos los secretos locales            | `.local/local/secrets.enc.json`, nombres elegidos por el usuario  | Fuente única del launcher para preparar generaciones. |
| Acceso de publicación                 | Bloque YAML `deployment`, con `${secret.*}` para sus credenciales | Launcher; se excluye del snapshot del servidor.       |
| Secretos publicados                   | Subconjunto cifrado por generación, o Secrets Manager             | Servidor en ejecución.                                |

El desbloqueo y la migración de perfiles anteriores están en la [guía del asistente](../utils/deploy-assistant/README.md#secretos-del-runtime). Las claves de apertura de generaciones se guardan cifradas en el almacén unificado; la contraseña de ese mismo almacén permanece en memoria, fuera de su contenido.

Las opciones explícitas de `loadConfig/loadLayers` prevalecen sobre las variables de entorno; las pruebas las utilizan para aislar perfiles.

## Variables de proceso

No hay carga automática de `.env`. Define las variables en la terminal, Passenger o el mecanismo del despliegue.

| Variable                             | Función y valor por defecto                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_TEMPLATE_ROOT`                  | Raíz donde se busca `config/`; el cargador usa cwd si no se define. `start.cjs` la fija al directorio del paquete                         |
| `WEB_TEMPLATE_ENVIRONMENT`           | Opcional para CI/pruebas; rama Git en local, archivo `ENVIRONMENT` en paquetes                                                            |
| `WEB_TEMPLATE_DESTINATION`           | `local` por defecto; admite `local/dinahosting/aws`                                                                                       |
| `WEB_TEMPLATE_PRIVATE_DIR`           | Raíz privada; por defecto `<raíz>/.local/local` para local; `<raíz>/.local/<entorno>/<destino>` para los demás destinos                   |
| `WEB_TEMPLATE_PRIVATE_CONFIG`        | Archivo YAML privado explícito; no se lee solo por estar en la raíz privada                                                               |
| `WEB_TEMPLATE_RUNTIME_CONFIG`        | Snapshot YAML de runtime; sustituye las capas y comprueba destino/entorno. Passenger lo selecciona al activar una generación.             |
| `WEB_TEMPLATE_RUNTIME_CONFIGURATION` | Snapshot JSON equivalente, suministrado a Lambda por CDK.                                                                                 |
| `WEB_TEMPLATE_UNIFIED_SECRETS_FILE`  | Compatibilidad para seleccionar el sobre central con `file`; el launcher no la entrega al servidor cuando usa una generación.             |
| `WEB_TEMPLATE_SECRETS_KEY`           | Clave del sobre cuando el proveedor file usa el `keyEnv` inicial                                                                          |
| `WEB_TEMPLATE_NEW_SECRETS_KEY`       | Nueva clave para la operación `secrets -- rekey`                                                                                          |
| `WEB_TEMPLATE_RESOURCES`             | Catálogo JSON; prevalece sobre la variable de archivo                                                                                     |
| `WEB_TEMPLATE_RESOURCES_FILE`        | Ruta de catálogo YAML/JSON                                                                                                                |
| `APP_REVISION`                       | Revisión explícita para CI/pruebas; sin ella el build captura SHA Git y `-dirty`. El runtime valida que coincida con la revisión guardada |
| `WEB_TEMPLATE_RUN_MYSQL_TESTS`       | `1` activa la integración MySQL/MariaDB externa con el perfil seleccionado; no es configuración del servidor                              |

Usa rutas absolutas para raíz, directorio privado, archivo privado y catálogo. Las rutas relativas seleccionadas en variables se resuelven desde el cwd, no automáticamente desde `WEB_TEMPLATE_ROOT`. Para rutas privadas portables dentro del YAML utiliza `${paths.privateDir}`. En local esa raíz, el sobre cifrado y `files/` se comparten entre ramas; las bases NeDB conservan nombres distintos por entorno. Una ruta privada explícita sigue prevaleciendo sobre el valor por defecto.

`services.files.directory` del proveedor `local` admite rutas relativas y absolutas. Las relativas se resuelven desde `rootDir` (`WEB_TEMPLATE_ROOT`, fijado por `start.cjs` a la raíz de la aplicación), no desde el cwd ni desde el directorio del YAML privado. Por ejemplo, `../private/${environment}/files` coloca los ficheros en un directorio hermano; `/home/USUARIO/private/dev/files` en Linux o `C:/datos/proyecto/dev/files` en Windows son rutas absolutas. Un directorio absoluto compartido por dos instalaciones comparte también sus ficheros: configura uno distinto por entorno y mantén los datos fuera del paquete/público.

El build conserva entorno/revisión para frontend y backend; cambiarlos exige recompilar. El HTML solo incorpora identidad pública, sin secretos ni catálogo. Consulta el [contrato de revisión y smoke](deployment/README.md#revisión-que-se-publica) para selección Git, CI y paquetes sin Git.

Las variables específicas de CDK/publicación, como `WEB_TEMPLATE_BUILD_ARTIFACT`, se explican en [AWS](aws.md). Región/credenciales de los SDK AWS proceden de la cadena estándar de AWS. `infrastructure.aws.region` configura el aprovisionamiento, pero no configura por sí sola los clientes SDK de un proceso local/Dinahosting.

## Campos comunes

```yaml
schemaVersion: 1
project:
  name: web-template-project
app:
  publicUrl: http://localhost:3000
  basePath: /
  apiPath: /api
  sessionSeconds: 28800
runtime:
  mode: node
  host: 127.0.0.1
  port: 3000
```

Este fragmento muestra los campos comunes; un perfil completo también necesita `services`. El nombre comienza por letra minúscula y admite letras, números y guiones separadores, hasta 32 caracteres. Para AWS con dev/main usa **hasta 27**: el prefijo proyecto-entorno no puede superar 32.

`publicUrl` incluye exactamente `basePath`, sin credenciales, consulta ni fragmento. HTTP solo se admite para localhost, 127.0.0.1 y [::1]. Un montaje `/demo` implica URL `https://dominio/demo` y API `/demo/api`; `apiPath` es siempre `/api`. CDK exige HTTPS, dominio esperado y montaje en raíz para AWS.

`runtime.mode` admite node, passenger y lambda. Host/puerto son los del servidor Node; Passenger utiliza su socket cuando el proceso está bajo Passenger. `sessionSeconds` admite de 60 a 86400 segundos.

## Proveedores

| Bloque en services | provider              | Campos obligatorios                                                              |
| ------------------ | --------------------- | -------------------------------------------------------------------------------- |
| secrets            | `file`                | `file`, `keyEnv`                                                                 |
| secrets            | `aws-secrets-manager` | `secretId`                                                                       |
| files              | `local`               | `directory`                                                                      |
| files              | `s3`                  | `bucket`                                                                         |
| database           | `nedb`                | `file`                                                                           |
| database           | `mysql`               | `connectionSecret`, `database`; `connectionLimit` opcional (1–20, por defecto 5) |
| database           | `dynamodb`            | `table`                                                                          |
| auth               | `google`              | `clientId`, `clientSecret`                                                       |
| auth               | `cognito`             | `issuer`, `clientId`                                                             |

Los campos de texto de los servicios, `demo.signingSecret` y el bloque `deployment` admiten `${secret.nombre}`, completa o dentro de otros strings. El usuario elige los nombres: no existe un espacio obligatorio por destino. `services.secrets` y los selectores `provider` no admiten estas referencias, porque permiten abrir el proveedor. Los campos numéricos siguen siendo numéricos; los valores públicos de app/proyecto no admiten secretos.

Node y Lambda resuelven los parámetros de servicios en memoria al arrancar. `auth.clientSecret`, `database.connectionSecret` y la firma de la demo se consultan al consumirlos, conservando compatibilidad con nombres lógicos antiguos. `demo.signingSecret` tiene el valor predeterminado `${secret.demo.signingKey}`. El snapshot convierte esos nombres antiguos a referencias para recoger todas sus dependencias. La proyección pública no incorpora valores. El login Google permite clientId vacío en el perfil inicial; requiere completarlo y disponer de su secreto para autenticar.

```yaml
services:
  auth:
    provider: google
    clientId: CLIENT_ID_PUBLICO
    clientSecret: ${secret.google.clientSecret}
```

El acceso SFTP se configura en montaje u otra capa de despliegue:

```yaml
deployment:
  provider: sftp_copy
  url: sftp://${secret.deployment.sftp.user}@example.invalid:22/home/usuario/app
  password: ${secret.deployment.sftp.password}
  fingerprint: SHA256:HUELLA_VERIFICADA
```

La contraseña separada se codifica como componente URL antes de conectar. Si interpolas credenciales dentro de `url`, guarda sus componentes con percent-encoding. Estos secretos se usan para publicar y no se incluyen en el sobre remoto salvo que un campo del runtime también los referencie.

`mysql` selecciona el mismo adaptador para MySQL y MariaDB, con el conector `mariadb`. El secreto contiene una URI `mysql://USUARIO:CONTRASEÑA@HOST:3306/BASE` o `mariadb://...`; codifica usuario/contraseña como componentes URL. La base de la URI puede omitirse; si aparece, debe coincidir con `database` del YAML. El único parámetro URI admitido es `ssl=true|false`: `ssl=true` activa TLS con validación de certificado; sin parámetro no se activa TLS. El pool tiene límites de conexión (5 s), adquisición (10 s) y socket (10 s). Selecciona una base propia por proyecto/entorno y un servidor con InnoDB; consulta [desarrollo local](desarrollo-local.md) para permisos, limpieza y pruebas.

La configuración se valida al cargarla, pero algunas conexiones y secretos se abren al primer uso. `config:check` y health no demuestran que Google/MySQL/S3 estén operativos. No hay fallback silencioso entre proveedores.

Los bloques completos están en [local](../config/destinations/local.yaml), [Dinahosting](../config/destinations/dinahosting.yaml) y [AWS](../config/destinations/aws.yaml).

Dinahosting selecciona `mysql` en su capa de destino con nombre `${project.name}-${environment}` y secreto lógico `mysql.connection`. Sustituye `database` por el nombre real asignado por el hosting en el YAML privado. La cuenta concreta debe ofrecer una base independiente para cada proyecto/entorno. Mantén también directorios privados propios por proyecto. NeDB tiene un propietario por fichero y no se admite en Lambda. El destino AWS rechaza disco local como almacén persistente de ficheros.

## Referencias y catálogo

Solo se interpretan `${project.name}`, `${environment}`, `${paths.privateDir}` y `${resources.<ruta>}`. Sus valores deben ser cadenas. No se ejecutan expresiones ni expansiones arbitrarias de variables de entorno.

El catálogo contiene IDs reales asignados tras crear recursos. Ejemplo de forma, con valores ilustrativos:

```yaml
project: web-template-project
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

Se entrega mediante archivo YAML/JSON, JSON en variable o la opción explícita `catalog` del cargador. La prioridad es opción explícita → JSON en variable → archivo. Se rechaza un catálogo de otro proyecto, entorno o destino. Una referencia ausente falla; el catálogo no selecciona proveedores ni sobrescribe YAML.

La carga de infraestructura utiliza los campos sin resolver de `infrastructure`, de modo que plataforma/foundation no necesitan recursos que aún no existen. La publicación lee los outputs de CloudFormation y pasa el catálogo real a Lambda.

## Aprovisionamiento y exposición pública

`infrastructure.aws` contiene `accountId`, `region`, `dns.zoneName`, `dns.hostedZoneId`, `repository.owner`, `repository.name`, `repository.connectionArn` opcional, `toolsVersion` y `cognitoCallbacks`. Cuenta/región deben coincidir entre dev/main. No almacenes secretos en esos campos; los valores iniciales de cuenta/zona/repositorio son marcadores de preparación.

`GET <apiBase>/config` expone únicamente proyecto, entorno, destino, basePath, apiBase y proveedor de identidad. No devuelve credenciales, rutas privadas ni catálogo. La UI actual obtiene el saludo y la sesión mediante sus rutas; no necesita descargar toda la configuración.

Tras compilar, `npm run config:check` valida el perfil seleccionado y muestra solo la proyección pública y los nombres de proveedores. Para preparar credenciales consulta [desarrollo local](desarrollo-local.md), [Dinahosting](dinahosting.md) o [AWS](aws.md).
