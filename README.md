# web-template-project

Plantilla full stack Node/TypeScript para iniciar proyectos mediante un fork: backend Hono, frontend Lit/Vite y proveedores configurables para identidad, ficheros, documentos y secretos. El repositorio admite NeDB, DynamoDB y MySQL/MariaDB. Permite trabajar sin cuenta AWS en local y Dinahosting; incorpora infraestructura CDK y publicación por capas para AWS.

**Estado:** Instalación, actualización y desinstalación de Local y Dinahosting depuradas, probadas varias veces y funcionando correctamente, según confirmación del usuario. AWS con CDK/pipelines, sin publicación real aceptada y con proceso del launcher simulado salvo Git local. Consulta [evidencia y siguiente acción por destino](docs/estado.md).

## Documentación

Para ponerte al día: **README → [estado](docs/estado.md) → guía de tu tarea**. Para modificar código, continúa con [AGENTS.md](AGENTS.md) y solo el contrato afectado. Para publicar, entra por el [checklist del destino](docs/deployment/README.md).

| Documento                                             | Cuándo leerlo                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| [Estado](docs/estado.md)                              | Qué funciona, qué se ha probado y cuál es el siguiente trabajo      |
| [AGENTS.md](AGENTS.md)                                | Continuar el trabajo: invariantes, mapa de código y verificaciones  |
| [Arquitectura](docs/arquitectura.md)                  | Objetivo, decisiones aceptadas, contratos y alcance del hello world |
| [Configuración](docs/configuracion.md)                | YAML, variables de entorno, proveedores y catálogo de recursos      |
| [Asistente](utils/deploy-assistant/README.md)         | Configuración visual, servidor local, secretos y publicación SFTP   |
| [Checklists de despliegue](docs/deployment/README.md) | Instalación, actualización y aceptación en local, Dinahosting y AWS |
| [Desarrollo local](docs/desarrollo-local.md)          | Login, CLI de secretos, NeDB y pruebas MySQL/MariaDB                |
| [Dinahosting](docs/dinahosting.md)                    | Bundle Node/Passenger, configuración y comprobación del hosting     |
| [AWS](docs/aws.md)                                    | CDK, ECR, pipelines, requisitos de cuenta y recuperación            |

## Inicio local

Requiere Node **22.16 o superior**. Ejecuta los comandos desde la raíz del repositorio. En PowerShell puedes usar `npm.cmd` si la política de ejecución bloquea `npm.ps1`. Las versiones concretas de dependencias están en los manifiestos y `package-lock.json`.

```sh
npm ci
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abre el [launcher](http://127.0.0.1:4317), crea/desbloquea el almacén unificado y añade las referencias pendientes desde **Secretos**. Revisa **Local → Configuración**, ejecuta **Primera instalación** y enciende **Servidor local**. El launcher genera la configuración y el sobre cifrado usados por el servidor; no arranca sin desbloquear el almacén. Local utiliza NeDB y disco, sin cuenta AWS. El login requiere un cliente Google real con su retorno configurado.

Con el servidor encendido: [web](http://localhost:3000), [Swagger UI](http://localhost:3000/api/docs) y [OpenAPI](http://localhost:3000/api/openapi.json). Para arrancar por terminal, sigue [desarrollo local](docs/desarrollo-local.md#configurar-servicios).

`npm run dev` compila una vez y observa el servidor; después de editar TypeScript del backend hay que recompilar. `npm run dev:frontend` inicia Vite con HMR en el puerto 5173 y proxy a la API. Completa OAuth desde la URL canónica del backend, por defecto `http://localhost:3000`.

## Asistente de despliegue

La [guía del launcher](utils/deploy-assistant/README.md) describe el editor YAML, el almacén unificado `.local/local/secrets.enc.json`, las generaciones de runtime y la publicación SFTP. Instalación/actualización comprueban primero Git: limpio continúa; con cambios piden aceptar que la versión podría no ser trazable. Local prepara el runtime y espera que enciendas **Servidor local** desde el switch; después continúa con **Comprobar la publicación** y **Aceptar el flujo funcional**. En Local/Dinahosting, main → main y otras ramas → dev; AWS sigue las ramas remotas dev/main.

Para operar sin recorrer todas las guías, consulta los [resultados de cada proceso](utils/deploy-assistant/README.md#procesos-y-consola). En Dinahosting, Actualización termina con [limpieza de runtimes](docs/dinahosting.md#limpieza-de-runtimes-tras-actualizar); Desinstalación incluye [bloqueo HTTP y recuperación de borrados parciales](docs/dinahosting.md#desinstalación).

## Crear un proyecto desde un fork

1. Elige un nombre Unix; usa **hasta 27 caracteres** si vas a desplegar en AWS. Antes de instalar o desplegar, ejecuta `node scripts/fork-name.mjs mi-proyecto`. El script sustituye el marcador `web-template-project` en los archivos de texto no ignorados, incluido el lockfile, y actualiza `project.name` en `config/base.yaml` aunque ya estuviera personalizado. Revisa `git diff`.
2. Ejecuta `npm install`, `npm ci --prefix utils/deploy-assistant` y `npm run check`.
3. Configura los destinos necesarios. Los únicos entornos son `dev` y `main`; producción siempre se llama `main`. Local selecciona el destino `local` y el entorno de la rama Git; Dinahosting lee el entorno guardado al compilar el paquete.
4. Guarda configuración privada, secretos y datos fuera de Git y del paquete publicado. Cada proyecto y entorno debe utilizar su propia base de datos.
5. Si usas AWS, completa los datos de cuenta, zona y repositorio y sigue [la preparación de las plataformas](docs/aws.md). Cada rama tiene recursos, pipeline e imágenes propios.

## Comandos habituales

| Comando                       | Resultado                                                               |
| ----------------------------- | ----------------------------------------------------------------------- |
| `npm run config:check`        | Valida el perfil seleccionado; requiere paquetes compilados             |
| `npm test`                    | Compila y prueba aplicación, proveedores y protocolos                   |
| `npm run test:infra`          | Comprueba las plantillas CDK sintetizadas                               |
| `npm run test:release`        | Construye y prueba los paquetes Node y Lambda                           |
| `npm run typecheck:assistant` | Comprueba TypeScript del navegador del asistente sin generar archivos   |
| `npm run check`               | Comprueba TypeScript del asistente y ejecuta las tres suites anteriores |
| `npm run release`             | Genera `release/node/` y `release/aws/`                                 |
| `npm run aws:synth`           | Sintetiza cuatro stacks del entorno seleccionado; no despliega          |
| `npm run smoke -- URL`        | Comprueba API, recursos, identidad/revisión y assets                    |

`npm test` omite MySQL/MariaDB externo salvo activación explícita. Las pruebas OIDC/AWS usan servicios simulados; sus límites y las comprobaciones reales necesarias están en [estado](docs/estado.md).

Las suites necesitan también las dependencias independientes del launcher. Las pruebas de protocolos utilizan perfiles ficticios propios; otra prueba valida los YAML públicos versionados sin abrir proveedores ni secretos. El build del frontend comprueba TypeScript tanto de `src/` como de `vite.config.ts`.

El build guarda el entorno y la revisión Git (`SHA[-dirty]`) compartidos por frontend/backend. Para comprobar una publicación concreta: `npm run smoke -- URL proyecto entorno revisión`. Consulta el [contrato de identidad y despliegue](docs/deployment/README.md#revisión-que-se-publica) para CI, paquetes sin Git y verificación en dev/main.
