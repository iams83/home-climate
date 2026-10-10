# Objetivo y arquitectura

La plantilla debe permitir iniciar cualquier proyecto web mediante un fork y llegar a una demostración funcional en local, Dinahosting y AWS. Su alcance termina al demostrar comunicación frontend/backend, login, almacenamiento NoSQL, ficheros y acceso a secretos. A partir de ese punto cada fork añade su negocio.

Se tomó de audiogap la organización Node, los contratos Hono/Zod, Lit y el empaquetado Passenger. De aws-template se tomó el aprovisionamiento AWS por capas, ECR, CodeBuild/CodePipeline y los subdominios. El repositorio contiene su propia implementación: no necesita esas carpetas ni utiliza su aplicación de audio, Python o Angular.

## Identidad de proyecto y entornos

El nombre Unix del proyecto es el prefijo de recursos. El fork comienza sustituyendo `web-template-project` con [scripts/fork-name.mjs](../scripts/fork-name.mjs), antes de instalar o desplegar. No hay un generador adicional de proyectos.

Solo existen `dev` y `main`; `main` siempre representa producción. En AWS cada rama homónima dispara su pipeline. Local y Dinahosting seleccionan el entorno explícitamente por configuración; estar en una rama no cambia el perfil del proceso.

Varios proyectos y ambos entornos conviven en la misma cuenta/región AWS. Cada pareja proyecto/entorno tiene base de datos, archivos, secretos, User Pool Cognito, ECR de herramientas/backend, imágenes y pipeline propios. La zona Route 53 existente y el toolkit CDK estándar se comparten. Las imágenes de diferentes proyectos pueden contener versiones distintas.

El esquema general acepta nombres de hasta 32 caracteres; AWS limita el prefijo `<proyecto>-<entorno>` a 32, por lo que un proyecto que utilice también `main` debe tener **hasta 27 caracteres**.

## Componentes y proveedores

Backend Node/TypeScript con Hono, Zod y OpenAPI. Frontend Lit/TypeScript con Vite; Node ejecuta sus herramientas de construcción y el navegador ejecuta la UI. Los esquemas de intercambio viven en [packages/contracts](../packages/contracts/src/index.ts).

La aplicación depende de tres puertos pequeños: repositorio de documentos, almacén de ficheros y almacén de secretos. [runtime.ts](../apps/backend/src/runtime.ts) construye sus adaptadores a partir del YAML. La identidad tiene un proveedor OIDC separado.

| Servicio  | Local por defecto | Dinahosting por defecto | AWS por defecto         | Opciones implementadas    |
| --------- | ----------------- | ----------------------- | ----------------------- | ------------------------- |
| Ejecución | Node              | Node/Passenger          | Lambda Docker           | node, passenger, lambda   |
| Frontend  | Servido por Node  | Servido por Passenger   | S3 privado + CloudFront | Mismo frontend compilado  |
| Ficheros  | Disco privado     | Disco privado           | S3                      | local, s3                 |
| NoSQL     | NeDB embebida     | MongoDB de Dinahosting  | DynamoDB                | nedb, mongodb, dynamodb   |
| Secretos  | Fichero cifrado   | Fichero cifrado         | Secrets Manager         | file, aws-secrets-manager |
| Login     | Google directo    | Google directo          | Cognito                 | google, cognito           |

La selección de los servicios es independiente del hosting, con los límites de persistencia de cada runtime. NeDB sirve para conjuntos pequeños y un proceso por fichero; no se admite en Lambda. El perfil AWS exige almacenamiento remoto de ficheros. No se migra automáticamente información entre proveedores.

Local y Dinahosting pueden tener todas las funciones de la demo sin cuenta AWS usando Google directo. También pueden conectarse a Cognito: si se elige en local, utiliza el pool `dev` e indica explícitamente su issuer/clientId y retorno autorizado. Cognito sigue siendo un servicio AWS aunque la aplicación se ejecute fuera de AWS.

## Configuración y secretos

[Configuración](configuracion.md) define el contrato completo: YAML base → entorno → destino → montaje → archivo privado seleccionado explícitamente. El catálogo de recursos resuelve los IDs generados por AWS y comprueba a qué proyecto/entorno/destino pertenecen.

El YAML versionado guarda selección y nombres lógicos, nunca valores secretos. El proveedor de fichero utiliza un sobre JSON versionado con AES-256-GCM y scrypt; su clave llega mediante una variable de entorno. Secrets Manager contiene el mismo diccionario de claves lógicas. No se incorpora la clave de cifrado en una URI ni en el sobre.

## Identidad, sesión y datos

Google directo y Cognito utilizan OIDC con código de autorización y PKCE. El backend genera y verifica state/nonce y valida firma, emisor, audiencia y caducidad. El estado de la transacción se almacena en NoSQL y se consume de forma atómica; no se puede reutilizar.

El backend actúa como BFF: el navegador conserva una cookie de sesión HttpOnly, SameSite=Lax, Secure bajo HTTPS y sin Domain. La sesión persistente se consulta en cada acceso, incluido su vencimiento. La duración predeterminada es ocho horas; no hay renovación automática con refresh tokens. Logout elimina la sesión de la aplicación, sin cerrar la sesión del proveedor.

Las escrituras autenticadas requieren Origin permitido y cabecera `X-CSRF-Token`. La identidad estable es `issuer + sub`, no el email. Cambiar de proveedor no fusiona usuarios ni migra sus datos.

El puerto NoSQL almacena documentos por clave y ofrece revisión, caducidad, actualización condicional, consumo atómico y borrado. `expectedRevision: 0` exige que no exista el registro; una revisión incompatible provoca conflicto. Las sesiones y la demo comparten este contrato. El TTL físico limpia registros, pero la comprobación de caducidad pertenece también a la aplicación.

Sin `expectedRevision`, la escritura es incondicional y atómica: actualiza el valor e incrementa la revisión del registro físico existente, sin CAS implícito. Si no se aporta `expiresAt`, elimina la caducidad anterior. Una escritura incondicional puede reemplazar un registro caducado que el TTL todavía no haya eliminado.

## Hello world y contrato HTTP

UI y API comparten origen. El prefijo es `/api` en raíz y `<basePath>/api` en un montaje como `/demo`. Las rutas actuales están en [app.ts](../apps/backend/src/app.ts); los siguientes sufijos se añaden a ese prefijo.

| Método y ruta                           | Función                                                              | Acceso                                    |
| --------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| GET `/hello`                            | Saludo, proyecto, entorno, destino y revisión                        | Público                                   |
| GET `/health`                           | Estado básico del proceso y revisión; no prueba proveedores externos | Público                                   |
| GET `/config`                           | Proyección pública de configuración                                  | Público                                   |
| GET `/auth/session`                     | Estado de sesión; identidad/CSRF si existe                           | Público                                   |
| GET `/auth/login`, GET `/auth/callback` | Inicio y retorno OIDC                                                | Flujo de login                            |
| POST `/auth/logout`                     | Invalidación de sesión                                               | Sesión + Origin/CSRF                      |
| GET/PUT `/demo/note`                    | Texto privado por usuario con revisión condicional                   | Sesión; escritura con Origin/CSRF         |
| GET/PUT/DELETE `/demo/file`             | Fichero de texto privado por usuario                                 | Sesión; escritura/borrado con Origin/CSRF |
| POST `/demo/secret`                     | Prueba HMAC con `demo.signingKey`, sin devolver el secreto           | Sesión + Origin/CSRF                      |
| GET `/openapi.json`, GET `/docs`        | Contrato OpenAPI 3.1 y Swagger UI                                    | Público                                   |

Swagger describe hello, autenticación y demo; health/config son rutas auxiliares y actualmente no se incluyen en el documento OpenAPI. Sus CSS/JS se sirven desde la aplicación y se incluyen en ambos paquetes. «Try it out» utiliza la cookie de la web y obtiene el CSRF actual antes de escribir; hay que iniciar sesión previamente.

Los errores API son JSON con código. Swagger y sus assets son rutas HTML/estáticas explícitas. La reescritura SPA pertenece solo al frontend; una ruta API desconocida devuelve 404 JSON.

JSON malformado devuelve 400 y un cuerpo demasiado grande devuelve 413. Hello, health, config, OpenAPI y Swagger no consultan la sesión ni sus proveedores aunque llegue una cookie; la sesión se carga en las rutas de autenticación que la necesitan y en la demo.

## Empaquetado y despliegue

`npm run release` genera un bundle Node/Passenger autocontenido con backend, frontend, configuración y Swagger, y un bundle Lambda con API, configuración y Swagger. No llevan datos privados ni requieren instalar dependencias en Dinahosting. Los Dockerfiles declaran las bases usadas en construcción y Lambda; fijarlas por digest sigue pendiente.

El HTML compilado incluye una base de assets y metadatos públicos de proyecto, entorno y revisión. Node adapta la base al montaje; CloudFront utiliza la base de raíz compilada. Así las rutas anidadas del fallback SPA resuelven los mismos assets que la página principal. El smoke comprueba esa identidad frente al backend y descarga los scripts y hojas de estilo enlazados.

En AWS CloudFront sirve el frontend S3 privado y enruta `/api` y `/api/*` a HTTP API → Lambda Docker. Esos comportamientos API no tienen caché y conservan cookies, consultas y cabeceras necesarias para la sesión. El backend Lambda no sirve el frontend.

CDK tiene cuatro stacks por entorno: plataforma, recursos persistentes, certificado en us-east-1 y aplicación. La plataforma inicia CodeBuild administrado para construir las herramientas en ECR; los builds posteriores usan esa imagen para crear recursos, construir y publicar la aplicación. Las imágenes de backend se etiquetan con el SHA completo del commit.

Main publica `<proyecto>.lavandadev.net` y dev `<proyecto>-dev.lavandadev.net`; el dominio se ajusta en la configuración si cambia la zona. No hay subdominio separado de API. Los detalles de preparación, IAM, actualización y recuperación están en [AWS](aws.md).

## Finalización de la plantilla

La implementación está disponible; su aceptación requiere comprobar los tres destinos con servicios reales, login Google/Cognito, persistencia tras reinicio, aislamiento dev/main y coexistencia de proyectos. Se debe verificar también una actualización y recuperación con revisión coherente de backend/frontend.

[Estado](estado.md) concentra la evidencia y los pendientes. No forman parte del alcance actual el negocio de una web concreta, nuevos proveedores, migración de datos, previews de PR ni un sistema general de cuentas multiusuario.
