# Guía para agentes

Trabaja en este repositorio. El objetivo es una plantilla reutilizable que termine en un hello world funcional: identidad, comunicación frontend/backend, NoSQL, fichero y secreto. El producto no incorpora negocio de audio. Las decisiones ya aceptadas están en [arquitectura](docs/arquitectura.md).

## Ubicación rápida

1. Lee [README](README.md) y [estado](docs/estado.md) para saber cómo arrancar y qué falta verificar.
2. Consulta [arquitectura](docs/arquitectura.md) antes de cambiar contratos o añadir alcance.
3. Si el cambio afecta a perfiles o despliegue, lee [configuración](docs/configuracion.md) y solo la guía del destino afectado: [local](docs/desarrollo-local.md), [Dinahosting](docs/dinahosting.md) o [AWS](docs/aws.md).
4. Ve al código indicado abajo. Los manifiestos, el esquema y las pruebas son la fuente de verdad ejecutable; contrasta la documentación con ellos.
5. Para crear o mantener un fork, sigue [proyectos derivados](docs/forks.md): demo inicial y negocio en `product/`, API pública versionada y actualización de upstream con revisión y pruebas. Usa `npm run fork:init -- nombre`; no renombres los paquetes internos ni modifiques el núcleo para añadir negocio.

## Invariantes del proyecto

- Node/TypeScript en backend y herramientas frontend; Hono/Zod/OpenAPI y Lit/Vite. CDK TypeScript para infraestructura.
- Entornos `dev` y `main`: rama `main` → main; cualquier otra rama con nombre → dev al compilar en local/Dinahosting y guardados en el paquete; AWS fija la rama en su pipeline. Producción se llama `main`. No hay flujo de PR/previews. La selección explícita se conserva para CI/pruebas.
- `web-template-project` identifica los paquetes internos de la plantilla; el fork declara su identidad en `product/config/base.yaml`. Recursos, bases, pipelines y ECR propios por proyecto/entorno; cuenta/región AWS compartidas entre dev/main. Zona DNS y toolkit CDK son dependencias compartidas.
- Local y Dinahosting deben poder funcionar sin cuenta AWS: Google directo, disco, secretos cifrados y NeDB local o MySQL/MariaDB. Los proveedores de documentos implementados son `nedb`, `mysql` y `dynamodb`; Dinahosting selecciona `mysql` por defecto.
- Servicios seleccionables por YAML, sin fallback silencioso. Cambiar `provider` reemplaza su bloque completo.
- Base de datos y ficheros son opcionales con `provider: none`; no crean almacenamiento ni recursos/permisos AWS. Sin base de datos, `auth.provider` debe ser `none`: el login habilitado conserva sesiones y estado OAuth persistentes. Health usa `DISABLED` y el producto recibe `capabilities`.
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
