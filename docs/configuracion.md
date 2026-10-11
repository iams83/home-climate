# Configuración

El contrato ejecutable está en [packages/config/src/index.ts](../packages/config/src/index.ts). Los perfiles iniciales están en [config](../config/base.yaml).

## Selección y precedencia

Un proceso selecciona `WEB_TEMPLATE_ENVIRONMENT=dev|main` y `WEB_TEMPLATE_DESTINATION=local|dinahosting|aws`; los valores por defecto son `dev/local`. No se deduce el entorno de la rama Git. El pipeline AWS sí fija el entorno de su rama.

Orden de menor a mayor prioridad:

1. `config/base.yaml`, obligatorio.
2. `config/environments/<entorno>.yaml`, obligatorio.
3. `config/destinations/<destino>.yaml`, obligatorio.
4. `config/deployments/<entorno>/<destino>.yaml`, opcional.
5. YAML privado seleccionado con `WEB_TEMPLATE_PRIVATE_CONFIG`, opcional y sin búsqueda automática.

Los mapas se combinan; las listas y escalares se sustituyen. Si cambia `provider`, se reemplaza todo ese bloque: hay que aportar los campos del nuevo proveedor. Se resuelven referencias y se valida el resultado compuesto con un esquema estricto. Los campos desconocidos producen errores con ruta/código, sin imprimir su valor. CDK valida la parte de infraestructura por separado antes de disponer del catálogo.

Las opciones explícitas de `loadConfig/loadLayers` prevalecen sobre las variables de entorno; las pruebas las utilizan para aislar perfiles.

## Variables de proceso

No hay carga automática de `.env`. Define las variables en la terminal, Passenger o el mecanismo del despliegue.

| Variable                       | Función y valor por defecto                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `WEB_TEMPLATE_ROOT`            | Raíz donde se busca `config/`; el cargador usa cwd si no se define. `start.cjs` la fija al directorio del paquete |
| `WEB_TEMPLATE_ENVIRONMENT`     | `dev` por defecto; admite `dev/main`                                                                              |
| `WEB_TEMPLATE_DESTINATION`     | `local` por defecto; admite `local/dinahosting/aws`                                                               |
| `WEB_TEMPLATE_PRIVATE_DIR`     | Raíz privada; por defecto `<raíz>/.local/<entorno>/<destino>`                                                     |
| `WEB_TEMPLATE_PRIVATE_CONFIG`  | Archivo YAML privado explícito; no se lee solo por estar en la raíz privada                                       |
| `WEB_TEMPLATE_SECRETS_KEY`     | Clave del sobre cuando el proveedor file usa el `keyEnv` inicial                                                  |
| `WEB_TEMPLATE_NEW_SECRETS_KEY` | Nueva clave para la operación `secrets -- rekey`                                                                  |
| `WEB_TEMPLATE_RESOURCES`       | Catálogo JSON; prevalece sobre la variable de archivo                                                             |
| `WEB_TEMPLATE_RESOURCES_FILE`  | Ruta de catálogo YAML/JSON                                                                                        |
| `APP_REVISION`                 | Revisión del backend y metadatos del frontend durante el build; `development` si no se aporta                     |
| `WEB_TEMPLATE_RUN_MYSQL_TESTS` | `1` activa la integración MySQL/MariaDB externa con el perfil seleccionado; no es configuración del servidor      |

Usa rutas absolutas para raíz, directorio privado, archivo privado y catálogo. Las rutas relativas seleccionadas en variables se resuelven desde el cwd, no automáticamente desde `WEB_TEMPLATE_ROOT`. Para rutas privadas portables dentro del YAML utiliza `${paths.privateDir}`.

Selecciona el proyecto, `WEB_TEMPLATE_ENVIRONMENT` y `APP_REVISION` antes de compilar el frontend y conserva esa identidad al arrancar el backend. El HTML incorpora solo esos tres metadatos públicos; no incluye secretos ni el catálogo. Cambiar el entorno o la revisión después del build requiere recompilar el frontend. `npm run smoke -- URL` contrasta su identidad con hello/health; con `URL proyecto entorno revisión` exige además los valores esperados de la publicación.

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

`connectionSecret` y `clientSecret` son nombres lógicos de entradas del diccionario secreto. Ejemplos: `mysql.connection` y `google.clientSecret`. El login Google permite un clientId vacío en el perfil inicial para arrancar las rutas públicas; el flujo de login requiere completar el cliente y su secreto.

`mysql` selecciona el mismo adaptador para MySQL y MariaDB, con el conector `mariadb`. El secreto contiene una URI `mysql://USUARIO:CONTRASEÑA@HOST:3306/BASE` o `mariadb://...`; codifica usuario/contraseña como componentes URL. La base de la URI puede omitirse; si aparece, debe coincidir con `database` del YAML. El único parámetro URI admitido es `ssl=true|false`: `ssl=true` activa TLS con validación de certificado; sin parámetro no se activa TLS. El pool tiene límites de conexión (5 s), adquisición (10 s) y socket (10 s). Selecciona una base propia por proyecto/entorno y un servidor con InnoDB; consulta [desarrollo local](desarrollo-local.md) para permisos, limpieza y pruebas.

La configuración se valida al cargarla, pero algunas conexiones y secretos se abren al primer uso. `config:check` y health no demuestran que Google/MySQL/S3 estén operativos. No hay fallback silencioso entre proveedores.

El perfil local compuesto es:

```yaml
services:
  secrets:
    provider: file
    file: '${paths.privateDir}/secrets.enc.json'
    keyEnv: WEB_TEMPLATE_SECRETS_KEY
  files:
    provider: local
    directory: '${paths.privateDir}/files'
  database:
    provider: nedb
    file: '${paths.privateDir}/${project.name}-${environment}.db'
  auth:
    provider: google
    clientId: ''
    clientSecret: google.clientSecret
```

Dinahosting hereda `mysql` de base con nombre `${project.name}-${environment}` y secreto lógico `mysql.connection`. Sustituye `database` por el nombre real asignado por el hosting en el YAML privado. La cuenta concreta debe ofrecer una base independiente para cada proyecto/entorno. Mantén también directorios privados propios por proyecto. NeDB tiene un propietario por fichero y no se admite en Lambda. El destino AWS rechaza disco local como almacén persistente de ficheros.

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
