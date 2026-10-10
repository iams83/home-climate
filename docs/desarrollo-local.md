# Desarrollo y proveedores locales

El perfil local selecciona NeDB embebida (`@seald-io/nedb`), disco, fichero cifrado y Google directo. No necesita servidor de base de datos, cuenta AWS ni secretos de conexión a una base. El login sigue necesitando un cliente real Google o Cognito; el repositorio no incluye credenciales ni un login ficticio. Dinahosting utiliza MongoDB y local puede seleccionarla también. Consulta [configuración](configuracion.md) para las capas y variables y [estado](estado.md) para lo verificado.

## Arranque y desarrollo

Desde la raíz, con Node 22.16 o superior:

```sh
npm ci
npm run build
npm start
```

Abre `http://localhost:3000`. El saludo, health y Swagger funcionan sin secretos. `npm run dev` hace una compilación inicial y observa el servidor compilado: recompila con `npm run build` tras editar TypeScript del backend. Para HMR de frontend, ejecuta `npm run dev:frontend` en otra terminal; Vite usa el puerto 5173 y proxy a la API. Inicia OAuth desde la URL canónica 3000, donde termina el retorno del proveedor.

Para seleccionar main, define `WEB_TEMPLATE_ENVIRONMENT=main` antes de construir/arrancar; estar en la rama main no lo selecciona automáticamente. No se carga `.env` de forma automática.

Si defines `APP_REVISION`, conserva el mismo valor durante build y arranque. El frontend incluye metadatos públicos de proyecto/entorno/revisión; `npm run smoke -- http://localhost:3000` contrasta esa identidad con la API y descarga los assets. Puedes exigir valores concretos con `npm run smoke -- URL proyecto entorno revisión`.

## Base propia por proyecto y entorno

El YAML local define `services.database.provider: nedb` y `file: '${paths.privateDir}/${project.name}-${environment}.db'`. Con la configuración inicial se crean, al primer acceso a datos:

```text
.local/dev/local/web-template-project-dev.db
.local/main/local/web-template-project-main.db
```

El nombre cambia al personalizar el fork. Las bases tienen nombres distintos, pero ficheros y secretos también requieren aislamiento: si externalizas la raíz privada, utiliza un directorio propio por proyecto/entorno/destino. Mantén estos datos fuera de la raíz pública y del paquete. NeDB almacena documentos en texto; el cifrado del proveedor de secretos solo protege `secrets.enc.json`.

La base se carga en memoria y persiste en disco. Está destinada a pequeños conjuntos de datos y un único proceso por fichero. Cada base tiene su propio bloqueo: otras bases pueden ejecutarse simultáneamente. Un segundo propietario del mismo fichero obtiene un error explícito. El bloqueo se renueva y puede recuperarse tras 30 segundos si el proceso muere; no borres manualmente su directorio `.lock` mientras esté en uso. Para varios procesos o más datos, selecciona MongoDB. No hay migración automática entre proveedores ni soporte NeDB en Lambda.

Las operaciones condicionales y el consumo se serializan, incluyendo sesiones y estados OAuth. La caducidad se comprueba en cada lectura; la limpieza TTL no concede validez a un registro caducado. NeDB compacta al abrir/cerrar el repositorio; no garantiza guardar las últimas escrituras ante un corte eléctrico. Para una copia consistente, detén la aplicación y conserva el fichero de base y los datos privados por separado del artefacto.

## Configurar servicios

Después de `npm ci` y `npm run build`, crea un directorio privado, por ejemplo `.local/dev/local/` (ignorado por Git). Allí puedes guardar:

```text
private.yaml
secrets.enc.json
web-template-project-dev.db
files/
```

La configuración privada solo se lee al seleccionarla explícitamente. Ejemplo sin secretos:

```yaml
services:
  auth:
    provider: google
    clientId: ID_PUBLICO_DEL_CLIENTE_GOOGLE
    clientSecret: google.clientSecret
```

Selecciona el archivo con rutas absolutas; este ejemplo utiliza PowerShell 7 para la entrada oculta:

```powershell
$env:WEB_TEMPLATE_PRIVATE_DIR = 'C:\datos\web-template-project\dev\local'
$env:WEB_TEMPLATE_PRIVATE_CONFIG = "$env:WEB_TEMPLATE_PRIVATE_DIR\private.yaml"
$env:WEB_TEMPLATE_SECRETS_KEY = Read-Host 'Clave del sobre (mínimo 16 bytes)' -MaskInput
```

La clave no se guarda dentro del sobre ni en el YAML versionado. El proveedor v1 usa una variable de entorno (`keyEnv`); no interpreta claves literales ni URI `file://...:clave`.

## Crear el sobre cifrado

El JSON de entrada tiene claves lógicas planas:

```json
{
  "google.clientSecret": "SECRETO_PRIVADO_DEL_CLIENTE",
  "demo.signingKey": "CLAVE_PRIVADA_DE_LA_DEMOSTRACION"
}
```

Este ejemplo no se copia al repositorio. Entrega los valores por stdin a la herramienta desde tu gestor de secretos o una entrada interactiva privada; no los incluyas en argumentos del proceso ni en comandos que queden en el historial. La herramienta no imprime valores.

```sh
npm run secrets -- create /ruta/privada/secrets.enc.json
npm run secrets -- update /ruta/privada/secrets.enc.json
npm run secrets -- rekey /ruta/privada/secrets.enc.json
```

`create` recibe el diccionario JSON por stdin y no sobrescribe un archivo existente. `update` recibe las entradas a añadir/sustituir. `rekey` conserva los valores y utiliza `WEB_TEMPLATE_NEW_SECRETS_KEY` como nueva clave. Conserva una copia protegida del sobre y la clave anterior hasta verificar el cambio; perder la clave impide recuperar el contenido.

El formato está versionado: AES-256-GCM, IV aleatorio de 12 bytes, etiqueta de autenticación y clave derivada con scrypt y sal aleatoria. Los cambios de sobre utilizan un archivo temporal y reemplazo. En Linux se crean archivos privados con modo `0600` y directorios `0700`; en Windows protege el directorio mediante sus ACL. El proveedor file lee el sobre en cada acceso, pero el cliente OIDC y la conexión MongoDB conservan su configuración: reinicia la aplicación si cambias sus credenciales. Tras rekey, actualiza también la variable de clave del proceso.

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

Tras login la interfaz permite guardar un texto NoSQL con control de revisión, escribir/leer/borrar un fichero por usuario y demostrar el uso de un secreto mediante HMAC. Los datos se aíslan por emisor y sujeto. Cambiar de proveedor de identidad no migra los datos automáticamente.

La sesión dura ocho horas por defecto, configurables mediante `app.sessionSeconds`. Se valida la caducidad en cada acceso; el TTL de la base solo limpia registros. La cookie es HttpOnly, SameSite=Lax, Secure en HTTPS y sin Domain. Logout elimina la sesión de esta aplicación; no cierra la sesión de Google ni la de Cognito. El siguiente login puede aprovechar esa sesión del proveedor.

## Verificación

Abre `/api/docs` para Swagger UI y `/api/openapi.json` para el contrato. Ambos usan el mismo prefijo de subcarpeta que la aplicación. «Try it out» envía cookies de esta web; antes de una escritura consulta la sesión actual y añade CSRF. Inicia sesión desde la web o el enlace de Swagger; la documentación no sustituye el flujo Google/Cognito. CSS/JS se sirven localmente, sin CDN ni validador externo. La API mantiene sus permisos habituales.

Las rutas públicas de saludo, health, configuración y documentación no buscan sesión ni conectan con NoSQL al recibir una cookie. La sesión y las operaciones privadas sí mantienen la comprobación explícita de sus proveedores. Las suites fallan si no encuentran pruebas; empaquetado exige los dos archivos fuente de `tests/release/`.

`npm test` prueba los contratos/protocolos sin servicios externos por defecto; sí utiliza disco y NeDB reales. Las pruebas OIDC intercambian respuestas firmadas con claves de prueba mediante un transporte simulado, incluyendo firma, emisor, audiencia, nonce, state y expiración. Esto no confirma la configuración de un cliente real.

Las pruebas usan NeDB real en ficheros temporales para persistencia, concurrencia, caducidad y sesión tras reiniciar. El proveedor de identidad de esa prueba es simulado; no confirma un login Google/Cognito real.

## MongoDB opcional en local y obligatorio en Dinahosting

Para usar MongoDB desde local, añade al YAML privado:

```yaml
services:
  database:
    provider: mongodb
    connectionSecret: mongodb.connection
    database: NOMBRE_REAL_DE_TU_BASE_DINAHOSTING
```

Añade `mongodb.connection` al diccionario cifrado con la URI privada. Cada proyecto y entorno debe tener su propia base; el nombre predeterminado es `${project.name}-${environment}`, pero debes sustituirlo por el nombre asignado en Dinahosting cuando corresponda.

Para probar la base MongoDB real de Dinahosting, selecciona ese archivo privado y el sobre de secretos de Dinahosting, y activa:

```powershell
$env:WEB_TEMPLATE_RUN_MONGODB_TESTS = '1'
npm test
```

La integración selecciona explícitamente el destino Dinahosting aunque el resto de pruebas use local. Se necesita una base de prueba que permita crear una colección e índice TTL. La prueba escribe y elimina únicamente registros de prueba con UUID, verifica persistencia entre clientes, actualización condicional y consumo atómico. No se monta MongoDB con Docker. Sin esa variable, la prueba queda omitida expresamente.

## Problemas frecuentes

- Error de catálogo o referencia: revisa entorno/destino y las capas seleccionadas; `config:check` no necesita secretos cuando el perfil no los consulta.
- Login falla mientras hello funciona: comprueba clientId, secreto/clave del sobre, issuer y retorno exacto autorizado.
- NeDB bloqueada: otro proceso utiliza ese fichero; detén el propietario o espera la recuperación del bloqueo tras su caída.
- Error de permisos o rename en Windows: comprueba ACL y restricciones del entorno de ejecución. No cambies de proveedor para ocultar el fallo.
- Escritura 403 desde Swagger: inicia sesión en la web del mismo origen y revisa URL canónica y montaje. Swagger obtiene CSRF al ejecutar la escritura.
