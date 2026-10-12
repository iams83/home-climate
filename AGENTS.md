# Guía para agentes

Trabaja en este repositorio. El objetivo es una plantilla reutilizable que termine en un hello world funcional: identidad, comunicación frontend/backend, NoSQL, fichero y secreto. El producto no incorpora negocio de audio. Las decisiones ya aceptadas están en [arquitectura](docs/arquitectura.md).

## Ubicación rápida

1. Lee [README](README.md) y [estado](docs/estado.md) para saber cómo arrancar y qué falta verificar.
2. Consulta [arquitectura](docs/arquitectura.md) antes de cambiar contratos o añadir alcance.
3. Si el cambio afecta a perfiles o despliegue, lee [configuración](docs/configuracion.md) y solo la guía del destino afectado: [local](docs/desarrollo-local.md), [Dinahosting](docs/dinahosting.md) o [AWS](docs/aws.md).
4. Ve al código indicado abajo. Los manifiestos, el esquema y las pruebas son la fuente de verdad ejecutable; contrasta la documentación con ellos.

## Invariantes del proyecto

- Node/TypeScript en backend y herramientas frontend; Hono/Zod/OpenAPI y Lit/Vite. CDK TypeScript para infraestructura.
- Entornos `dev` y `main`: rama `main` → main; cualquier otra rama con nombre → dev al compilar en local/Dinahosting y guardados en el paquete; AWS fija la rama en su pipeline. Producción se llama `main`. No hay flujo de PR/previews. La selección explícita se conserva para CI/pruebas.
- El marcador del fork es `web-template-project`. Recursos, bases, pipelines y ECR propios por proyecto/entorno; cuenta/región AWS compartidas entre dev/main. Zona DNS y toolkit CDK son dependencias compartidas.
- Local y Dinahosting deben poder funcionar sin cuenta AWS: Google directo, disco, secretos cifrados y NeDB local o MySQL/MariaDB. Los proveedores de documentos implementados son `nedb`, `mysql` y `dynamodb`; Dinahosting selecciona `mysql` por defecto.
- Servicios seleccionables por YAML, sin fallback silencioso. Cambiar `provider` reemplaza su bloque completo.
- Identidad por `issuer + sub`; sesión en el repositorio de documentos (NoSQL o tabla InnoDB del proveedor `mysql`). Preserva caducidad, consumo atómico de estado OAuth, revisión condicional y comprobación de Origin/CSRF en escrituras.
- UI y API comparten origen. API en `/api` o `<basePath>/api`; errores API JSON y sin caché en CloudFront. Swagger y sus assets son la excepción HTML/estática explícita dentro de la API.
- Configuración versionada sin valores secretos; catálogo sin secretos y ligado a proyecto/entorno/destino. El frontend solo recibe la proyección pública.
- No añadas credenciales de prueba ni login ficticio a la aplicación. Las simulaciones pertenecen a las pruebas.

## Ficheros de secretos

- No leas ni descifres ningún fichero de secretos, dentro o fuera del repositorio. Esto incluye `secrets.enc.json` en cualquier ubicación, sus copias y temporales, ficheros `.env` con valores reales, claves privadas, credenciales y cualquier otro fichero que contenga secretos, independientemente de su nombre o extensión.
- Excluye `.local/`, los directorios privados externos y los ficheros de secretos de búsquedas recursivas y lecturas masivas. No abras un fichero sospechoso para comprobar si contiene secretos; trátalo como privado.
- No utilices herramientas, scripts, logs, volcados de variables de entorno ni procesos auxiliares para extraer, mostrar o incorporar esos secretos al contexto del agente. No copies sus valores al chat, documentación, código, pruebas o artefactos.
- Para configurar o verificar proveedores reales, trabaja con nombres lógicos, rutas y valores públicos; deja al usuario la introducción y gestión privada de los secretos. Si falta un secreto, indica cuál se necesita sin pedir que lo pegue en el chat.
- Puedes consultar y modificar el código de gestión de secretos, su documentación y ejemplos o simulaciones de pruebas sin secretos reales, como `secrets.ts`, `scripts/secrets.mjs` y `config/private.example.yaml`.

## Mapa de código

| Cambio                             | Punto de entrada                                                                                                                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rutas, middleware, cookies y demo  | [apps/backend/src/app.ts](apps/backend/src/app.ts)                                                                                                                                                                                                                                   |
| OIDC y sesión con Google/Cognito   | [oidc.ts](apps/backend/src/oidc.ts), [tests/auth.test.mjs](tests/auth.test.mjs), [tests/oidc.test.mjs](tests/oidc.test.mjs)                                                                                                                                                          |
| Puertos y selección de proveedores | [ports.ts](apps/backend/src/ports.ts), [runtime.ts](apps/backend/src/runtime.ts)                                                                                                                                                                                                     |
| Documentos DynamoDB/NeDB/MySQL     | [repository.ts](apps/backend/src/repository.ts), [nedb-repository.ts](apps/backend/src/nedb-repository.ts), [mysql-repository.ts](apps/backend/src/mysql-repository.ts)                                                                                                              |
| Disco/S3 y secretos                | [files.ts](apps/backend/src/files.ts), [secrets.ts](apps/backend/src/secrets.ts), [CLI de secretos](scripts/secrets.mjs)                                                                                                                                                             |
| UI y contratos compartidos         | [apps/frontend/src/app.ts](apps/frontend/src/app.ts), [packages/contracts/src/index.ts](packages/contracts/src/index.ts)                                                                                                                                                             |
| Capas YAML y validación            | [packages/config/src/index.ts](packages/config/src/index.ts), [config/base.yaml](config/base.yaml)                                                                                                                                                                                   |
| Node/Passenger y Lambda            | [server.ts](apps/backend/src/server.ts), [lambda.ts](apps/backend/src/lambda.ts), [start.cjs](start.cjs)                                                                                                                                                                             |
| Swagger y empaquetado              | [swagger.ts](apps/backend/src/swagger.ts), [scripts/swagger-assets.mjs](scripts/swagger-assets.mjs), [scripts/release.mjs](scripts/release.mjs)                                                                                                                                      |
| Stacks, nombres e IAM              | [infra/src/entry.ts](infra/src/entry.ts), [config.ts](infra/src/config.ts), [permissions.ts](infra/src/permissions.ts)                                                                                                                                                               |
| Pipeline y publicación AWS         | [infra/src/platform.ts](infra/src/platform.ts), [scripts/pipeline-build.mjs](scripts/pipeline-build.mjs), [scripts/aws.mjs](scripts/aws.mjs)                                                                                                                                         |
| Identidad del build y smoke        | [apps/frontend/vite.config.ts](apps/frontend/vite.config.ts), [scripts/smoke.mjs](scripts/smoke.mjs), [tests/smoke.test.mjs](tests/smoke.test.mjs)                                                                                                                                   |
| Ejecución de suites y artefactos   | [scripts/test.mjs](scripts/test.mjs), [tests/release/artifact.test.mjs](tests/release/artifact.test.mjs), [tests/release/lambda.test.mjs](tests/release/lambda.test.mjs)                                                                                                             |
| Asistente de despliegue            | [guía](utils/deploy-assistant/README.md), [server.mjs](utils/deploy-assistant/server.mjs), [deployment.ts](utils/deploy-assistant/deployment.ts), [runtime-configuration.mjs](utils/deploy-assistant/runtime-configuration.mjs), [sftp-uri.mjs](utils/deploy-assistant/sftp-uri.mjs) |
| Control del servidor local         | [local.ts](utils/deploy-assistant/local.ts), [local-runtime.mjs](utils/deploy-assistant/local-runtime.mjs), [application-worker.mjs](utils/deploy-assistant/application-worker.mjs), [pruebas](tests/deploy-assistant.test.mjs)                                                      |
| Caducidad común de documentos      | [repository-expiration.mjs](tests/repository-expiration.mjs), [aws-adapters.test.mjs](tests/aws-adapters.test.mjs), [nedb.test.mjs](tests/nedb.test.mjs), [mysql.test.mjs](tests/mysql.test.mjs)                                                                                     |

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
