# Crear y mantener un proyecto derivado

El flujo es **crear el fork → probar la demo con los proveedores reales → reemplazar la demo por el negocio**. Todo el código y la configuración propios quedan en `product/`. La plantilla mantiene identidad, sesión, seguridad HTTP, proveedores, build y publicación.

## Crear el fork y probar la demo

Conserva el historial Git y trabaja desde la raíz de un clon, con Node compatible según el README:

```sh
npm ci
npm run fork:init -- mi-proyecto
npm install
npm ci --prefix utils/deploy-assistant
npm run check
```

Usa un nombre Unix de hasta **27 caracteres**, válido también para AWS. El inicializador crea `product/` una sola vez y rechaza sobrescribirlo. Mantiene los nombres de los paquetes internos y los archivos del núcleo; la identidad de la aplicación se declara en `product/config/base.yaml`. `npm install` enlaza los nuevos workspaces y actualiza el lockfile compartido. Revisa y guarda el resultado en un commit.

El fork recibe una copia editable de la demo, no una dependencia de ella: frontend, nota, fichero, HMAC y rutas HTTP pertenecen al producto. Las rutas funcionales están bajo `/api/product` o `<basePath>/api/product`. La demo incluye también un saludo público `/product/hello` y una consulta privada `/product/identity`.

Inicializar un producto selecciona su composición: el núcleo no activa otra demo en paralelo ni exige conservar sus secretos cuando sustituyes la inicial.

1. Configura los proveedores en `product/config/`, siguiendo [configuración](configuracion.md) y la guía de tu destino. Revisa cliente Google, cuenta/región/zona/repositorio AWS, URLs y rutas del hosting. Los marcadores de Dinahosting son ejemplos que debes sustituir antes de publicar.
2. Introduce los secretos en el almacén del destino por un canal privado. La demo usa el alias `signingKey`, cuya referencia inicial es `${secret.global.demo.signingKey}`. No incluyas valores secretos en código/YAML versionado ni los pegues en chats.
3. Sigue el [checklist del destino](deployment/README.md): login real, lectura/guardado de nota, conflicto de revisión, fichero, prueba HMAC, logout y persistencia tras reiniciar. Prueba también el eco WebSocket: escribe un mensaje, pulsa Enviar o Enter y comprueba la respuesta del servidor; desconecta/reconecta y cierra sesión. Comprueba health y smoke. Las suites simuladas no acreditan tus proveedores reales.
4. Registra la evidencia de tu instalación en `product/docs/`. Ese es el punto de partida antes de añadir negocio; la evidencia de web-template no valida automáticamente tu fork.

Local y Dinahosting pueden funcionar sin AWS. `dev` y `main` son los únicos entornos; producción se llama `main`. Datos y recursos deben pertenecer a tu proyecto y entorno. Para secretos, rutas privadas y funcionamiento del launcher, consulta [desarrollo local](desarrollo-local.md) y su [guía](../utils/deploy-assistant/README.md).

## Reemplazar la demo

Después de aceptar la demo, sustituye estos archivos según las necesidades del producto. Las carpetas `apps/`, `packages/`, `modules/`, `config/`, `infra/`, `scripts/`, `docker/` y `utils/` pertenecen al núcleo y se actualizan desde upstream.

| Ruta del fork                                                      | Para qué se modifica                                                                                                                                                                    |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `product/backend/src/index.ts`                                     | Entrada `createProductBackend`: registra tus rutas y conecta casos de uso con los puertos recibidos.                                                                                    |
| `product/backend/src/demo.ts`                                      | Implementación inicial de nota/fichero/HMAC. Sustitúyela por dominio, casos de uso y adaptadores propios; retira su import del punto de entrada cuando la elimines.                     |
| `product/frontend/src/index.ts`                                    | Entrada `mountProduct`: componente raíz, estado y composición del producto. Inicialmente contiene la UI de la demo.                                                                     |
| `product/frontend/src/app.html`, `app.css`, `external-template.ts` | Vista, estilos y helper de la demo. Puedes reemplazarlos por tus componentes Lit y assets.                                                                                              |
| `product/frontend/public/`                                         | Favicon, imágenes y otros archivos públicos copiados a la raíz del frontend. Nunca configuración privada ni secretos.                                                                   |
| `product/contracts/src/index.ts`                                   | Esquemas Zod y tipos compartidos por frontend/backend. No contiene secretos ni SDK de servidor.                                                                                         |
| `product/definition/index.cjs`                                     | Esquemas estrictos `publicSchema`/`serverSchema`, versión de configuración, alias de secretos y destinos admitidos. Es código declarativo sin disco, red o inicialización de servicios. |
| `product/config/base.yaml`                                         | `project.name`, configuración pública/del servidor y referencias de secretos del producto.                                                                                              |
| `product/config/environments/{dev,main}.yaml`                      | Políticas y valores que cambian por entorno.                                                                                                                                            |
| `product/config/destinations/{local,dinahosting,aws}.yaml`         | Proveedores y particularidades del destino; cambiar `provider` reemplaza su bloque completo.                                                                                            |
| `product/config/deployments/<entorno>/<destino>.yaml`              | URLs, montaje, rutas y acceso de publicación de cada instalación. No se incluye en el paquete.                                                                                          |
| `product/infra/src/index.ts`                                       | Hooks y permisos de recursos AWS adicionales, si hacen falta.                                                                                                                           |
| `product/tests/app/`, `infra/`, `release/`                         | Pruebas funcionales y de aceptación propias. Declara las suites utilizadas en `product/template.json`.                                                                                  |
| `product/docs/`                                                    | Reglas de negocio, operación, migraciones y aceptación del proyecto.                                                                                                                    |
| `product/*/package.json`, `product/tsconfig.json`                  | Dependencias y comprobación TypeScript del código propio. Instala las dependencias en el workspace que las utiliza.                                                                     |
| `product/template.json`                                            | API de plantilla requerida, revisión de origen, revisión incorporada y suites de pruebas. No contiene secretos.                                                                         |

Retira también el alias `signingKey` de la definición y su referencia del YAML cuando dejes de usar HMAC. No añadas reglas funcionales a los adaptadores de la plantilla ni modifiques las rutas técnicas de sesión, hello, health o Swagger. Mantén la cobertura de permisos, revisión y sesión de los nuevos casos de uso.

La identidad de un usuario procede de `issuer + subject` (`sub` OIDC). El backend recibe el principal validado; comprueba allí la propiedad y los permisos de cada recurso. El email y los identificadores enviados por el navegador no sustituyen esa autorización.

## Usar la API de backend

Para aceptar credenciales de aplicaciones además de sesiones, consulta [autenticación simultánea](autenticacion.md). Las rutas y los transportes deben admitirlas expresamente y autorizar los recursos del producto con `application.clientId` y sus permisos.

Importa exclusivamente la API pública, por ejemplo:

```ts
import { z } from 'zod';
import type { ProductBackend } from '@web-template-project/extension-api/backend';

export const createProductBackend: ProductBackend = ({ routes, documents }) => {
  routes.register(
    {
      method: 'get',
      path: '/profile',
      access: 'session',
      description: 'Perfil propio',
      output: z.object({ text: z.string() }),
    },
    async ({ principal }) => {
      const record = await documents.get<{ text: string }>({
        partition: 'profile',
        sort: principal!.ownerKey,
      });
      return { text: record?.value.text ?? '' };
    },
  );
};
```

Las rutas son relativas a `/product`. `access` es obligatorio: `session`, `apiKey`, `sessionOrApiKey` o `public`. Las escrituras con `access: 'public'` no requieren sesión ni CSRF, pero validan el `Origin` permitido cuando la petición incluye cabecera `Origin` de navegador. Las aplicaciones exigen declarar `apiKeyScopes`; la plantilla valida la credencial y el producto autoriza sus recursos. En escrituras de sesión se aplica Origin/CSRF. `input` declara el esquema JSON y `output` el de la respuesta 200; se validan y documentan en OpenAPI. No registres un router raíz ni sustituyas esos controles.

El cuerpo JSON tiene un límite predeterminado de 64 KiB. Las rutas que reciben
cargas mayores pueden declarar `maxBodySize` en bytes, hasta 32 MiB; el límite
se aplica solo a esa ruta. Mantén el valor lo bastante bajo para el uso previsto.

### Política de contenido del producto

Si una interfaz necesita cargar scripts o iframes externos, la definición de
`product/definition/index.cjs` puede declarar `contentSecurityPolicy` con las
listas opcionales `scriptSrc` y `frameSrc`. Cada entrada debe ser un origen
HTTPS exacto, sin rutas ni comodines. El servidor Node y CloudFront agregan esos
orígenes a sus directivas respectivas; las políticas predeterminadas se
conservan para el resto de destinos y productos. Declara solo los orígenes que
requiera el frontend y revisa sus implicaciones antes de añadirlos.

El contexto de arranque entrega documentos, ficheros, lector de secretos por alias, configuración, proyecto/entorno y `onDispose`. Los documentos y ficheros tienen prefijos propios de proyecto/entorno; el producto no obtiene el repositorio de sesiones ni su operación `close`. Los recursos propios deben registrar su cierre con `onDispose` al crearse. La fábrica admite inicialización asíncrona.

### Transportes: HTTP, SSE y WebSocket

La fábrica puede devolver `transports: ProductTransport[]`, importando el tipo desde la API pública de backend. Cada transporte declara `path: '/nombre'`, `authorize(identity)`, `fetch(request, identity)` y opcionalmente `websocket: { onConnect?, onMessage?, onDisconnect? }`. La plantilla lo limita a `<apiBase>/product/nombre`; solo permite WebSocket en `<apiBase>/product/nombre/ws`. Las rutas técnicas conservan sus controles. El producto debe documentar el protocolo propio y registrar su cierre con `onDispose`.

Cada transporte reserva su prefijo HTTP y sus rutas descendientes. Si una ruta declarada en `routes.register` puede quedar bajo ese prefijo, incluso mediante un parámetro, la aplicación rechaza el arranque con `PRODUCT_TRANSPORT_ROUTE_CONFLICT`.

El transporte recibe el principal validado de la sesión. HTTP conserva Origin/CSRF en escrituras y WebSocket exige Origin exacto en el handshake con sesión; el navegador envía la cookie HttpOnly. El núcleo Node revalida los SSE y WebSocket abiertos cada 15 segundos y los WebSocket también en cada mensaje. AWS requiere DynamoDB y una sesión web para WebSocket. Revalida y cierra una sesión revocada al recibir el siguiente mensaje. El manejador WS recibe la identidad y el emisor `sender.send(connectionId, data)`. Autoriza los recursos en `authorize`, limita las colas de mensajes y libera conexiones al salir. El cierre de Node cancela sus streams y sockets.

En Node, `onMessage` espera a que `onConnect` termine y se conserva un único mensaje pendiente por conexión. Si el alta falla, el servidor cierra esa conexión con código 1011. Al cerrar, `onDisconnect` se ejecuta una sola vez después de que termine el alta, también si fue parcial. Los fallos de ambos hooks producen diagnósticos genéricos.

`secretAlias` es opcional. Al declararlo, habilita además credenciales máquina `Authorization: Bearer …` desde clientes sin cabecera Origin, usando una referencia de `product.secrets`. `identity.machine` distingue ese acceso; el producto decide sus permisos. Las lecturas concurrentes del secreto comparten trabajo y su caché dura como máximo un segundo; un fallo del proveedor después de caducar no reutiliza el valor anterior.

`context.runtime` ofrece `rootDir`, `homeDir`, `apiBase`, `origin` y `destination`. Es contexto del backend, sin proyección al navegador. La demo registra su eco con auth habilitado en todos los destinos (en Local y Dinahosting mediante emulación Node y en AWS mediante API Gateway WebSocket API y Lambda). El protocolo de ejemplo está en [echo.ts](../modules/demo/src/echo.ts), que `fork:init` copia a `product/backend/src/echo.ts`. Devuelve texto únicamente al emisor, con límite de 4096 bytes, sin persistencia; su UI limita el campo a 1000 caracteres y un envío pendiente.

### Paquetes compartidos y aplicaciones locales

Puedes añadir paquetes propios bajo `product/` sin cambiar los nombres internos. Declara `"webTemplate": { "browser": true }` en el `package.json` de un paquete compartido que se use desde el navegador: la comprobación de fronteras rechazará sus imports de Node/servidor, igual que en `frontend` y `contracts`. Las fuentes públicas, manifiestos y assets de estos paquetes participan en la huella del servidor.

Para una aplicación independiente que solo se ejecuta en local, declara sus directorios raíz en `product/template.json`, por ejemplo `"localApplications": ["local-tool"]`. Cada directorio debe tener un manifiesto npm privado con sus propios workspaces y lockfile. El núcleo rechaza nombres reservados o rutas externas. Su código queda fuera de la comparación del núcleo, la huella y el paquete del servidor; instala, ejecuta y verifica esa aplicación desde su directorio. El negocio web sigue en `product/`.

`context.capabilities` indica si `database`, `files` y `auth` están habilitados; también llega a `mountProduct`. Registra y muestra solo las funciones que necesitan los recursos disponibles. Los puertos desactivados rechazan operaciones con `DATABASE_DISABLED` o `FILES_DISABLED`. Configura `provider: none` bajo `product/config/` según [recursos opcionales](configuracion.md#recursos-opcionales); no necesitas modificar el núcleo para una web sin persistencia. Sin base de datos, auth también debe ser `none`.

La API pública mayor 2 ofrece `DocumentStore` con claves `{partition, sort}`, consultas ordenadas con cursor y transacciones declarativas `put/delete/check`. El núcleo aplica el espacio del proyecto/entorno a todas las claves, consultas y recibos de idempotencia. El producto organiza sus entidades e índices mediante esas operaciones; no importa adaptadores internos. El [contrato de documentos](arquitectura.md#identidad-sesión-y-datos) define límites, revisiones, caducidad y reintentos.

Para desarrollar cambios genéricos del núcleo, selecciona explícitamente `WEB_TEMPLATE_CORE_DEVELOPMENT=1` al ejecutar build/check. Solo omite la comparación Git; conserva el análisis de imports y la frontera del producto. Tras revisar, verificar y guardar el núcleo en un commit, registra esa base en `product/template.json.acceptedRevision` mediante un commit de integración y vuelve al modo normal. La base puede revisarse primero en el historial de Argos, el único consumidor actual; las mejoras genéricas deben publicarse también en web-template. Ese campo nunca justifica añadir negocio al núcleo.

## Usar frontend y configuración

`mountProduct(context)` devuelve el elemento raíz de tu UI. `context.client` proporciona `request`, `state`, `subscribe`, `login` y `logout`. El cliente mantiene cookies de mismo origen y CSRF, y rechaza respuestas pendientes de una sesión anterior. Un 401 o logout cambia la generación de sesión y el host vuelve a montar el producto. Las cachés externas propias deben limpiarse al cambiar sesión.

En componentes Lit, declara los campos reactivos con `declare` e inicialízalos mediante asignaciones en el constructor, después de `super()`. Así no se ocultan los accesores de Lit al compilar con campos ES2022, incluso desde otro workspace. El host configura Zod sin JIT antes de cargar los contratos o el producto. La CSP mantiene `self` como origen base; para scripts o iframes externos, usa la declaración validada `contentSecurityPolicy` descrita arriba.

El frontend solo recibe configuración pública. Su estructura versionada es:

```yaml
product:
  configVersion: 1
  public:
    title: Mi proyecto
  server: {}
  secrets:
    signingKey: '${secret.global.demo.signingKey}'
```

La definición valida `public` y `server`; sus campos desconocidos deben rechazarse con esquemas estrictos. `secrets` contiene exactamente los alias declarados y referencias completas `${secret.nombre}`. El backend los lee mediante `secrets.get(alias)`. No se admiten referencias secretas en `public` o `server`, tampoco indirectamente mediante `${config.*}`.

Las capas del producto se intercalan después de las de plantilla en cada nivel. El launcher muestra ambas, valida los borradores, recoge los alias para el sobre selectivo y exporta la misma configuración que consume el runtime. La definición CJS permite validación síncrona y se recarga al editarla; no importes backend o infraestructura desde ella. Escribe esquemas sin efectos laterales ni acceso a variables privadas.

Elige los destinos que usará el fork mediante `destinations.<destino>.enable` en `product/config/base.yaml`. La definición CJS sigue declarando los destinos que soporta su código. [Destinos habilitados](configuracion.md#destinos-habilitados).

`npm run check:boundaries` rechaza imports del producto hacia archivos internos, imports de servidor desde frontend y modificaciones del núcleo respecto a la revisión incorporada. El código del producto es código de confianza; esta comprobación no es un sandbox.

## Actualizar web-template

Para auditar rápidamente qué ficheros de núcleo o infraestructura difieren entre `web-template` y un fork (o entre dos forks) sin acceder a `product/`, artefactos generados ni secretos, usa [template-diff](../utils/template-diff/README.md):

```sh
npm --silent run template:diff -- /ruta/a/web-template /ruta/a/fork --json
# Con patch unificado en áreas concretas:
npm --silent run template:diff -- /ruta/a/web-template /ruta/a/fork --only utils,tests --patch
```

1. Guarda el trabajo en commits y conserva el artefacto anterior y las copias privadas de datos del destino. Mantén `origin` apuntando al fork y añade una vez `upstream` con la URL del repositorio original.
2. Trae cambios y crea una rama auxiliar. Sustituye los marcadores por las revisiones completas de plantilla que vas a comparar/incorporar:

   ```sh
   git fetch --no-tags upstream
   git switch -c template-update/AAAA-MM-DD
   git diff SHA_ANTERIOR SHA_NUEVO -- apps packages modules config infra scripts docker utils
   git merge --no-ff --no-commit SHA_NUEVO
   ```

3. Resuelve los cambios del núcleo y los manifiestos. Si hay conflicto en `package-lock.json`, deja un JSON válido y ejecuta `npm install` para reconciliarlo con **todos** los workspaces, incluidos los del producto. Revisa el resultado; no descartes las dependencias funcionales del fork.
4. Actualiza `acceptedRevision` en `product/template.json` con el SHA del núcleo revisado e incorporado. `check:boundaries` comprueba que coincide con esa revisión, exceptuando el lockfile. Las correcciones genéricas deben incorporarse a upstream; el negocio permanece en `product/`. Guarda el merge y los metadatos en un commit.
5. Ejecuta `npm ci`, `npm ci --prefix utils/deploy-assistant` y `npm run check` en dev y main, manteniendo `APP_REVISION` durante cada ejecución. Comprueba también `aws:synth` si afecta a infraestructura y las pruebas del producto. Las suites declaradas vacías fallan.
6. Publica y acepta primero dev y después main con el [checklist](deployment/README.md), smoke y el flujo funcional propio. El launcher publica el checkout actual: no integra versiones de upstream. Una reversión de código no revierte datos; las migraciones propias necesitan recuperación independiente.

La actualización conserva el negocio de `product/` y adapta sus puntos de integración al contrato vigente. `product/template.json` declara explícitamente `mode: "product"` y `templateApi: 2`; el paquete genera su marcador `APPLICATION` con esos campos y la lista de destinos incluida en el artefacto. El manifiesto de Dinahosting usa esa lista para exigir las capas de destino que realmente forman parte del fork. La demo sin producto utiliza `mode: "demo"` solo en el marcador del paquete. Los cambios de API/configuración se aplican al producto; no se añaden adaptadores para contratos retirados en el núcleo. Un merge limpio no sustituye las pruebas ni la aceptación real.

No edites `.generated/`, `release/`, `dist/` o `node_modules/`: los builds generan las entradas seleccionadas del producto y los paquetes las transportan. El paquete incluye solo sus seis YAML públicos; montajes, configuración privada, código de pruebas y datos no se copian como runtime.
