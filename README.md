# web-template

Plantilla Node/TypeScript con Hono, Lit/Vite y proveedores configurables de identidad, documentos, ficheros y secretos. La API 2 de documentos ofrece claves compuestas, consultas ordenadas y transacciones en SQLite local, MySQL/MariaDB y DynamoDB. Local y Dinahosting funcionan sin cuenta AWS; AWS utiliza CDK y CodePipeline. Requiere **Node >= 22.16**. Ejecuta los comandos desde la raíz; en PowerShell puedes usar `npm.cmd`.

**En un fork existente, empieza por `product/docs/README.md`** para conocer la aplicación y su aceptación. Este README y `docs/` describen el núcleo reutilizable. Para modificarlo, lee [AGENTS.md](AGENTS.md), [estado](docs/estado.md) y el contrato afectado de [arquitectura](docs/arquitectura.md).

La base de datos y los ficheros son opcionales: selecciona `provider: none` en su bloque de `services`. Una web sin base de datos debe desactivar también el login, que guarda allí sus sesiones. Consulta los [ejemplos de configuración](docs/configuracion.md#recursos-opcionales).

Puedes deshabilitar Local, Dinahosting o AWS para todo el proyecto mediante `destinations.<destino>.enable: false`. [Destinos habilitados](docs/configuracion.md#destinos-habilitados).

La demo incluye un [eco WebSocket](docs/forks.md#transportes-http-sse-y-websocket) con sesión. Escribe un mensaje, pulsa Enviar o Enter y comprueba la respuesta del servidor. Los proyectos derivados mantienen su guía propia en `product/docs/README.md`.

## Crear un proyecto desde un fork

El login Google/Cognito puede convivir con [API keys para aplicaciones](docs/autenticacion.md), con permisos por cliente y aceptación explícita en cada ruta.

Conserva el historial Git y elige un nombre Unix de hasta 27 caracteres:

```sh
npm ci
npm run fork:init -- mi-proyecto
npm install
```

El inicializador crea la demo completa en `product/`. **Pruébala con tus proveedores y después reemplázala por tu negocio.** La [guía de forks](docs/forks.md) identifica los archivos propios, la API pública y el procedimiento para actualizar desde web-template. Los paquetes internos conservan sus nombres.

## Inicio local

```sh
npm ci
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abre el [launcher](http://127.0.0.1:4317), crea o desbloquea el almacén de **Secretos**, configura **Local** y ejecuta **Primera instalación**. Enciende **Servidor local** cuando lo pida el plan y completa la comprobación y aceptación. El login necesita un cliente Google real con su retorno autorizado.

Con el servidor encendido: [web](http://localhost:3000), [health](http://localhost:3000/api/health) y [Swagger](http://localhost:3000/api/docs). El [checklist local](docs/deployment/local.md) explica la aceptación; [desarrollo local](docs/desarrollo-local.md) cubre terminal, HMR y proveedores.

## Documentación

| Tarea                                     | Guía                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| Saber qué está verificado y qué falta     | [Estado](docs/estado.md)                                                      |
| Crear, personalizar o actualizar un fork  | [Proyectos derivados](docs/forks.md)                                          |
| Cambiar código de la plantilla            | [AGENTS.md](AGENTS.md) y [arquitectura](docs/arquitectura.md)                 |
| Elegir capas, servicios y referencias     | [Configuración](docs/configuracion.md)                                        |
| Operar el editor, secretos y procesos     | [Launcher](utils/deploy-assistant/README.md)                                  |
| Operar despliegues desde agentes/terminal | [CLI del launcher](utils/deploy-assistant/CLI.md)                             |
| Autorizar al agente con un token temporal | [Token del almacén](utils/deploy-assistant/CLI.md#token-temporal-del-almacén) |
| Instalar, publicar, recuperar o retirar   | [Checklists por destino](docs/deployment/README.md)                           |

## Comandos habituales

| Comando                                          | Resultado                                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `npm run build`                                  | Compila y fija proyecto, entorno y revisión                                        |
| `npm run dev` / `npm run dev:frontend`           | Backend observado / Vite con HMR; TypeScript del backend exige recompilar          |
| `npm run check:boundaries`                       | Comprueba que el producto no modifica ni importa el núcleo                         |
| `npm test`                                       | Compila y prueba aplicación, proveedores y launcher                                |
| `npm run check`                                  | Comprueba frontera, TypeScript del launcher y suites de aplicación, CDK y paquetes |
| `npm run config:check`                           | Valida la configuración; requiere build                                            |
| `npm run release`                                | Genera los paquetes para los destinos habilitados                                  |
| `npm run aws:synth`                              | Sintetiza los cuatro stacks cuando AWS está habilitado                             |
| `npm run smoke -- URL proyecto entorno revisión` | Contrasta identidad, health y assets publicados                                    |

La rama `main` selecciona main y las demás seleccionan dev en Local/Dinahosting; AWS publica desde sus ramas dev/main. El [contrato de identidad](docs/deployment/README.md#revisión-que-se-publica) explica CI, revisiones y actualización. **Actualizar** en el launcher publica el checkout actual; incorporar versiones de web-template se hace mediante Git.
