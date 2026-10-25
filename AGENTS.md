# Guía para agentes

Trabaja en este repositorio. El objetivo es una plantilla reutilizable que termine en un hello world funcional: identidad, comunicación frontend/backend, NoSQL, fichero y secreto. El producto no incorpora negocio de audio. Las decisiones ya aceptadas están en [arquitectura](docs/arquitectura.md).

Mantén el núcleo independiente del negocio de los forks. Cada producto documenta su entrada en `product/docs/README.md`. No añadas compatibilidad, alias o migradores para contratos retirados: adapta el producto junto al contrato vigente y documenta únicamente la regeneración necesaria, sin tocar datos privados.

## Ubicación rápida

**Para compilar y republicar en Local con la configuración guardada**, lee
directamente [Compilar y republicar en Local](#compilar-y-republicar-en-local)
y las secciones enlazadas del CLI. Este recorrido tiene prioridad sobre la
lectura general siguiente: consulta arquitectura, proveedores y configuración
solo si aparece un fallo o hay que cambiarlos. Empieza por `status` y `jobs`;
no hagas búsquedas generales del repositorio para localizar el despliegue.

1. Lee [README](README.md) y [estado](docs/estado.md) para saber cómo arrancar y qué falta verificar.
2. Consulta [arquitectura](docs/arquitectura.md) antes de cambiar contratos o añadir alcance.
3. Si el cambio afecta a perfiles o despliegue, lee [configuración](docs/configuracion.md) y solo la guía del destino afectado: [local](docs/desarrollo-local.md), [Dinahosting](docs/dinahosting.md) o [AWS](docs/aws.md).
4. Ve al código indicado abajo. Los manifiestos, el esquema y las pruebas son la fuente de verdad ejecutable; contrasta la documentación con ellos.
5. Para crear o mantener un fork, sigue [proyectos derivados](docs/forks.md): demo inicial y negocio en `product/`, API pública versionada y actualización de upstream con revisión y pruebas. Usa `npm run fork:init -- nombre`; no renombres los paquetes internos ni modifiques el núcleo para añadir negocio.

## Operar Deploy Assistant

Para configurar, desplegar o monitorizar desde un agente, usa el
[CLI de Deploy Assistant](utils/deploy-assistant/CLI.md) desde la raíz:
`npm --silent run deploy -- status` y `jobs` permiten retomar sin desbloquear.
Reutiliza el launcher existente; si no responde, sigue el arranque de esa guía.
Lee destino, rama, proceso y trabajo activo antes de escribir y conserva los IDs
y cursores para seguirlo. Una respuesta perdida o un reinicio no autorizan a
repetir una operación; consulta estado e historial primero.

El CLI puede recibir la contraseña por un canal privado heredado, stdin o prompt
sin eco; también un token creado en la web mediante `DEPLOY_ASSISTANT_TOKEN`,
`--token-env NOMBRE` o `--token-stdin`. Lee solo [token temporal del almacén](utils/deploy-assistant/CLI.md#token-temporal-del-almacén)
para elegir canal, resolver caducidad o revocar; el [índice del CLI](utils/deploy-assistant/CLI.md#lectura-según-la-tarea)
dirige al resto de operaciones. Solicita el token por una entrada privada y
deja que el CLI lo consuma internamente, sin reproducirlo. La caducidad limita nuevos
desbloqueos, no retira claves ya copiadas. Puede gestionar el almacén internamente
sin que el agente lea valores ni archivos privados. No pidas contraseñas en el
chat ni vuelques el entorno.
Si falta ese canal, deja al usuario ejecutar el paso privado en su terminal y
continúa el seguimiento por ID. Conserva las revisiones y confirmaciones del
plan: registra solo autorizaciones ya concedidas e intervenciones verificadas.
El CLI no publica AWS; sigue su checklist/pipeline.

### Compilar y republicar en Local

Ante una petición como «compila y republica en local», sigue el
[flujo autónomo Local](utils/deploy-assistant/CLI.md#actualización-local-desde-un-agente):
reutilizar o arrancar Deploy Assistant → solicitar un token CLI temporal →
actualizar, arrancar y comprobar la publicación mediante el CLI. La pregunta
por el token la hace el agente; no es un prompt automático del launcher.

Prepara el launcher y el canal de entrada antes de pedir el token; cualquier
reinicio necesario debe preceder a su creación. Prefiere cuatro horas y
conserva la credencial solo en memoria durante la sesión. Si ya tienes un token
vigente para ese launcher, reutilízalo sin pedirlo de nuevo. La entrega
explícita de un token por el usuario autoriza su uso en el CLI para esta tarea;
no lo reproduzcas en respuestas, argumentos, scripts, registros ni archivos.
Prefiere entrada privada sin eco. No solicites la contraseña maestra.

En Windows, sigue [acceso local y consola privada](utils/deploy-assistant/CLI.md#consola-privada-en-windows)
para preparar la entrada oculta sin improvisar un canal nuevo. Comprueba que
launcher y CLI se comunican desde el mismo contexto de ejecución; resuelve los
permisos de loopback antes de pedir el token. Abre la web del launcher al
principio para el seguimiento. Mantén un único ejecutor del plan: la web puede
mostrar su progreso sin lanzar otra actualización.

La petición autoriza detener el proceso local propio si está encendido,
compilar, generar el runtime, arrancar y ejecutar el smoke. Continúa sin pedir
confirmación por cada paso; conserva las comprobaciones de Git y sus revisiones
y consulta al usuario si aparece una decisión fuera del alcance autorizado.
No acredites la aceptación funcional manual con el resultado del smoke.

Si la instalación usa acceso LAN, comprueba también el puente y la URL desde
la IP local según [acceso LAN](docs/desarrollo-local.md#acceso-desde-la-lan).
Con `runtime.lanHost`, el servidor gestiona el puente y el smoke comprueba también
su URL LAN; retira el puente manual anterior desde su terminal antes del primer
arranque automático. Para runtimes anteriores, conserva el puente existente y
comprueba su escucha: un smoke solo en localhost no acredita el acceso LAN.

## Invariantes del proyecto

- Node/TypeScript en backend y herramientas frontend; Hono/Zod/OpenAPI y Lit/Vite. CDK TypeScript para infraestructura.
- Entornos `dev` y `main`: rama `main` → main; cualquier otra rama con nombre → dev al compilar en local/Dinahosting y guardados en el paquete; AWS fija la rama en su pipeline. Producción se llama `main`. No hay flujo de PR/previews. La selección explícita se conserva para CI/pruebas.
- `web-template-project` identifica los paquetes internos de la plantilla; el fork declara su identidad en `product/config/base.yaml`. Recursos, bases, pipelines y ECR propios por proyecto/entorno; cuenta/región AWS compartidas entre dev/main. Zona DNS y toolkit CDK son dependencias compartidas.
- Local y Dinahosting deben poder funcionar sin cuenta AWS: Google directo, disco, secretos cifrados y SQLite local o MySQL/MariaDB. Los proveedores de documentos implementados son `sqlite`, `mysql` y `dynamodb`; Dinahosting selecciona `mysql` por defecto.
- Servicios seleccionables por YAML, sin fallback silencioso. Cambiar `provider` reemplaza su bloque completo.
- Base de datos y ficheros son opcionales con `provider: none`; no crean almacenamiento ni recursos/permisos AWS. Sin base de datos, `auth.provider` debe ser `none`: el login habilitado conserva sesiones y estado OAuth persistentes. Health usa `DISABLED` y el producto recibe `capabilities`.
- El repositorio de documentos usa claves compuestas, consultas ordenadas y transacciones declarativas comunes a los tres proveedores.
- Identidad por `issuer + sub`; sesión en el repositorio de documentos (NoSQL o tabla InnoDB del proveedor `mysql`). Preserva caducidad, consumo atómico de estado OAuth, revisión condicional y comprobación de Origin/CSRF en escrituras.
- UI y API comparten origen. API en `/api` o `<basePath>/api`; errores API JSON y sin caché en CloudFront. Swagger y sus assets son la excepción HTML/estática explícita dentro de la API.
- Configuración versionada sin valores secretos; catálogo exclusivo de AWS, sin secretos y ligado a proyecto/entorno/destino. Local/Dinahosting configuran sus recursos por YAML. El frontend solo recibe la proyección pública.
- No añadas credenciales de prueba ni login ficticio a la aplicación. Las simulaciones pertenecen a las pruebas.

## Ficheros de secretos

- No leas ni descifres ningún fichero de secretos, dentro o fuera del repositorio. Esto incluye `secrets.enc.json` en cualquier ubicación, sus copias y temporales, ficheros `.env` con valores reales, claves privadas, credenciales y cualquier otro fichero que contenga secretos, independientemente de su nombre o extensión.
- Excluye `.local/`, los directorios privados externos y los ficheros de secretos de búsquedas recursivas y lecturas masivas. No abras un fichero sospechoso para comprobar si contiene secretos; trátalo como privado.
- No utilices herramientas, scripts, logs, volcados de variables de entorno ni procesos auxiliares para extraer, mostrar o incorporar esos secretos al contexto del agente. No copies sus valores al chat, documentación, código, pruebas o artefactos.
- Para configurar o verificar proveedores reales, trabaja con nombres lógicos, rutas y valores públicos; deja al usuario la introducción y gestión privada de los secretos. Si falta un secreto, indica cuál se necesita sin pedir que lo pegue en el chat.
- Puedes consultar y modificar el código de gestión de secretos, su documentación y ejemplos o simulaciones de pruebas sin secretos reales, como `secrets.ts`, `scripts/secrets.mjs` y `config/private.example.yaml`.
- La operación mediante el CLI de Deploy Assistant descrita arriba utiliza su interfaz prevista y mantiene el descifrado dentro del cliente; no permite leer archivos privados directamente ni extraer valores al contexto del agente.

## Mapa de código

| Cambio                                 | Entrada                                                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Composición Node/Passenger/Lambda      | [application.ts](apps/backend/src/application.ts), [server.ts](apps/backend/src/server.ts), [lambda.ts](apps/backend/src/lambda.ts)          |
| HTTP, cookies y seguridad              | [app.ts](apps/backend/src/app.ts), [extension-routes.ts](apps/backend/src/extension-routes.ts)                                               |
| API pública y aislamiento del producto | [extension-api](packages/extension-api/src/backend.ts), [product.ts](apps/backend/src/product.ts)                                            |
| Demo e inicialización del fork         | [demo](modules/demo/src/backend.ts), [product.mjs](scripts/product.mjs)                                                                      |
| OIDC y sesión                          | [oidc.ts](apps/backend/src/oidc.ts), [auth.test.mjs](tests/auth.test.mjs)                                                                    |
| Proveedores y documentos               | [runtime.ts](apps/backend/src/runtime.ts), [ports.ts](apps/backend/src/ports.ts); adaptadores `*-repository.ts`                              |
| Ficheros y secretos                    | [files.ts](apps/backend/src/files.ts), [secrets.ts](apps/backend/src/secrets.ts), [CLI](scripts/secrets.mjs)                                 |
| Host y UI de la demo                   | [host](apps/frontend/src/app.ts), [demo](modules/demo/src/frontend.ts), [browser-runtime.ts](apps/frontend/src/browser-runtime.ts)           |
| Contratos y YAML                       | [contracts](packages/contracts/src/index.ts), [config](packages/config/src/index.ts)                                                         |
| Paquetes y Swagger                     | [release.mjs](scripts/release.mjs), [swagger.ts](apps/backend/src/swagger.ts), [pruebas](tests/release/artifact.test.mjs)                    |
| CDK, IAM y hooks de producto           | [entry.ts](infra/src/entry.ts), [permissions.ts](infra/src/permissions.ts), [product.ts](infra/src/product.ts)                               |
| Pipeline AWS                           | [platform.ts](infra/src/platform.ts), [pipeline-build.mjs](scripts/pipeline-build.mjs)                                                       |
| Launcher: servidor y planes            | [server.mjs](utils/deploy-assistant/server.mjs), [plan-runner.ts](utils/deploy-assistant/plan-runner.ts)                                     |
| Launcher: CLI para agentes             | [guía](utils/deploy-assistant/CLI.md), [cli.mjs](utils/deploy-assistant/cli.mjs), [cli-client.mjs](utils/deploy-assistant/cli-client.mjs)    |
| Launcher: token temporal del almacén   | [cifrado](utils/deploy-assistant/unlock-token.mjs), [registro](utils/deploy-assistant/unlock-token-store.mjs)                                |
| Launcher: configuración y runtime      | [runtime-configuration.mjs](utils/deploy-assistant/runtime-configuration.mjs), [local-runtime.mjs](utils/deploy-assistant/local-runtime.mjs) |
| Launcher: publicación SFTP/Passenger   | [sftp-runtime.mjs](utils/deploy-assistant/sftp-runtime.mjs), [passenger-runtime.mjs](utils/deploy-assistant/passenger-runtime.mjs)           |
| Pruebas, actualización y smoke         | [test.mjs](scripts/test.mjs), [product-update.test.mjs](tests/product-update.test.mjs), [smoke.mjs](scripts/smoke.mjs)                       |

## Trabajo y verificación

Ejecuta desde la raíz del repositorio, con Node compatible y `npm ci`. Usa `npm run build` antes de `npm start`, `config:check` o la CLI de secretos. `npm run dev` no recompila TypeScript en cada cambio.

Elige las comprobaciones según el cambio:

- Aplicación/configuración/adaptadores: `npm test`.
- CDK/IAM/pipeline: `npm run test:infra` y `npm run aws:synth` para el entorno afectado.
- Entradas, dependencias, Swagger o empaquetado: `npm run test:release`.
- Cambio transversal o identidad/empaquetado: `npm run check` con `WEB_TEMPLATE_ENVIRONMENT=dev` y después `main`, manteniendo `APP_REVISION` durante cada build/prueba.
- Documentación: enlaces, ejemplos y comandos contrastados con el código; no hace falta ejecutar suites completas si no cambia comportamiento.

Las suites usan `scripts/test.mjs` y fallan si no encuentran pruebas; release exige sus dos archivos fuente de `tests/release/`. Selecciona proyecto y rama antes del build; CI/pruebas pueden fijar entorno y `APP_REVISION` explícitos. Conserva la identidad compilada al arrancar/publicar para que el smoke contraste frontend y backend.

La integración MySQL/MariaDB es optativa y usa una base real de prueba; sigue [desarrollo local](docs/desarrollo-local.md#mysql-y-mariadb-desde-local). El proveedor `mysql` implementa el mismo contrato sobre InnoDB; sus pruebas están en [mysql.test.mjs](tests/mysql.test.mjs) y [mysql.integration.test.mjs](tests/mysql.integration.test.mjs). No presentes síntesis, mocks OIDC/AWS o Passenger simulado como despliegues verificados. Para ejecutar el runtime con secretos reales, el usuario proporciona la clave mediante su terminal privada; no extraigas ni reveles esos valores al contexto del agente.

`.local/`, `.generated/`, `/release/`, `node_modules/` y `**/dist/` son salidas privadas/generadas: cambia las fuentes, no esos artefactos. `tests/release/` contiene pruebas versionadas. No incluyas datos o secretos en bundles. Las carpetas de referencia `audiogap` y `aws-template`, si están disponibles, sirven para consulta; este proyecto debe entenderse y funcionar sin ellas.

Actualiza la guía afectada cuando cambies un contrato y [estado](docs/estado.md) cuando obtengas evidencia nueva o resuelvas un pendiente. Estado conserva resultados y pendientes, no el historial de evaluaciones: ese historial pertenece a Git. No crees propuestas, informes o prompts de arranque que dupliquen las guías vigentes.
