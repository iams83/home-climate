# Sesión y API keys de aplicaciones

`services.auth` elige el login de personas (`google`, `cognito` o `none`). El servicio independiente `services.apiKeys` permite habilitar al mismo tiempo credenciales de aplicaciones en Local, Dinahosting y AWS. Su proveedor predeterminado es `none`. Las claves se verifican en el backend; no son API keys de planes de uso de API Gateway.

Con Google directo, cada intercambio de código lee el secreto del almacén que usa el runtime activo. Una instancia que conserva el discovery OIDC aplica también el secreto nuevo. En Local y Dinahosting, un cambio en el almacén central llega al runtime al publicar y activar su generación. Si el almacén activo falla durante el callback, la aplicación devuelve 503 y el usuario puede iniciar otro login.

Configura referencias, nunca valores, en la capa del entorno correspondiente (en un fork, `product/config/environments/dev.yaml` o `main.yaml`):

```yaml
services:
  apiKeys:
    provider: secrets
    clients:
      - id: integration
        secret: '${secret.integration.dev.apiKey}'
        scopes: [demo:echo]
        enabled: true
        # expiresAt: 1893456000 # Caducidad opcional, segundos Unix
```

Cada cliente tiene un ID único y un secreto aleatorio independiente de 32–256 caracteres base64url (por ejemplo 32 bytes aleatorios codificados en base64url). Guarda el secreto en el gestor privado del launcher o la CLI de secretos. La aplicación envía `X-API-Key: integration.<secreto>`. No uses URL, argumentos de proceso, código frontend ni almacenamiento del navegador para transportar la clave. Separa clientes y secretos entre dev/main. El launcher descubre estas referencias; las generaciones conservan solo los secretos requeridos por su configuración. Los clientes deshabilitados no requieren secreto.

El backend compara hashes con tiempo constante y comparte lecturas concurrentes del almacén, con una caché máxima de un segundo. Si falla el almacén al renovar, rechaza la petición. Cambiar el valor exige actualizar el almacén del runtime activo; si publicas generaciones, genera y publica la nueva generación. Cambiar clientes, permisos, `enabled` o caducidad exige regenerar/publicar el runtime y reiniciar el proceso. `expiresAt` se comprueba en cada autenticación. SSE/WS se revalidan cada 15 segundos; los manejadores WS también deben llamar a `identity.revalidate()` antes de procesar cada mensaje.

Las API keys no requieren base de datos. El login sí la necesita para sesiones y estado OAuth; sin base de datos conserva `auth.provider: none`. La configuración pública expone solo la capacidad `apiKeys`, sin IDs, permisos ni referencias.

## Rutas y transportes del producto

Las rutas existentes siguen siendo de sesión. Para aceptar aplicaciones declara `access: 'apiKey'` o `access: 'sessionOrApiKey'`, junto a `apiKeyScopes: ['demo:echo']`. Una lista vacía admite cualquier aplicación autenticada. El contexto recibe `application: { clientId, scopes }` para una clave o `principal` para una persona. El producto autoriza cada recurso usando esa identidad; una aplicación no hereda permisos de administrador.

Una clave explícita incorrecta nunca recurre a la cookie. Si llegan cookie y clave válida se usa solo la aplicación. Combinar `Authorization` con `X-API-Key` se rechaza. Las rutas técnicas y las rutas de sesión no admiten API keys. Las escrituras de sesión conservan Origin/CSRF; las autenticadas por cabecera explícita no necesitan CSRF. El Bearer opcional de transportes existentes permanece separado.

Los transportes Node optan por aplicaciones mediante `apiKeyScopes`; reciben `identity.application`. HTTP/SSE/WS comparten verificación y revocación. Los permisos por operación y dispositivo corresponden al producto. Lambda admite rutas HTTP de aplicaciones; los transportes WS conservan su límite de destino.

Un transporte puede implementar `authenticateApiKey(request)` para credenciales
persistentes propiedad del producto. Devuelve `ApplicationPrincipal` únicamente
tras verificarlas; `undefined` significa que no reconoce el espacio de nombres
y permite la verificación configurada. Un error explícito nunca activa fallback
ni una cookie. El núcleo conserva la comprobación de `apiKeyScopes` y el rechazo
de credenciales ambiguas; la revalidación usa el mismo verificador. El campo
opcional `expiresAt` de la identidad de aplicación expresa milisegundos Unix y
permite al producto cerrar sus conexiones al vencer. Las sesiones nuevas
registran `authenticatedAt` en milisegundos UTC y lo entregan al transporte para
operaciones que exijan autenticación reciente. Las sesiones anteriores sin esa
fecha deben volver a iniciar sesión para esas operaciones.

La gestión de tokens, persistencia y políticas pertenece al producto. Para desarrollar extensiones genéricas,
utiliza `WEB_TEMPLATE_CORE_DEVELOPMENT=1` durante su comprobación. Después de
revisarlas, verificarlas y guardarlas en un commit, registra esa base mediante
el [flujo de integración](forks.md#paquetes-compartidos-y-aplicaciones-locales).
La revisión aceptada no se adelanta a cambios pendientes ni evita su revisión.

La demo añade `POST <apiBase>/product/application-echo` con `{ "text": "Hola" }` y devuelve el mismo texto cuando se habilitan API keys. Requiere `demo:echo` o sesión. Su eco WebSocket acepta ese mismo permiso en Local/Dinahosting. Swagger muestra sesión **o** API key como alternativas y permite introducir la cabecera en Authorize, sin persistirla. La interfaz web sigue usando sesión.

## Comprobación de una instalación

Con una clave introducida privadamente, comprueba HTTP: clave válida, inválida, cliente deshabilitado, caducidad y permiso insuficiente; verifica también login y escrituras CSRF. Comprueba también los permisos específicos del producto. Que HTTP acepte la clave no demuestra que el proxy del hosting permita WebSocket: el handshake debe responder 101. Un 426 sigue requiriendo comprobar la configuración de Upgrade del destino.
