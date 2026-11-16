# Desarrollo y proveedores locales

El perfil local selecciona SQLite embebida (`node:sqlite`), disco, fichero cifrado y Google directo. No necesita servidor de base de datos, cuenta AWS ni secretos de conexión a una base. El login sigue necesitando un cliente real Google o Cognito; el repositorio no incluye credenciales ni un login ficticio. Local también permite seleccionar MySQL/MariaDB, el proveedor predeterminado de Dinahosting. Consulta [configuración](configuracion.md) para las capas y variables y [estado](estado.md) para lo verificado.

## Arranque y desarrollo

Para operar desde un agente, utiliza el [CLI de Deploy Assistant](../utils/deploy-assistant/CLI.md): comparte API y planes con la web, recibe la contraseña por un canal privado y permite retomar trabajos por ID. Su guía incluye instalación/actualización Local, arranque y recuperación; la aceptación sigue el [checklist local](deployment/local.md).

Base de datos y ficheros pueden desactivarse con `provider: none`; sin base de datos hay que desactivar también auth. No se crean bases ni directorios de ficheros para esos servicios. Consulta [recursos opcionales](configuracion.md#recursos-opcionales) para el YAML y el comportamiento de health/demo. Los perfiles iniciales conservan todos los recursos.

Sigue el [inicio local del README](../README.md) desde la raíz, con Node 22.16 o superior. Prepara la configuración y los secretos antes de arrancar; saludo, health y Swagger son públicos una vez encendido el servidor. Para HMR de frontend, ejecuta `npm run dev:frontend` en otra terminal. Inicia OAuth desde la URL canónica del backend, por defecto `http://localhost:3000`, donde termina el retorno del proveedor.

Vite utiliza el montaje efectivo del runtime: si `app.publicUrl` termina en `/demo`, abre `http://localhost:5173/demo/`; su proxy atiende `/demo/api`. La compilación comprueba también `vite.config.ts` y utiliza únicamente la configuración pública del build.

El entorno se infiere de Git al compilar: `main` utiliza main y cualquier otra rama utiliza dev. No necesitas definir `WEB_TEMPLATE_ENVIRONMENT`; quita valores heredados para usar esa selección automática. Tras cambiar de rama, recompila. La variable explícita permanece para CI/pruebas. HEAD separado necesita una rama. No se carga `.env` de forma automática.

Sin `APP_REVISION`, el build captura SHA Git y `-dirty` cuando hay cambios no ignorados. El backend lee `.generated/REVISION` al arrancar y el frontend incorpora la misma revisión. Si defines `APP_REVISION`, debe coincidir con el valor compilado. `npm run smoke -- http://localhost:3000` contrasta esa identidad con la API, comprueba los recursos sin iniciar sesión y descarga los assets. Los estados individuales también se consultan en `<apiBase>/health`; no acreditan CRUD completo ni login real. Puedes exigir valores concretos con `npm run smoke -- URL proyecto entorno revisión`. El [checklist local](deployment/local.md) reúne los pasos de instalación y aceptación.

El [asistente](../utils/deploy-assistant/README.md#servidor-local) separa preparación y ejecución: prepara el sistema y espera el encendido manual desde el switch de la cabecera. Al confirmar el arranque, el plan continúa con **Comprobar la publicación** y **Aceptar el flujo funcional**. La cabecera también permite apagar o forzar un arranque sin preparación verificada.

## Acceso desde la LAN

Para que el servidor cree y cierre su puente TCP automáticamente, configura
la IPv4 privada de esta máquina en el montaje Local del entorno:

```yaml
runtime:
  lanHost: 192.168.0.17
```

Regenera el runtime y arranca la aplicación. El servidor mantiene su escucha
en loopback y abre la misma puerta en esa IP; también se aplica a `npm start`
con ese perfil. Al detener la aplicación se cierran el puente y sus conexiones,
incluidos los WebSocket. La opción es exclusiva de Local/Node con host de
loopback; admite IPv4 privadas de la interfaz (10/8, 172.16/12 o 192.168/16).
Si la IP no existe o el puerto está ocupado, el arranque falla y libera el
servidor de loopback; no adopta ni detiene procesos ajenos. Retira el puente
manual anterior desde su propia terminal antes del primer arranque automático.

Deploy Assistant publica `application.lanUrl` en su estado y registra esa URL
al arrancar. El smoke comprueba tanto localhost como la URL LAN configurada
desde el PC; la confirmación desde otro dispositivo acredita el recorrido de
red externo. La opción no configura el cortafuegos ni cambia el callback OAuth.
El origen exacto de `lanHost`, con el protocolo y puerto de `app.publicUrl`,
se permite para escrituras con sesión y handshakes WebSocket; siguen vigentes
la autenticación, la autorización y CSRF.

La API usa rutas relativas y el WebSocket usa el host y puerto del navegador. Si la página carga por IP pero el panel indica desconexión, el servidor puede estar rechazando su Origin por no coincidir con `app.publicUrl`.

Para permitir una IP concreta, añade a la capa Local del entorno o al YAML privado seleccionado:

```yaml
app:
  additionalOrigins:
    - http://192.168.0.1:3000
```

Sustituye la IP y el puerto por los utilizados en el navegador. Guarda/aplica la configuración en el launcher, genera un runtime nuevo y reinicia el servidor. Conserva la escucha de loopback del launcher y utiliza el puente LAN existente; esta opción no abre puertos. El acceso sigue requiriendo sesión, permisos y CSRF. Un cambio de IP requiere actualizar la lista y regenerar el runtime.

`additionalOrigins` no cambia el retorno del login: utiliza `app.publicUrl`. Las cookies pertenecen al host que las emitió. [Google exige HTTPS y un dominio para callbacks web fuera de loopback](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation); una IP LAN no sirve como callback. Para un login completo desde el móvil se necesita una URL HTTPS accesible desde él y su retorno autorizado en Google.

## Base propia por proyecto y entorno

El YAML local define `services.database.provider: sqlite` y `file: '${paths.privateDir}/${project.name}-${deployment.environment}.sqlite'`. Con los valores iniciales se crean, al primer acceso:

```text
.local/local/web-template-dev.sqlite
.local/local/web-template-main.sqlite
```

El nombre cambia al personalizar el fork. Cada proyecto/entorno tiene su base. La raíz privada y `files/` siguen compartiéndose entre ramas; los sobres del runtime pertenecen a una generación por entorno. Mantén los datos fuera de la raíz pública y del paquete; SQLite y los documentos JSON no están cifrados por el proveedor de secretos.

El adaptador usa `node:sqlite`, WAL, `synchronous=FULL`, espera de bloqueo de cinco segundos y una tabla `document_records_v2` con clave compuesta, JSON, revisión y caducidad. SQLite coordina las conexiones; las escrituras se confirman con `BEGIN IMMEDIATE`. El [contrato de documentos](arquitectura.md#identidad-sesión-y-datos) define consultas, transacciones, límites y reintentos. SQLite requiere disco persistente y no se admite en Lambda. La caducidad es lógica; para retirar físicamente documentos y recibos vencidos, ejecuta periódicamente lotes `DELETE FROM document_records_v2 WHERE rowid IN (SELECT rowid FROM document_records_v2 WHERE expires_at <= unixepoch() LIMIT 1000)` desde una herramienta de administración privada.

Para una copia sencilla consistente, detén la aplicación y conserva la base y sus archivos WAL/SHM si existen, separados del artefacto. Un fichero corrupto produce un error y no se reemplaza.

El launcher permite **Saltar paso**, con omisión registrada y sin acreditar preparación/verificación. La comprobación inicial de Git siempre se realiza: con cambios exige consentimiento también al saltarla. Las acciones posteriores conservan sus requisitos. Consulta [los controles del plan](../utils/deploy-assistant/README.md#procesos-y-consola).

## Configurar servicios

Local no utiliza catálogo de recursos: declara rutas e identificadores en las capas YAML. Retira `WEB_TEMPLATE_RESOURCES` y `WEB_TEMPLATE_RESOURCES_FILE` de un arranque manual heredado; el cargador los rechaza en este destino antes de leerlos.

El launcher es el flujo recomendado: genera el snapshot y el sobre selectivo y arranca con ambos. Como alternativa manual sin snapshot, crea el YAML privado, selecciona sus rutas, crea el sobre cifrado en la ubicación calculada y arranca desde esa misma terminal. Después de `npm ci` y `npm run build`, crea un directorio privado para configuración/datos, por ejemplo `.local/dev/local/manual/` (ignorado por Git), o uno externo como el del comando siguiente. Allí puedes guardar:

Ejemplo para dev; main utiliza su sufijo de base dentro del mismo directorio de datos. El launcher separa las generaciones por entorno.

```text
private.yaml
web-template-dev.sqlite
files/
```

La configuración privada solo se lee al seleccionarla explícitamente. Usa [private.example.yaml](../config/private.example.yaml) como punto de partida o este fragmento sin secretos:

```yaml
services:
  auth:
    provider: google
    clientId: ID_PUBLICO_DEL_CLIENTE_GOOGLE
    clientSecret: '${secret.local.google.clientSecret}'
```

Selecciona el archivo con rutas absolutas; estos ejemplos requieren **PowerShell 7 (`pwsh`)**, por la entrada oculta `-MaskInput`. Crea `private.yaml` en el directorio elegido antes de ejecutar `config:check`:

```powershell
Remove-Item Env:WEB_TEMPLATE_ENVIRONMENT -ErrorAction SilentlyContinue
$env:WEB_TEMPLATE_DESTINATION = 'local'
$env:WEB_TEMPLATE_PRIVATE_DIR = "C:\datos\web-template\local"
New-Item -ItemType Directory -Force -Path $env:WEB_TEMPLATE_PRIVATE_DIR | Out-Null
$env:WEB_TEMPLATE_PRIVATE_CONFIG = "$env:WEB_TEMPLATE_PRIVATE_DIR\private.yaml"
$entornoLocal = if ((git branch --show-current).Trim() -eq 'main') { 'main' } else { 'dev' }
$sobreLocal = ".local\$entornoLocal\local\secrets.enc.json"
$env:WEB_TEMPLATE_SECRETS_KEY = Read-Host 'Clave del sobre (mínimo 16 bytes)' -MaskInput
```

`services.secrets.file` no se declara en las capas Local: es de solo lectura y el arranque manual calcula `.local/<entorno>/local/secrets.enc.json`, independiente de `WEB_TEMPLATE_PRIVATE_DIR`. Para ejecutar una generación existente, selecciona su `runtime.yaml` mediante `WEB_TEMPLATE_RUNTIME_CONFIG` y utiliza la contraseña de esa generación. La clave no se guarda dentro del sobre ni en el YAML versionado. El proveedor usa la variable de entorno declarada en `keyEnv`.

## Gestionar el sobre cifrado

El [asistente](../utils/deploy-assistant/README.md#secretos-del-runtime) gestiona el almacén unificado y exporta generaciones mínimas para el servidor. La CLI siguiente es una alternativa manual: selecciona el sobre que quieres gestionar y su propia clave desde una terminal privada; no utilices la contraseña maestra para abrir una generación.

El JSON de entrada tiene claves lógicas planas:

```json
{
  "local.google.clientSecret": "SECRETO_PRIVADO_DEL_CLIENTE",
  "global.demo.signingKey": "CLAVE_PRIVADA_DE_LA_DEMOSTRACION"
}
```

Este ejemplo no se copia al repositorio. Entrega los valores por stdin a la herramienta desde tu gestor de secretos o una entrada interactiva privada; no los incluyas en argumentos del proceso ni en comandos que queden en el historial. Solo el comando explícito `reveal` imprime un valor.

Para crear el primer sobre con entrada oculta en PowerShell 7, después de seleccionar las variables anteriores:

```powershell
$entradas = @{
  'local.google.clientSecret' = Read-Host 'Secreto del cliente Google' -MaskInput
  'global.demo.signingKey' = Read-Host 'Clave HMAC de la demo' -MaskInput
}
try {
  $entradas | ConvertTo-Json -Compress | npm.cmd run secrets -- create $sobreLocal
} finally {
  Remove-Variable entradas -ErrorAction SilentlyContinue
}
```

Si el sobre ya existe, usa `update` en lugar de `create`; introduce solo las entradas que quieras añadir o sustituir. Para MySQL/MariaDB puedes entregar de la misma forma un diccionario con `'local.mysql.connection' = Read-Host 'URI privada de la base' -MaskInput`. No ejecutes los comandos de secretos desde un agente sobre ficheros reales.

```sh
npm run secrets -- create /ruta/privada/secrets.enc.json
npm run secrets -- update /ruta/privada/secrets.enc.json
npm run secrets -- rekey /ruta/privada/secrets.enc.json
npm run secrets -- list /ruta/privada/secrets.enc.json
npm run secrets -- reveal /ruta/privada/secrets.enc.json local.google.clientSecret
npm run secrets -- delete /ruta/privada/secrets.enc.json local.google.clientSecret
```

| Operación         | Entrada y efecto                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `create`          | Diccionario por stdin; falla si el fichero existe.                                                     |
| `update`          | Entradas por stdin; añade/sustituye sin borrar las demás.                                              |
| `rekey`           | Conserva entradas; cifra con `WEB_TEMPLATE_NEW_SECRETS_KEY`.                                           |
| `list`            | Nombres lógicos ordenados, sin valores.                                                                |
| `reveal <nombre>` | Valor explícito; solo en terminal privada sin logs/CI. `npm run --silent secrets` evita cabeceras npm. |
| `delete <nombre>` | Elimina la entrada; falla si no existe. No revoca la credencial en el proveedor.                       |

Todos requieren `WEB_TEMPLATE_SECRETS_KEY`. `list`, `reveal` y `delete` no reciben JSON por stdin. No ejecutar escrituras concurrentes sobre el mismo sobre. Las escrituras usan temporal y reemplazo: modo 0600/directorios 0700 en Linux; proteger con ACL en Windows.

Guardar una copia del sobre y su clave antes de rekey; perderla impide recuperar el contenido. Actualizar la clave del proceso y reiniciar tras cambiar credenciales: el cliente OIDC y los pools SQL las conservan aunque file relea el sobre. Cambiar secretos del maestro requiere generar otro runtime; no modifica los subconjuntos publicados.

Con el YAML y el sobre preparados, arranca desde **esa misma terminal**, para que Node herede las variables:

```powershell
npm.cmd run build
npm.cmd run config:check
npm.cmd start
```

`config:check` debe indicar el entorno/destino/proveedores elegidos. Cada terminal o proceso nuevo necesita volver a seleccionar rutas y clave; no se guardan automáticamente. Una vez detenido el servidor y terminada la gestión de secretos, elimina la clave de esa terminal con `Remove-Item Env:WEB_TEMPLATE_SECRETS_KEY`.

## Login y demostración

Registra en Google un cliente web con retorno exacto `http://localhost:3000/api/auth/callback`. Los valores públicos y privados del cliente se guardan por separado según el ejemplo anterior.

Para Cognito reemplaza el bloque auth en tu YAML privado:

```yaml
services:
  auth:
    provider: cognito
    issuer: https://cognito-idp.eu-west-1.amazonaws.com/POOL_DEV_REAL
    clientId: CLIENTE_PUBLICO_DEL_POOL_DEV
```

No necesita secreto de cliente en la configuración inicial porque CDK crea un cliente público que utiliza código y PKCE. Local debe apuntar al pool `dev`; el retorno local está incorporado en ese cliente CDK. El pool y su cliente deben existir: el perfil local no los descubre ni crea automáticamente. Para un dominio/subcarpeta distinto añade su retorno en `infrastructure.aws.cognitoCallbacks` y vuelve a desplegar la capa persistente.

Tras login la interfaz permite guardar un documento con control de revisión, escribir/leer/borrar un fichero por usuario y demostrar el uso de un secreto mediante HMAC. El panel «NoSQL · dato privado» utiliza el repositorio seleccionado, también cuando este es MySQL/MariaDB. Los datos se aíslan por emisor y sujeto. Cambiar de proveedor de identidad no migra los datos automáticamente.

Logout elimina la sesión de esta aplicación; el siguiente login puede aprovechar la sesión que siga abierta en Google/Cognito. El contrato de sesión y seguridad está en [arquitectura](arquitectura.md).

## Verificación

Abre `/api/docs` para Swagger UI y `/api/openapi.json` para el contrato. Ambos usan el mismo prefijo de subcarpeta que la aplicación. «Try it out» envía cookies de esta web; antes de una escritura consulta la sesión actual y añade CSRF. Inicia sesión desde la web o el enlace de Swagger; la documentación no sustituye el flujo Google/Cognito. CSS/JS se sirven localmente, sin CDN ni validador externo. La API mantiene sus permisos habituales.

`npm test` utiliza disco y SQLite reales en ficheros temporales; OIDC/AWS y el transporte MySQL se simulan. Comprueba protocolos, persistencia, concurrencia, caducidad y sesión tras reiniciar. Para verificar empaquetado o cambios transversales, usa los comandos de [README](../README.md) en dev y main. Los resultados y verificaciones externas pendientes están en [estado](estado.md).

## MySQL y MariaDB desde local

Selecciona `mysql` en tu YAML privado, conservando los demás servicios como Google:

```yaml
services:
  database:
    provider: mysql
    connectionSecret: '${secret.local.mysql.connection}'
    database: NOMBRE_REAL_DE_TU_BASE
    connectionLimit: 5
```

Añade `local.mysql.connection` al sobre con `update` desde tu terminal privada. Su formato es `mysql://USUARIO:CONTRASEÑA@HOST:3306/NOMBRE_REAL_DE_TU_BASE`; también admite el esquema `mariadb://`. Codifica los componentes usuario/contraseña como URL. Si incluyes la base en la URI, debe coincidir exactamente con el YAML. Para conexión TLS validada añade `?ssl=true`; confirma que el servidor lo ofrece. Sin ese parámetro, la conexión no activa TLS.

El adaptador usa SQL común para MySQL 8.0.16+ y MariaDB 10.6+, con InnoDB y páginas de al menos 16 KiB para su clave primaria de 2048 bytes. Esos son requisitos de implementación; las versiones y operaciones verificadas están en [estado](estado.md). Al primer acceso crea una tabla `document_records_v2` con dos claves binarias de hasta 1024 bytes cada una, texto JSON validado, revisión y caducidad Unix. Necesita permisos `CREATE`, `SELECT`, `INSERT`, `UPDATE` y `DELETE` sobre su base; no crea la base ni requiere permisos de administrador o eventos. Rechaza una tabla existente con motor distinto de InnoDB. Utiliza una base dedicada por proyecto/entorno. No migra automáticamente datos de otros proveedores ni de otros esquemas.

Las lecturas, consultas y consumo excluyen registros caducados, incluido `expiresAt:0`. Las transacciones usan aislamiento `SERIALIZABLE`, bloquean las claves en orden y guardan un recibo de idempotencia en la misma confirmación. Los bloqueos pueden reintentarse dos veces antes de commit tras confirmar rollback; si se pierde la respuesta de commit, el recibo confirma el resultado o se devuelve `DocumentCommitUnknownError`. La revisión es un entero seguro; las claves ASCII imprimibles distinguen mayúsculas y espacios. Consulta el [contrato común](arquitectura.md#identidad-sesión-y-datos).

La limpieza física de caducados requiere mantenimiento independiente; no hay un evento SQL ni un temporizador automático. Puedes programar lotes desde la herramienta de administración de la base:

```sql
DELETE FROM document_records_v2 WHERE expires_at <= UNIX_TIMESTAMP() LIMIT 1000;
```

Repite los lotes según el volumen; la tabla tiene un índice de caducidad. La validez de una sesión no depende de esa limpieza. Conserva copias de seguridad de la base y comprueba su restauración antes de publicar.

Con tu perfil local, sobre y clave seleccionados en la terminal, ejecuta:

```powershell
npm.cmd run build
npm.cmd run config:check
$env:WEB_TEMPLATE_RUN_MYSQL_TESTS = '1'
try {
  node --test tests/mysql.integration.test.mjs
} finally {
  Remove-Item Env:WEB_TEMPLATE_RUN_MYSQL_TESTS -ErrorAction SilentlyContinue
}
```

La prueba utiliza el perfil seleccionado, sin forzar Dinahosting. Usa una base de prueba propia: crea la tabla si falta, escribe registros con UUID y los elimina al terminar. Verifica caducidad, carreras de creación/actualización CAS entre dos pools, revisiones de escrituras concurrentes, consumo único, claves exactas y persistencia tras cerrar y reabrir conexiones. Si el servidor o el proceso se interrumpen, podrían quedar registros de prueba. También puedes activar la variable y ejecutar `npm test` para combinar la integración con las suites habituales. Sin la variable, la integración se omite; las simulaciones no verifican el servidor real.

Después de una integración correcta, arranca con `npm.cmd start` y prueba el flujo de Google, nota, fichero y HMAC. Cambiar la base requiere iniciar sesión de nuevo porque no se migran sesiones. Reinicia la aplicación cuando cambies credenciales.

## Problemas frecuentes

- Error de catálogo o referencia: revisa entorno/destino y las capas seleccionadas; `config:check` no necesita secretos cuando el perfil no los consulta.
- Login falla mientras hello funciona: comprueba clientId, secreto/clave del sobre, issuer y retorno exacto autorizado.
- SQLite ocupada: una escritura supera la espera de bloqueo; revisa las transacciones y los procesos que comparten la base.
- Error de permisos o rename en Windows: comprueba ACL y restricciones del entorno de ejecución. No cambies de proveedor para ocultar el fallo.
- Escritura 403 desde Swagger: inicia sesión en la web del mismo origen y revisa URL canónica y montaje. Swagger obtiene CSRF al ejecutar la escritura.

## Acceso desde la LAN

Para que el servidor cree y cierre su puente TCP automáticamente, configura
la IPv4 privada de esta máquina en el montaje Local del entorno:

```yaml
runtime:
  lanHost: 192.168.0.17
```

Regenera el runtime y arranca la aplicación. El servidor mantiene su escucha
en loopback y abre la misma puerta en esa IP; también se aplica a `npm start`
con ese perfil. Al detener la aplicación se cierran el puente y sus conexiones,
incluidos los WebSocket. La opción es exclusiva de Local/Node con host de
loopback; admite IPv4 privadas de la interfaz (10/8, 172.16/12 o 192.168/16).
Si la IP no existe o el puerto está ocupado, el arranque falla y libera el
servidor de loopback; no adopta ni detiene procesos ajenos. Retira el puente
manual anterior desde su propia terminal antes del primer arranque automático.

Deploy Assistant publica `application.lanUrl` en su estado y registra esa URL
al arrancar. El smoke comprueba tanto localhost como la URL LAN configurada
desde el PC; la confirmación desde otro dispositivo acredita el recorrido de
red externo. La opción no configura el cortafuegos ni cambia el callback OAuth.
El origen exacto de `lanHost`, con el protocolo y puerto de `app.publicUrl`,
se permite para escrituras con sesión y handshakes WebSocket; siguen vigentes
la autenticación, la autorización y CSRF.

El callback de Google conserva la URL canónica. Un acceso HTTP por IP no habilita un nuevo login OAuth desde esa IP.
