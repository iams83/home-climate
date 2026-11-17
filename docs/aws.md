# AWS: aprovisionamiento y publicación

La infraestructura está definida en CDK TypeScript y se valida mediante síntesis sin credenciales. Los datos de ejemplo no sirven para desplegar. Consulta [estado](estado.md) para la evidencia de la plataforma, la publicación y la aceptación. El contrato YAML está en [configuración](configuracion.md).

Para ejecutar preparación, primera publicación y actualizaciones en orden, sigue el [checklist AWS](deployment/aws.md). CodeBuild aporta el SHA de Source como revisión explícita; el build lo guarda en el HTML y paquetes, y Lambda lo contrasta con su `APP_REVISION` al arrancar.

En el [asistente](../utils/deploy-assistant/README.md), AWS selecciona dev/main desde Git. El perfil CLI/SSO se utiliza para las comprobaciones, el seguimiento de CodePipeline y la [preparación de secretos](#runtime-y-fuente-de-secretos). El editor permite seleccionar YAML privado y catálogo locales para la revisión. El runtime de CodePipeline usa el YAML versionado del SHA y el catálogo real de Foundation.

Aprovisionamiento y Actualización empiezan por **Comprobar Git y rama remota**. Si hay cambios locales, permite continuar tras confirmar el estado revisado. **Crear la plataforma** y **Revisar y actualizar la plataforma** despliegan platform tras confirmar la revisión. El resto del recorrido sigue una ejecución de CodePipeline por SHA e ID, valida su catálogo, permite preparar los secretos y vuelve a comprobar la publicación. CodePipeline publica commits de la rama remota.

**Ejecutar plan** encadena las comprobaciones pendientes en **AWS → Proceso**. Pausa para confirmar cambios de Git, el despliegue de platform, la preparación de secretos y la aceptación funcional. Si CodePipeline sigue trabajando, pulsa **Continuar plan** para consultar esa ejecución. **Detener secuencia** deja terminar la operación en curso.

Para operar lo implementado, sigue [preparación del fork y de la cuenta](#preparación-del-fork-y-de-la-cuenta), [comandos](#comandos) y [recuperación](#permisos-recuperación-y-retirada). El [diseño del launcher](#diseño-del-proceso-aws-del-launcher), al final de esta guía, recoge el trabajo pendiente.

El repositorio de documentos de API 2 utiliza una tabla `<proyecto>-<entorno>-documents-v2` con claves `pk/sk`, lecturas fuertes y consultas por partición. El stack crea un recurso nuevo y conserva la tabla anterior mediante su política de retención. El catálogo entrega el nuevo nombre. Los permisos de runtime incluyen `Query` y `ConditionCheckItem`, además de las operaciones sobre elementos necesarias para las transacciones. No se importa información automáticamente; acepta por separado datos, sesiones y permisos efectivos tras publicar.

## Preparación del fork y de la cuenta

Inicializa el [fork](forks.md) antes de crear recursos. Su nombre admite hasta 27 caracteres para que `<proyecto>-main` quepa en el límite de 32. Completa cuenta de doce dígitos, región, zona Route 53 y repositorio GitHub en `product/config/destinations/aws.yaml`. La cuenta/región son comunes a dev/main; revisa la zona de partida `lavandadev.net`. Los montajes propios `product/config/deployments/{dev,main}/aws.yaml` calculan la URL desde `project.name` y `infrastructure.aws.dns.zoneName`.

El primer destino CloudFront usa la raíz del dominio, con API en `/api`. Main publica `<proyecto>.<zona>`; dev publica `<proyecto>-dev.<zona>`. La API no tiene un subdominio adicional.

El editor y CDK comparten la validación del dominio, HTTPS/raíz, límite de nombres y cuenta/región comunes. Completa los ajustes de despliegue antes de ejecutar CDK. La imagen contiene solo las capas públicas de compilación; CDK entrega a Lambda la composición de despliegue con referencias y el catálogo mediante variables de entorno. Un YAML privado seleccionado al ejecutar CDK participa en esa composición, aunque no se copie a la imagen. Debe contener referencias, nunca valores secretos. Seleccionarlo únicamente en el editor no actualiza Lambda.

Debe existir el **toolkit CDK estándar compartido** en la región principal y en `us-east-1` (certificado de CloudFront). Su preparación pertenece a la cuenta; los scripts del proyecto no lo aprovisionan automáticamente. Los stacks incluyen comprobación de la versión bootstrap que requiere el sintetizador. La plataforma inicial se despliega con la identidad de preparación de cuenta/proyecto, autorizada para crear sus roles y recursos. Las capas posteriores usan roles de ejecución propios del proyecto/entorno.

Para desplegar manualmente necesitas AWS CLI y credenciales/región configuradas; para construir imágenes también Docker con soporte linux/amd64 y acceso a ECR. La síntesis utiliza CDK instalado por `npm ci`, sin Docker ni recursos reales. No presupone que los marcadores describan la cuenta disponible.

GitHub necesita acceso mediante CodeConnections. Puedes proporcionar `infrastructure.aws.repository.connectionArn`; si se omite, cada plataforma crea su conexión. Una conexión recién creada necesita autorización en la consola AWS antes de poder obtener el código. No basta con sintetizar o crear el recurso CloudFormation.

## Capas

Cada entorno posee cuatro stacks:

| Stack                              | Recursos y función                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `<proyecto>-<entorno>-platform`    | ECR de herramientas y backend, roles propios, límite de permisos runtime, bucket de artefactos, conexión Git y pipeline |
| `<proyecto>-<entorno>-foundation`  | S3 de datos, DynamoDB, Secrets Manager, User Pool, dominio administrado y cliente Cognito                               |
| `<proyecto>-<entorno>-certificate` | Certificado DNS en us-east-1 usando la zona existente                                                                   |
| `<proyecto>-<entorno>-application` | Lambda Docker, HTTP API, WebSocket API, frontend S3 privado, CloudFront, registros A/AAAA y logs |

Los buckets llevan además el ID de cuenta para evitar colisiones entre cuentas. Se validan nombres; no se truncan ni se inventa un generador de nombres. La zona y el toolkit son dependencias compartidas. Los identificadores que asigna AWS aparecen en los outputs y en el catálogo.

Foundation crea los recursos de datos e identidad según sus proveedores: `files.provider: none` omite S3 de datos; `database.provider: none` omite DynamoDB y exige `auth.provider: none`, que omite Cognito. También se omiten sus entradas del catálogo y permisos. El bucket del frontend y el de artefactos permanecen. Desactivar conserva los datos previamente retenidos; no equivale a borrarlos. Declara la selección en el YAML versionado del producto para que plataforma, foundation y aplicación usen los mismos proveedores en el pipeline. Consulta [recursos opcionales](configuracion.md#recursos-opcionales).

Secuencia de pipeline, para las ramas homónimas `dev` y `main`:

1. **Source** entrega a CodeBuild una referencia para clonar el repositorio con su historial. Los cuatro proyectos CodeBuild verifican que `HEAD` coincide con el SHA de la ejecución y tienen permiso para usar la conexión seleccionada.
2. **Tools** usa CodeBuild administrado. El comando `node scripts/pipeline-build.mjs tools` prepara las dependencias desde el lockfile, compila el cargador de configuración y valida que AWS esté habilitado. Después crea o verifica la imagen de herramientas del entorno en ECR.
3. **Foundation** usa esa imagen ECR para desplegar recursos persistentes y certificado, publicando el catálogo de recursos de identidad/datos.
4. **Application** usa herramientas ECR, instala desde los lockfiles de raíz y launcher (`npm ci` y `npm ci --prefix utils/deploy-assistant`) y ejecuta `npm run check`. En un fork, la comprobación de frontera compara el checkout con `acceptedRevision`. Docker usa `release/aws`, el mismo paquete que comprobó la suite de empaquetado.
5. **Publish** despliega Lambda, API Gateway y CloudFront con los identificadores reales, publica el frontend, espera la invalidación y ejecuta el smoke público.

CodePipeline V2 en modo QUEUED serializa ejecuciones por entorno. Las plataformas dev/main y sus imágenes son distintas. No hay builds de PR ni previews. Reejecutar la plataforma no se añade a cada cambio de aplicación: actualiza manualmente la plataforma cuando cambien sus recursos, herramientas seleccionadas o permisos.

Si la corrección de una etapa está en un commit nuevo, sigue la ejecución que arranca con ese SHA. Reintentar una etapa reanuda la ejecución original con su revisión de origen. [Ejecuciones de CodePipeline](https://docs.aws.amazon.com/codepipeline/latest/userguide/concepts-how-it-works.html).

## Comandos

Desde PowerShell, selecciona entorno explícitamente:

```powershell
$env:WEB_TEMPLATE_ENVIRONMENT = 'dev'
npm run aws:synth
npm run aws:platform
```

`aws:synth` no despliega. `aws:platform` sí crea/actualiza la plataforma del entorno y puede comenzar un pipeline al activarse el origen; completa la conexión Git antes de reejecutarlo. Repite con `main` cuando esté preparado. El repositorio conectado necesita commits y las ramas dev/main.

| Comando                            | Operación y requisitos                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run aws:synth`                | Compila infraestructura y sintetiza los cuatro stacks del entorno seleccionado en `.generated/<entorno>/aws/all/`; usa identificadores ilustrativos donde faltan recursos |
| `npm run aws:platform`             | Compila infraestructura y crea/actualiza solo platform; inicio recomendado del despliegue por pipeline                                                                    |
| `node scripts/aws.mjs foundation`  | Con infraestructura compilada, despliega foundation y certificate y guarda el catálogo generado                                                                           |
| `node scripts/aws.mjs application` | Con infraestructura compilada y artefacto/imagen preparados, despliega application, publica frontend, invalida CloudFront y ejecuta smoke                                 |
| `npm run aws:deploy`               | Compila infraestructura y ejecuta todas las capas; también exige artefacto de aplicación e imagen previamente construidos                                                 |

**`aws:deploy` no construye ni sube la imagen Lambda y no genera el artefacto frontend.** No es un arranque completo desde cero por sí solo. La secuencia completa está implementada en CodePipeline; si publicas manualmente debes preparar sus mismas entradas. Los scripts rechazan los marcadores de cuenta/zona/repositorio al desplegar.

El pipeline ejecuta `node scripts/aws.mjs foundation` y `node scripts/aws.mjs application`. La publicación requiere `build-metadata.json`, `release/aws`, `release/frontend` y la imagen del backend en el ECR propio con el SHA completo de 40 caracteres. Comprueba identidad, revisión del checkout y huella del paquete Lambda. Para publicar manualmente, selecciona la raíz del artefacto con `WEB_TEMPLATE_BUILD_ARTIFACT`. En CodeBuild se usa primero `CODEBUILD_SRC_DIR_AppArtifact`. Desde el checkout de la revisión, ejecuta `npm run check` con su identidad y luego `node scripts/pipeline-build.mjs backend` con `PROJECT_NAME`, `WEB_TEMPLATE_ENVIRONMENT`, `AWS_ACCOUNT_ID`, `AWS_REGION` y el SHA en `CODEBUILD_RESOLVED_SOURCE_VERSION`. Esa operación verifica el artefacto, prepara la imagen y genera los metadatos de publicación. Tras incorporar este cambio, vuelve a generar el artefacto y actualiza la plataforma del entorno para aplicar la selección AWS y las rutas de artefacto del pipeline.

Antes de desplegar, `Publish` contrasta los metadatos públicos del HTML con el artefacto y verifica que los scripts y hojas de estilo enlazados son archivos presentes en el paquete. Después de publicar e invalidar CloudFront, el smoke comprueba proyecto, entorno y revisión en hello, health y frontend, además de la disponibilidad y tipo de los assets publicados. Para ejecutarlo manualmente, usa `npm run smoke -- URL proyecto entorno SHA`. El build debe recibir `WEB_TEMPLATE_ENVIRONMENT` y `APP_REVISION` coherentes con el artefacto. Durante la secuencia backend → frontend puede haber una ventana de revisiones mezcladas. Si la publicación se interrumpe, completa o recupera ambas partes antes de darla por válida. El login y las operaciones privadas se comprueban en la aceptación funcional.

Publish sube primero los archivos del frontend y después `index.html` con `Cache-Control: no-cache`. CloudFront deshabilita la caché de HTML y rutas SPA y aplica su política de caché optimizada a `/assets/*`. La sincronización conserva los assets de revisiones anteriores en sus rutas originales para que navegadores con una pestaña antigua puedan seguir cargándolos. La retirada de esos assets es manual y debe respetar las revisiones que se quieran recuperar.

CloudFront aplica al frontend una `ResponseHeadersPolicy` con CSP, `X-Content-Type-Options: nosniff` y `Referrer-Policy: same-origin`. La CSP admite los estilos de Lit y limita las conexiones WebSocket al dominio del entorno. Hono emite las cabeceras de las respuestas API.

El catálogo se transmite como output JSON `ResourceCatalog` de foundation y llega a Lambda en `WEB_TEMPLATE_RESOURCES`, ligado a proyecto/entorno/destino. CDK entrega también `WEB_TEMPLATE_RUNTIME_CONFIGURATION` con referencias de despliegue. Secrets Manager resuelve los valores en ejecución. Cada capa se sintetiza por separado para que platform pueda crearse antes que el catálogo.

## Imágenes y actualización

La imagen de herramientas parte de la base pública de CodeBuild Amazon Linux 2023 para `linux/amd64`, fijada por digest en `docker/tools.Dockerfile`. Usa un tag versionado (`infrastructure.aws.toolsVersion`, inicial `v1`) en el ECR propio. El build calcula la huella del Dockerfile: si el tag está libre, construye la imagen; si ya existe y su huella difiere, incrementa la versión y actualiza platform. La imagen Lambda lleva el SHA Git completo. ECR usa tags inmutables. No se utiliza `latest` para decidir qué aplicación publicar.

El SDK y las dependencias se fijan en manifiestos/lockfile. `docker/lambda.Dockerfile` fija por digest la imagen oficial Node.js de Lambda para `linux/amd64` y copia el paquete público. La imagen se etiqueta también con la huella de los archivos del paquete. Un reintento reutiliza una imagen ECR existente si coincide su huella. Para activar el checkout con historial sobre una instalación existente, actualiza primero el stack `platform`.

Solo caducan capas ECR sin etiqueta después de siete días. Se conservan imágenes etiquetadas para rollback; elimina revisiones antiguas explícitamente cuando hayas comprobado cuáles siguen en uso. Los artefactos caducan a treinta días y los logs se conservan un mes. Los buckets tienen versionado.

## API e identidad

CloudFront define `/api` y `/api/*` antes de la ruta frontend. Ambos comportamientos tienen caché desactivada, permiten todos los métodos y transmiten cookies/consulta/cabeceras salvo Host del navegador. El origen es HTTP API → Lambda. La función de reescritura SPA se aplica únicamente al frontend; un error API conserva JSON y su estado HTTP.

Con DynamoDB habilitado, CloudFront dirige los handshakes de `/api/product/<transporte>/ws` a API Gateway WebSocket en el mismo dominio público. Lambda valida la cookie y `Origin`, registra la conexión con caducidad en DynamoDB y vuelve a comprobar la sesión en cada mensaje. API Gateway mantiene el socket. Lambda usa `@connections` para enviar mensajes y cerrar conexiones revocadas al siguiente mensaje. La demo abre `/api/product/echo/ws` con la sesión web, envía texto y muestra el eco en la misma página.

El frontend se sincroniza en S3 privado con Origin Access Control. La imagen Lambda contiene API y configuración versionada, sin frontend ni secretos privados. El backend necesita S3 para persistir archivos: el perfil AWS rechaza disco local como almacenamiento persistente.

Cognito tiene un pool por proyecto/entorno, registro con email/verificación y recuperación por email, y un cliente público con código + PKCE. Dev incluye `http://localhost:3000/api/auth/callback`. Añade otros retornos locales/Dinahosting en `cognitoCallbacks` antes de desplegar foundation.

Foundation crea y retiene el recurso de Secrets Manager por entorno. Gestiona su diccionario JSON en Secrets Manager por un canal privado. Añade `global.demo.signingKey` con una clave aleatoria si usas la demo. Si el perfil de la aplicación carece de referencias, inicializa el diccionario con `{}`. El nombre `global.*` puede repetirse en los distintos almacenes del proyecto y cada entorno AWS conserva su propio valor.

`main` usa Google directo y declara el identificador público del cliente en el YAML. Registra `https://<dominio>/api/auth/callback` en el cliente OAuth de tipo aplicación web y añade `aws.main.google.clientSecret` al diccionario de `main`. Si prefieres cargar también el identificador desde el almacén, referencia `${secret.aws.main.google.clientId}` y prepara esa entrada. `dev` usa Cognito. Si eliges Google directo en `dev`, usa `aws.dev.google.clientSecret` y, si guardas allí el identificador, `aws.dev.google.clientId`. Para MySQL/MariaDB usa una referencia específica del entorno, como `${secret.aws.main.mysql.connection}`.

Si el callback responde `INVALID_OIDC_CALLBACK`, busca `[auth/callback]` en el grupo de logs `/aws/lambda/<proyecto>-<entorno>-api` de CloudWatch. `AUTH_CALLBACK_CODE_MISSING` indica que el retorno llegó sin código. `AUTH_CALLBACK_CLIENT_REJECTED` indica que el proveedor rechazó al cliente OAuth o su autorización para el intercambio. `AUTH_CALLBACK_GRANT_REJECTED` indica que rechazó el código o las condiciones del intercambio. `AUTH_CALLBACK_AUTHORIZATION_REJECTED` corresponde a un error del proveedor al autorizar. `AUTH_CALLBACK_TOKEN_REJECTED` identifica otro rechazo del endpoint de tokens y `AUTH_CALLBACK_RESPONSE_INVALID` un fallo al interpretar o validar la respuesta. Los registros contienen identificadores predefinidos.

En instalaciones existentes prepara las entradas con los nombres vigentes antes de publicar la revisión que las consume. En una primera instalación, introduce el diccionario en cuanto Foundation cree el recurso y comprueba que Publish y el smoke terminan correctamente. Si Publish falla por entradas ausentes, completa el diccionario y reintenta esa etapa.

El montaje AWS de `main` usa DynamoDB para sesiones y estado OAuth y un bucket S3 privado para los ficheros. Aplica los permisos de DynamoDB y S3 en platform antes de que el pipeline de `main` cree los recursos en foundation y publique Lambda.

## Permisos, recuperación y retirada

Lambda tiene permisos para su tabla/bucket/secreto/logs y un límite de permisos creado por la plataforma. Los builds de capas asumen roles propios de despliegue que solo pueden modificar sus stacks y pasar el rol CloudFormation de esa capa. La ejecución CloudFormation restringe nombres físicos e IAM y limita Route 53 al subdominio del proyecto. AWS asigna IDs de API Gateway y CloudFront; algunos permisos de creación/consulta necesitan un ámbito más amplio dentro de la cuenta. Estos roles no constituyen una frontera equivalente a cuentas AWS separadas. Sus permisos deben verificarse mediante la primera ejecución real; una síntesis no prueba autorización IAM.

Los roles de foundation/certificate/application publican templates en el toolkit compartido bajo `<proyecto>-<entorno>/<capa>/`; platform utiliza el bootstrap estándar. Las políticas restringen nombres, ARNs, dominio y etiquetas donde AWS los admite; algunas consultas/creaciones necesitan `*`. El detalle ejecutable está en [permissions.ts](../infra/src/permissions.ts) y [platform.ts](../infra/src/platform.ts), contrastado por [pruebas IAM](../tests/infra/template.test.mjs).

El rol de certificate permite solicitar en `us-east-1` un certificado público no exportable, con validación DNS y únicamente para el dominio del entorno. Las etiquetas de proyecto y entorno deben coincidir cuando figuran en la solicitud. El recurso de CloudFormation también las declara para que queden en el certificado. Si la primera creación de certificate termina en `ROLLBACK_COMPLETE`, resuelve el fallo y comprueba el inventario antes de retirar ese stack y reintentar el paso `Foundation` de la misma ejecución.

El rol de application puede consultar y borrar por nombre exacto el rol de runtime durante la creación y el rollback, cuando IAM todavía no puede resolver su path. La creación, los cambios de políticas y `PassRole` conservan el alcance por path. El proveedor de HTTP API V2 también requiere permisos de etiquetado sobre la colección de stages y el stage `$default` de la región. Si falla la primera creación, contrasta el inventario de CloudFormation con los servicios. Si quedó un bucket web o grupo de logs retenido, impórtalo con su ID lógico original antes de reintentar `Publish`.

Al cambiar permisos o límites, actualiza platform de cada entorno afectado antes de redeplegar application. Las políticas incluyen DynamoDB Query/ConditionCheckItem, S3 ListBucket y Cognito DescribeUserPoolDomain; AccessDenied debe corregirse, sin fallback a otro proveedor.

Los recursos persistentes y ECR tienen Retain. Eliminar un stack no borra sus datos y tampoco elimina la zona/toolkit. Para reconstruir stacks retirados con recursos retenidos, utiliza importación/reconciliación de CloudFormation; no intentes recrear el mismo nombre sin inventario previo. Los clientes/dominios Cognito, rutas y distribución son configuración de aplicación que habrá que recuperar junto al pool.

La política HTTPS del bucket de ficheros también tiene Retain al eliminar o reemplazar foundation. Así se conserva su protección junto a los datos y CloudFormation no necesita eliminar esa política con el rol de ejecución. Retirar los datos y su política requiere el inventario y la identidad externa de la modalidad de eliminación completa; no se amplían los permisos del runtime ni se elimina esa protección al conservar datos.

Para rollback conserva el SHA de imagen y artefacto frontend del mismo commit, redepliega application y vuelve a publicar ese frontend. Si también cambió infraestructura, revisa primero el diff: volver a una revisión de aplicación no revierte por sí solo los cambios persistentes. No hay migraciones automáticas entre proveedores.

Tras publicar, comprueba en navegador login, nota, fichero y HMAC; verifica persistencia, aislamiento dev/main y recuperación de una revisión coherente. Registra la evidencia y las comprobaciones de coexistencia/IAM en [estado](estado.md).

## Diseño del proceso AWS del launcher

El launcher ofrece **Aprovisionamiento** y **Actualización** con comprobaciones previas, actualización de plataforma, seguimiento de CodePipeline y aceptación manual. Los planes de **Test** y **Desmantelamiento** muestran los pasos que todavía faltan. La autorización inicial de GitHub se realiza en CodeConnections.

El aprovisionamiento creará todos los recursos propios del proyecto/entorno, incluidos los CodePipeline independientes de dev/main. Cuenta, zona DNS y toolkit CDK son dependencias compartidas existentes; si falta el toolkit, se indicará su preparación como administración de cuenta. Se podrá preparar uno o ambos entornos con planes independientes; se recomienda aceptar dev antes de publicar main, aunque se puede elegir main directamente. Después, los commits a las ramas remotas dev/main publicarán automáticamente, también con el launcher cerrado.

La validación usa las capas guardadas y el mismo cargador que CDK. Comprueba dominio, cuenta y región, secreto autorizado y ausencia de marcadores de cuenta, zona y repositorio. Funciona con catálogo tentativo y muestra proyecto, entorno, cuenta, región, URL y repositorio. La comprobación de herramientas valida Node >= 22.16, npm, lockfile, dependencias de aplicación y launcher, Git y AWS CLI v2. Los procesos de esas comprobaciones reciben un entorno sin credenciales. El launcher también permite revisar y desplegar la plataforma. [Despliegue de plataforma](#crear-o-actualizar-la-plataforma).

### Identidad AWS desde el launcher

En **AWS → Configuración → Selección y acceso**, guarda el nombre del perfil AWS CLI/SSO (`credentials.profile`); vacío selecciona explícitamente `default`. El launcher admite nombres de hasta 128 caracteres, sin espacios ni caracteres de control. En **Proceso → Comprobar la identidad AWS**, consulta [GetCallerIdentity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html) en la región del YAML, exige que la cuenta coincida y muestra cuenta, ARN del principal, perfil y región utilizada. El éxito acredita identidad, no permisos para desplegar ni existencia de DNS/bootstrap.

AWS CLI gestiona los perfiles, sus roles y las sesiones: el launcher no abre ficheros de credenciales ni conserva claves/tokens. La consulta no hereda claves AWS de variables de entorno ni endpoints alternativos; conserva las rutas estándar seleccionadas mediante `AWS_CONFIG_FILE`/`AWS_SHARED_CREDENTIALS_FILE`, proxy y CA. Sin un perfil aplicable, falla en vez de usar otra identidad. Los campos antiguos `credentials.rolearn` y `credentials.sessionname`, si están presentes, deben vaciarse: el rol/sesión se configura en el propio perfil CLI.

Si falta o caduca el acceso, el paso falla con instrucciones saneadas. Para SSO, renovar desde la terminal privada con `aws sso login --profile "mi-perfil"` y repetir, según la [guía oficial SSO](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html). No hay login automático ni lectura de secretos de aplicación. Cada repetición consulta STS de nuevo y retira el resultado anterior si falla; cambiar cuenta, región, perfil o checkout durante la consulta descarta el resultado. La respuesta CLI completa y sus errores no se incorporan a la consola ni al estado del navegador.

### Rama remota desde el launcher

**Comprobar Git y rama remota**, disponible en Aprovisionamiento y Actualización, exige que `origin` corresponda a `infrastructure.aws.repository.owner/name`. Admite GitHub por HTTPS sin credenciales en la URL, `git@github.com:owner/repo.git`, SSH con `github.com` y SSH con `ssh.github.com:443`. Los alias SSH de host no se resuelven en este primer incremento; configura una URL admitida para esta comprobación.

Consulta la referencia exacta `refs/heads/main` o `refs/heads/dev` mediante [git ls-remote](https://git-scm.com/docs/git-ls-remote), sin fetch/pull/push ni cambios de rama. La rama debe existir y su SHA completo de 40 caracteres debe coincidir con `HEAD`; una rama local auxiliar se contrasta contra dev. Si Git tiene cambios preparados, sin preparar o no versionados, muestra el aviso de que la versión podría no ser trazable y ofrece Cancelar o Continuar. La aceptación se liga a rama, HEAD, estado Git y huella de fuentes públicas, se conserva en memoria y se reutiliza en Revisión y Plataforma mientras siga vigente. Otra edición de las fuentes, incluso del mismo tamaño, obliga a confirmar de nuevo. Los commits sin publicar siguen exigiendo sincronizar la rama remota desde la terminal; el launcher no lo hace automáticamente. **Saltar paso** comprueba Git local y pide el mismo consentimiento, pero no acredita origin ni la rama remota; Revisión vuelve a contrastarlos.

El resultado muestra repositorio, rama remota, SHA y rama local. Cada repetición retira el resultado anterior y consulta de nuevo; cambios en checkout, `origin` o repositorio YAML durante la consulta descartan el resultado. El acceso usa las credenciales gestionadas por Git y OpenSSH en modo no interactivo, con agente SSH si está disponible, sin copiar claves/tokens a AWS ni al navegador. Las claves de host nuevas o cambiadas se contrastan desde la terminal privada; el launcher exige su verificación. Un fallo muestra instrucciones saneadas, sin publicar URLs con credenciales ni la salida original de error. El acceso Git local no acredita que CodeConnections esté autorizado.

### Comprobar DNS y bootstrap CDK

Disponible en Aprovisionamiento, Actualización y Test. Repite STS para contrastar cuenta y perfil antes de consultar recursos, incluso si se omite el paso de identidad. Consulta [GetHostedZone](https://docs.aws.amazon.com/cli/latest/reference/route53/get-hosted-zone.html) por el ID del YAML: exige que ID y nombre coincidan, que la zona sea pública y que devuelva servidores DNS. Muestra los NS para contrastarlos con la delegación del registrador; este incremento no consulta esa delegación ni comprueba propagación pública.

En la región del YAML y `us-east-1` (sin duplicar consultas si coinciden), consulta únicamente `CDKToolkit` mediante [DescribeStacks](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stacks.html) y `/cdk-bootstrap/hnb659fds/version` mediante [GetParameter](https://docs.aws.amazon.com/cli/latest/reference/ssm/get-parameter.html), sin descifrado. Exige cuenta/región correctas, estado CREATE_COMPLETE, UPDATE_COMPLETE o IMPORT_COMPLETE y versión entera al menos 6, contrastada en pruebas con el `DefaultStackSynthesizer` instalado. No lee otros parámetros, outputs de stacks ni secretos de aplicación. Comprueba disponibilidad y versión, sin acreditar la integridad de todos los recursos internos del toolkit ni los permisos para desplegar.

El perfil necesita `route53:GetHostedZone` sobre la zona configurada, `cloudformation:DescribeStacks` sobre CDKToolkit y `ssm:GetParameter` sobre el parámetro de versión en ambas regiones. Un acceso denegado se comunica como falta de permisos, sin deducir que falta el recurso. Las sesiones caducadas, errores de red, zona privada o distinta, stack en curso/rollback y versión antigua detienen el paso con mensajes saneados. Cambiar cuenta, región, perfil, proyecto, URL o DNS durante las consultas descarta el resultado. Repetir, omitir o cambiar contexto retira los resultados previos del panel.

Si falta el toolkit o está anticuado, muestra el comando de preparación para la región afectada:

```sh
npx cdk bootstrap aws://CUENTA/REGION --profile "mi-perfil"
```

Su ejecución corresponde a la administración de cuenta, según la [guía oficial de bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html). El launcher solo consulta: no crea ni actualiza zona, registros o toolkit compartidos.

### Revisar pruebas, síntesis y cambios

Disponible en Aprovisionamiento y Actualización. Repite STS y Git/rama remota: HEAD debe estar publicado en la rama del entorno; si hay cambios locales, exige el consentimiento vigente del primer paso, aunque se haya omitido la consulta remota. Ejecuta `npm run check` (frontera del producto, TypeScript del launcher, aplicación, infraestructura y empaquetado) con entorno/revisión fijos (SHA-dirty si se aceptaron cambios locales) y sin credenciales AWS, YAML privado, catálogo o conexiones SQL heredados. No instala dependencias. Un fallo detiene la revisión; el panel publica solo la fase fallida, sin reenviar salida original de comandos.

Con el build de infraestructura producido por check, ejecuta la entrada CDK para sintetizar los cuatro stacks en una carpeta nueva `.generated/<entorno>/aws/review-*`. La síntesis recibe las rutas de YAML privado/catálogo seleccionadas, sin credenciales; los valores del catálogo seleccionado también llegan al entorno de Lambda en la plantilla. Comprueba que el manifiesto contiene exactamente los stacks del proyecto/entorno y sus cuentas/regiones esperadas; no adopta ensamblados de un intento anterior.

Consulta exclusivamente el output `CertificateArn` del stack certificate del mismo proyecto/entorno en us-east-1. Si ese stack aún no existe, se conserva la referencia de síntesis. Los errores de permisos/red o un output inválido detienen el paso. Application se muestra como **provisional** si falta catálogo real o certificado: sirve para revisar la estructura inicial, no acredita un plan final de publicación.

Para cada stack, ejecuta [CDK diff](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-diff.html) sobre ese ensamblado con `--exclusively --method template --no-change-set --no-lookups`, perfil seleccionado y región correspondiente. El método compara plantillas sin crear change sets, publicar assets ni desplegar. El perfil necesita acceso de lectura a los stacks propios y al rol de consulta CDK. El resumen muestra revisión, carpeta local, cambios por stack/región e identificadores/tipos de recursos añadidos, modificados o retirados. No muestra valores de propiedades ni salida CLI completa. Los reemplazos son orientativos; los cambios limitados a parámetros, salidas u otras secciones se señalan sin publicar sus valores.

La revisión puede tardar varios minutos: check tiene un límite de 15 minutos y síntesis/cada diff de dos minutos. Exige detener el runtime local y esperar trabajos Local/Dinahosting; durante la revisión bloquea operaciones concurrentes, cambios de rama y guardados desde otras pestañas. Revalida configuración, perfil, fuentes y contexto entre fases y consulta de nuevo Git remoto al terminar. Cualquier cambio o fallo descarta el resultado; repetir u omitir retira el resumen anterior. El resultado permanece en pantalla para revisarlo antes de ir al siguiente paso. Conserva un recibo en memoria con la identidad del contexto, SHA, configuración/perfil, huellas de fuentes y ensamblado y plantilla remota de platform. Cambios del ensamblado o del stack remoto durante el diff invalidan el recibo.

### Crear o actualizar la plataforma

Disponible después de la revisión en Aprovisionamiento y Actualización. **Revisar y desplegar plataforma** presenta cuenta, región, entorno, perfil y SHA para confirmar la operación. Omitir la revisión no permite desplegar. El servidor revalida configuración, fuentes, ensamblado, STS y Git/remoto y comprueba que platform no cambió en AWS desde el diff. Si el último trabajo terminó correctamente y la plataforma existente coincide con la nueva revisión, reconoce ese mismo ID mediante consultas a CloudFormation, sin ejecutar CDK ni exigir una comprobación de bootstrap para escribir. Registra por separado la revisión y fecha de esa verificación. Cuando hay cambios que desplegar, sí repite DNS/bootstrap antes del envío. Un stack existente debe pertenecer al proyecto/entorno por ARN y etiquetas; los estados en curso o incompatibles detienen el envío.

Ejecuta [CDK deploy](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-deploy.html) sobre el ensamblado ya revisado con `--exclusively`, sin volver a sintetizar ni desplegar foundation, certificate o application. Utiliza el perfil seleccionado y un change set propio del trabajo. La confirmación del diálogo autoriza los cambios IAM revisados; CDK no abre otro prompt. Con cambios locales aceptados, la revisión y el registro muestran SHA-dirty; la plataforma usa ese ensamblado local y CodePipeline sigue obteniendo el commit de la rama remota, sin incluir los cambios sin commit. Application se muestra provisional en ese caso. No crea ni actualiza la zona DNS o el toolkit compartidos. Crear o actualizar platform puede iniciar CodePipeline; este paso no inicia otra ejecución del pipeline ni acredita su publicación.

Antes de invocar CDK guarda un registro público en `.generated/<entorno>/aws/platform/<proyecto>-<cuenta>-<región>.json`: ID, SHA, destino, nombre del change set, huella de plantilla, estados y fechas. No guarda credenciales, plantillas ni salida CLI. Cada revisión permite un intento; repetir su petición devuelve ese trabajo. Un fallo terminal requiere una nueva revisión para reintentar. Si un intento nuevo falla antes de enviarse, la interfaz lo identifica como no iniciado y presenta el último trabajo registrado como una revisión anterior. Un resultado anterior correcto no borra el error de un intento diferente. Al verificar la revisión actual sin cambios, se retira ese error y se completa el paso. Mientras el trabajo esté activo o sin resolver, se bloquean otros despliegues y las escrituras concurrentes del launcher.

La interfaz consulta **CloudFormation** y muestra su estado. Solo acredita éxito con `CREATE_COMPLETE`/`UPDATE_COMPLETE` y la plantilla revisada; rollback, plantilla distinta o stack ausente no acreditan el resultado. Muestra hasta doce eventos recientes de CloudFormation con hora, recurso lógico, tipo y estado. La consola registra cambios del stack y eventos nuevos aunque el trabajo continúe en marcha. Las salidas, motivos de eventos y errores originales de CDK/AWS no se publican; el diagnóstico conserva operación, clase de error y código de salida cuando existe. Distingue permisos, sesión caducada, timeout, red y limitación de consultas. Un error en DescribeStackEvents no invalida una verificación de plantilla correcta. CDK tiene un límite de 45 minutos: un error, timeout o pérdida de respuesta provoca reconciliación del estado remoto, nunca un reenvío automático.

**Consultar estado de plataforma** recupera el último ID del destino tras recargar o reiniciar. Si CloudFormation ya terminó y falla GetTemplate, muestra CREATE_COMPLETE/UPDATE_COMPLETE con verificación pendiente, en lugar de atribuir el fallo a la creación del stack. Volver a consultar puede completar esa verificación sin reenviar CDK. Las consultas de stack, plantilla, eventos y DNS/bootstrap tienen un límite de proceso de treinta segundos, con conexión de cinco y lectura de quince. Los fallos de bootstrap identifican la consulta concreta (DescribeStacks, GetParameter o GetHostedZone) sin mostrar la salida original. Si CloudFormation sigue trabajando, continúa su consulta; renovar SSO se hace desde la terminal privada y se vuelve a consultar. Un estado desconocido bloquea otro envío hasta resolverlo. Si queda un stack `REVIEW_IN_PROGRESS`, revisa el change set indicado en la consola AWS para recuperar la operación; no se ejecuta ni elimina automáticamente. Cerrar el navegador no cancela CloudFormation. Reiniciar el launcher retira el recibo de revisión, pero conserva el registro de la operación para seguirla sin desplegar otra vez.

### Etapas de aprovisionamiento

| Etapa            | Operación y condición para continuar                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| 0. Git/remoto    | Git comprobado, cambios locales confirmados si los hay, origin y HEAD publicados en la rama del entorno     |
| 1. Identidad     | Perfil CLI/SSO (rol configurado en el perfil); STS contrasta la cuenta usando la región YAML                |
| 2. Configuración | Proyecto, dominio y repositorio sin marcadores; commit limpio disponible en la rama remota del entorno      |
| 3. Dependencias  | Node, lockfile, AWS CLI y CDK; Docker local solo para la vía manual                                         |
| 4. Plan          | Pruebas, síntesis y diff por stack/región; toolkit principal/us-east-1 y recursos compartidos identificados |
| 5. Plataforma    | aws:platform crea ECR, roles, builds, artefactos y pipeline; esperar CloudFormation                         |
| 6. Conexión Git  | Autorizar CodeConnections en consola si falta; esperar AVAILABLE                                            |
| 7. Ejecución     | Identificar ejecución y SHA exactos; adoptar la iniciada por platform si coincide                           |
| 8. Recursos      | Seguir Source → Tools → Foundation; obtener datos, identidad, certificado y catálogo reales                 |
| 9. Runtime       | Preparar snapshot y subconjunto de secretos si no existe una generación compatible                          |
| 10. Build        | Application construye imagen linux/amd64 y frontend con el mismo SHA, sin secretos                          |
| 11. Publicación  | Comprobar generación compatible; Publish despliega, sincroniza e invalida CloudFront                        |
| 12. Smoke        | Verificar URL/HTTPS, proyecto, entorno, SHA, assets y comportamiento API                                    |
| 13. Aceptación   | Login del proveedor configurado y comprobación manual de nota, fichero, HMAC y persistencia según el perfil |

Runtime y Build pueden solaparse tras Foundation; ambos deben terminar antes de Publish. No se duplicarán ejecuciones ni se adoptará otra revisión silenciosamente. En AWS, una rama local distinta de main no demuestra que su commit esté en la rama remota dev.

Los commits ordinarios continúan en CodePipeline desde dev/main aunque el launcher esté cerrado. Los pasos de Test y retirada del destino siguen ampliándose por separado.

### Runtime y fuente de secretos

**Preparar los secretos del runtime** usa el `ResourceCatalog` real de Foundation y las referencias versionadas del SHA. Desbloquea y guarda el almacén unificado si el runtime usa entradas. El paso añade claves que faltan y conserva el resto del diccionario. Si una clave existente tiene otro valor, detiene el lote y muestra su nombre. Iguala el valor en el unificado o pon `-` para usar la entrada de AWS. `-` exige un valor válido en AWS. Si todas las entradas ya coinciden, se reutiliza la versión vigente.

El launcher usa el perfil CLI/SSO seleccionado. Para preparar valores necesita `secretsmanager:DescribeSecret`, `GetSecretValue`, `PutSecretValue` y `UpdateSecretVersionStage` sobre el secreto del propio despliegue. Los valores se mantienen en memoria durante la operación. Las respuestas y la consola muestran nombres e IDs de versión. Se prepara una versión aparte y se promueve solo si `AWSCURRENT` sigue correspondiendo a la versión comparada.

**Publish** comprueba las referencias y la versión `AWSCURRENT` antes de modificar Lambda o el frontend. Para instalaciones existentes, actualiza el stack `platform` para conceder al rol de Publish lectura del secreto propio. Si Publish falla, **Reintentar Publish** vuelve a comprobar las entradas y solicita repetir la acción fallida en la última ejecución del SHA revisado. El perfil debe poder consultar `ListPipelineExecutions`, `ListActionExecutions` y `DescribeStacks`, y necesita `codepipeline:RetryStageExecution` para el reintento. Lambda utiliza `AWSCURRENT` en sus lecturas de runtime.

### Desmantelamiento

No hay comando de retirada del proyecto. Falta un inventario por cuenta/proyecto/entorno, detención de pipelines y eliminación en orden application → foundation/certificate → platform. Debe ofrecer conservar datos o eliminar los recursos expresamente confirmados, protegiendo dependencias compartidas. Retain exige reconciliar/importar recursos antes de reinstalar; eliminar datos necesita una identidad externa que sobreviva a platform.

### Estado, recuperación y fases de implementación

1. Controlador con identidad AWS, planes y seguimiento persistente de identificadores públicos.
2. Comprobación de configuración/toolkit, síntesis/diff y plataforma/conexión Git.
3. Seguimiento y reintento del pipeline por SHA, generaciones de secretos y control previo a Publish.
4. Retirada con inventario confirmado, retención y recuperación parcial.
5. Aceptación real dev, después main, coexistencia, restauración y reinstalación.

Los fallos, credenciales caducadas y acciones externas pendientes deben conservar su estado real. Cerrar el navegador no cancela operaciones AWS. Recuperar una publicación exige imagen, frontend, configuración y versión de secretos coherentes; no revierte datos. La evidencia se concentra en [estado](estado.md).
