# AWS: aprovisionamiento y publicación

La infraestructura está definida en CDK TypeScript y se valida mediante síntesis sin credenciales. Los datos de ejemplo no sirven para desplegar. La primera ejecución real sigue pendiente; consulta [estado](estado.md). El contrato YAML está en [configuración](configuracion.md).

Para ejecutar preparación, primera publicación y actualizaciones en orden, sigue el [checklist AWS](deployment/aws.md). CodeBuild aporta el SHA de Source como revisión explícita; el build lo guarda en el HTML y paquetes, y Lambda lo contrasta con su `APP_REVISION` al arrancar.

En el [asistente](../utils/deploy-assistant/README.md), AWS comparte el editor YAML y el almacén unificado de secretos locales. Su configuración selecciona dev/main desde Git. YAML privado y catálogo son ficheros locales; sin catálogo real, la mezcla es tentativa, con recursos ilustrativos solo en memoria. Los campos CLI/SSO, rol y sesión siguen siendo provisionales: el proceso y la publicación a Secrets Manager todavía no conectan a AWS. Cuenta, región, zona y repositorio permanecen en YAML.

Instalación/actualización empiezan comprobando **Git local real**: limpio continúa; con cambios exige aceptar que la versión podría no ser trazable, incluso al saltar ese paso. El historial distingue comprobaciones realizadas de pasos omitidos. Identidad consulta STS y Rama remota consulta GitHub; los pasos de aprovisionamiento siguen pendientes. El [contrato común](deployment/README.md#revisión-que-se-publica) define consentimiento y cancelación. CodePipeline publica commits de la rama remota; los cambios locales deben llegar a ella para desplegarse.

Para operar lo implementado, sigue [preparación del fork y de la cuenta](#preparación-del-fork-y-de-la-cuenta), [comandos](#comandos) y [recuperación](#permisos-recuperación-y-retirada). El [diseño del launcher](#diseño-del-proceso-aws-del-launcher), al final de esta guía, recoge el trabajo pendiente.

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
| `<proyecto>-<entorno>-application` | Lambda Docker, HTTP API, frontend S3 privado, CloudFront, registros A/AAAA y logs                                       |

Los buckets llevan además el ID de cuenta para evitar colisiones entre cuentas. Se validan nombres; no se truncan ni se inventa un generador de nombres. La zona y el toolkit son dependencias compartidas. Los identificadores que asigna AWS aparecen en los outputs y en el catálogo.

Foundation crea los recursos de datos e identidad según sus proveedores: `files.provider: none` omite S3 de datos; `database.provider: none` omite DynamoDB y exige `auth.provider: none`, que omite Cognito. También se omiten sus entradas del catálogo y permisos. El bucket del frontend y el de artefactos permanecen. Desactivar conserva los datos previamente retenidos; no equivale a borrarlos. Declara la selección en el YAML versionado del producto para que plataforma, foundation y aplicación usen los mismos proveedores en el pipeline. Consulta [recursos opcionales](configuracion.md#recursos-opcionales).

Secuencia de pipeline, para las ramas homónimas `dev` y `main`:

1. **Source** obtiene Git desde CodeConnections.
2. **Tools** usa CodeBuild administrado para crear/verificar la imagen de herramientas del entorno. Así no necesita una imagen que aún no existe.
3. **Foundation** usa esa imagen ECR para desplegar recursos persistentes y certificado, publicando el catálogo de recursos de identidad/datos.
4. **Application** usa herramientas ECR, instala desde los lockfiles de raíz y launcher (`npm ci` y `npm ci --prefix utils/deploy-assistant`), verifica el proyecto y construye la imagen Lambda y el artefacto frontend.
5. **Publish** despliega Lambda/HTTP API/CloudFront con los identificadores reales, sincroniza frontend, espera la invalidación y ejecuta smoke público.

CodePipeline V2 en modo QUEUED serializa ejecuciones por entorno. Las plataformas dev/main y sus imágenes son distintas. No hay builds de PR ni previews. Reejecutar la plataforma no se añade a cada cambio de aplicación: actualiza manualmente la plataforma cuando cambien sus recursos, herramientas seleccionadas o permisos.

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

El pipeline ejecuta `node scripts/aws.mjs foundation` y `node scripts/aws.mjs application`. La publicación requiere `build-metadata.json`, `release/node/apps/frontend/dist/` e imagen backend en el ECR propio con el SHA completo de 40 caracteres. Comprueba proyecto/entorno/revisión del metadata. Para publicar manualmente, selecciona la raíz del artefacto con `WEB_TEMPLATE_BUILD_ARTIFACT`; en CodeBuild se usa primero `CODEBUILD_SRC_DIR_AppArtifact`. `npm run release` por sí solo no genera metadata ni sube imágenes: eso corresponde a `scripts/pipeline-build.mjs backend`. No se despliegan imágenes `synthesis-only` ni catálogos sintéticos; solo sirven para revisar templates.

Antes de desplegar, application contrasta los metadatos públicos del HTML con el artefacto. Después de publicar e invalidar CloudFront, el smoke comprueba proyecto/entorno/revisión esperados en hello, revisión en health y frontend, y disponibilidad/tipo de scripts y hojas de estilo. Para ejecutarlo manualmente: `npm run smoke -- URL proyecto entorno SHA`. El build debe recibir `WEB_TEMPLATE_ENVIRONMENT` y `APP_REVISION` coherentes con el artefacto; el pipeline ya los fija. Este control no sustituye login ni operaciones privadas reales. Durante la secuencia backend → sincronización frontend puede haber una ventana de revisiones mezcladas; si la publicación se interrumpe, completa o recupera ambas partes antes de darla por válida.

La publicación actual usa `s3 sync --delete`, sin asignar `Cache-Control` distinto a HTML y assets, y el frontend utiliza `CACHING_OPTIMIZED` (TTL predeterminado de 24 horas). No conserva los assets de versiones anteriores. Un HTML antiguo en una caché del navegador o proxy puede referenciar archivos ya eliminados incluso después de invalidar CloudFront: [la invalidación no vacía esas cachés](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation.html). Antes de aceptar actualizaciones reales, definir revalidación del HTML y retención de assets durante la compatibilidad/recuperación. El smoke actual consulta la versión publicada y no prueba ese escenario.

El frontend S3/CloudFront tampoco tiene una `ResponseHeadersPolicy`. Las cabeceras CSP, `X-Content-Type-Options` y `Referrer-Policy` configuradas por Hono solo alcanzan la API en este destino; no protegen el documento HTML servido desde S3. Pendiente aplicar y verificar esas protecciones al frontend, incluida su compatibilidad con Lit. Ambas carencias están confirmadas por el código y la síntesis; sus efectos no se han reproducido en AWS real.

El catálogo se transmite como output JSON `ResourceCatalog` de foundation y llega a Lambda en `WEB_TEMPLATE_RESOURCES`, ligado a proyecto/entorno/destino. CDK entrega también `WEB_TEMPLATE_RUNTIME_CONFIGURATION`: composición de despliegue con referencias, sin infraestructura ni acceso de publicación. La compilación y la imagen excluyen montaje y YAML privado. No introduzcas valores secretos en la configuración que sintetiza CDK; Secrets Manager los resuelve en ejecución. La publicación de subconjuntos desde el launcher a AWS sigue pendiente. Cada capa se sintetiza por separado para no exigir a la plataforma un catálogo aún inexistente.

## Imágenes y actualización

La imagen de herramientas usa un tag versionado (`infrastructure.aws.toolsVersion`, inicial `v1`) en el ECR propio. El build calcula la huella de `docker/tools.Dockerfile`: si ya existe ese tag, lo verifica; si la definición cambió, exige incrementar el tag. La imagen Lambda lleva el SHA Git completo. ECR usa tags inmutables. No se utiliza `latest` para decidir qué aplicación publicar.

El SDK y las dependencias se fijan en manifiestos/lockfile. Las imágenes base están declaradas en Dockerfiles; al actualizar herramientas/base Node, incrementa su versión, valida dev y aplica después el cambio a main. Fijar también las bases por digest y registrar sus digests requiere resolverlas mediante una construcción real; su estado se registra en [estado](estado.md).

Solo caducan capas ECR sin etiqueta después de siete días. Se conservan imágenes etiquetadas para rollback; elimina revisiones antiguas explícitamente cuando hayas comprobado cuáles siguen en uso. Los artefactos caducan a treinta días y los logs se conservan un mes. Los buckets tienen versionado.

## API e identidad

CloudFront define `/api` y `/api/*` antes de la ruta frontend. Ambos comportamientos tienen caché desactivada, permiten todos los métodos y transmiten cookies/consulta/cabeceras salvo Host del navegador. El origen es HTTP API → Lambda. La función de reescritura SPA se aplica únicamente al frontend; un error API conserva JSON y su estado HTTP.

El frontend se sincroniza en S3 privado con Origin Access Control. La imagen Lambda contiene API y configuración versionada, sin frontend ni secretos privados. El backend necesita S3 para persistir archivos: el perfil AWS rechaza disco local como almacenamiento persistente.

Cognito tiene un pool por proyecto/entorno, registro con email/verificación y recuperación por email, y un cliente público con código + PKCE. Dev incluye `http://localhost:3000/api/auth/callback`. Añade otros retornos locales/Dinahosting en `cognitoCallbacks` antes de desplegar foundation. Google directo también puede seleccionarse por configuración; añade su secreto lógico al Secrets Manager de la instalación, sin guardar valores en CDK/YAML versionado.

Secrets Manager crea inicialmente un JSON con `demo.signingKey` aleatoria. Si seleccionas Google directo o MySQL/MariaDB, añade `google.clientSecret` o `mysql.connection` mediante un canal privado del servicio. CDK no copia secretos reales desde el equipo ni los introduce en imágenes o artefactos.

## Permisos, recuperación y retirada

Lambda tiene permisos para su tabla/bucket/secreto/logs y un límite de permisos creado por la plataforma. Los builds de capas asumen roles propios de despliegue que solo pueden modificar sus stacks y pasar el rol CloudFormation de esa capa. La ejecución CloudFormation restringe nombres físicos e IAM y limita Route 53 al subdominio del proyecto. AWS asigna IDs de API Gateway y CloudFront; algunos permisos de creación/consulta necesitan un ámbito más amplio dentro de la cuenta. Estos roles no constituyen una frontera equivalente a cuentas AWS separadas. Sus permisos deben verificarse mediante la primera ejecución real; una síntesis no prueba autorización IAM.

Los roles de foundation/certificate/application publican templates en el toolkit compartido bajo `<proyecto>-<entorno>/<capa>/`; platform utiliza el bootstrap estándar. Las políticas restringen nombres, ARNs, dominio y etiquetas donde AWS los admite; algunas consultas/creaciones necesitan `*`. El detalle ejecutable está en [permissions.ts](../infra/src/permissions.ts) y [platform.ts](../infra/src/platform.ts), contrastado por [pruebas IAM](../tests/infra/template.test.mjs).

Al cambiar permisos o límites, actualiza platform de cada entorno afectado antes de redeplegar application. Entre los permisos necesarios están DynamoDB UpdateItem, S3 ListBucket y Cognito DescribeUserPoolDomain; AccessDenied debe corregirse, sin fallback a otro proveedor.

Los recursos persistentes y ECR tienen Retain. Eliminar un stack no borra sus datos y tampoco elimina la zona/toolkit. Para reconstruir stacks retirados con recursos retenidos, utiliza importación/reconciliación de CloudFormation; no intentes recrear el mismo nombre sin inventario previo. Los clientes/dominios Cognito, rutas y distribución son configuración de aplicación que habrá que recuperar junto al pool.

La política HTTPS del bucket de ficheros también tiene Retain al eliminar o reemplazar foundation. Así se conserva su protección junto a los datos y CloudFormation no necesita eliminar esa política con el rol de ejecución. Retirar los datos y su política requiere el inventario y la identidad externa de la modalidad de eliminación completa; no se amplían los permisos del runtime ni se elimina esa protección al conservar datos.

Para rollback conserva el SHA de imagen y artefacto frontend del mismo commit, redepliega application y vuelve a publicar ese frontend. Si también cambió infraestructura, revisa primero el diff: volver a una revisión de aplicación no revierte por sí solo los cambios persistentes. No hay migraciones automáticas entre proveedores.

Tras publicar, comprueba en navegador login, nota, fichero y HMAC; verifica persistencia, aislamiento dev/main y recuperación de una revisión coherente. Registra la evidencia y las comprobaciones de coexistencia/IAM en [estado](estado.md).

## Diseño del proceso AWS del launcher

**Implementación incremental.** El launcher ofrece **Aprovisionamiento**, **Actualización**, **Test** y **Desmantelamiento**. Ejecuta Git, validación de configuración, herramientas locales, identidad STS y rama remota; el resto del recorrido aparece como pendiente con ejecución deshabilitada. CDK y CodePipeline están implementados por separado. Saltar permite explorar los siguientes pasos, pero no acredita operaciones ni crea recursos.

El aprovisionamiento creará todos los recursos propios del proyecto/entorno, incluidos los CodePipeline independientes de dev/main. Cuenta, zona DNS y toolkit CDK son dependencias compartidas existentes; si falta el toolkit, se indicará su preparación como administración de cuenta. Se podrá preparar uno o ambos entornos con planes independientes; se recomienda aceptar dev antes de publicar main, aunque se puede elegir main directamente. Después, los commits a las ramas remotas dev/main publicarán automáticamente, también con el launcher cerrado.

La validación usa las capas guardadas y el mismo cargador que CDK: comprueba dominio, cuenta/región, secreto autorizado y ausencia de marcadores de cuenta/zona/repositorio. Funciona con catálogo tentativo y muestra solo proyecto, entorno, cuenta, región, URL y repositorio; no acredita IAM ni existencia de recursos. Las herramientas se comprueban con Node >= 22.16, npm, lockfile, dependencias de aplicación/launcher y versiones de Git/AWS CLI v2; los procesos reciben un entorno sin credenciales. No instala herramientas ni inicia sesión. El siguiente incremento es comprobar DNS y bootstrap CDK.

### Identidad AWS desde el launcher

En **AWS → Configuración → Selección y acceso**, guarda el nombre del perfil AWS CLI/SSO (`credentials.profile`); vacío selecciona explícitamente `default`. El launcher admite nombres de hasta 128 caracteres, sin espacios ni caracteres de control. En **Proceso → Comprobar la identidad AWS**, consulta [GetCallerIdentity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html) en la región del YAML, exige que la cuenta coincida y muestra cuenta, ARN del principal, perfil y región utilizada. El éxito acredita identidad, no permisos para desplegar ni existencia de DNS/bootstrap.

AWS CLI gestiona los perfiles, sus roles y las sesiones: el launcher no abre ficheros de credenciales ni conserva claves/tokens. La consulta no hereda claves AWS de variables de entorno ni endpoints alternativos; conserva las rutas estándar seleccionadas mediante `AWS_CONFIG_FILE`/`AWS_SHARED_CREDENTIALS_FILE`, proxy y CA. Sin un perfil aplicable, falla en vez de usar otra identidad. Los campos antiguos `credentials.rolearn` y `credentials.sessionname`, si están presentes, deben vaciarse: el rol/sesión se configura en el propio perfil CLI.

Si falta o caduca el acceso, el paso falla con instrucciones saneadas. Para SSO, renovar desde la terminal privada con `aws sso login --profile "mi-perfil"` y repetir, según la [guía oficial SSO](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html). No hay login automático ni lectura de secretos de aplicación. Cada repetición consulta STS de nuevo y retira el resultado anterior si falla; cambiar cuenta, región, perfil o checkout durante la consulta descarta el resultado. La respuesta CLI completa y sus errores no se incorporan a la consola ni al estado del navegador.

### Rama remota desde el launcher

**Comprobar la rama remota**, disponible en Aprovisionamiento y Actualización, exige que `origin` corresponda a `infrastructure.aws.repository.owner/name`. Admite GitHub por HTTPS sin credenciales en la URL, `git@github.com:owner/repo.git`, SSH con `github.com` y SSH con `ssh.github.com:443`. Los alias SSH de host no se resuelven en este primer incremento; configura una URL admitida para esta comprobación.

Consulta la referencia exacta `refs/heads/main` o `refs/heads/dev` mediante [git ls-remote](https://git-scm.com/docs/git-ls-remote), sin fetch/pull/push ni cambios de rama. La rama debe existir y su SHA completo de 40 caracteres debe coincidir con `HEAD`; una rama local auxiliar se contrasta contra dev. El checkout debe estar limpio, aunque se haya aceptado continuar con cambios en el paso inicial de Git. Si hay cambios o commits sin publicar, guardarlos en un commit y sincronizar la rama remota desde la terminal; el launcher no lo hace automáticamente.

El resultado muestra repositorio, rama remota, SHA y rama local. Cada repetición retira el resultado anterior y consulta de nuevo; cambios en checkout, `origin` o repositorio YAML durante la consulta descartan el resultado. El acceso usa las credenciales gestionadas por Git y OpenSSH en modo no interactivo, con agente SSH si está disponible, sin copiar claves/tokens a AWS ni al navegador. Las claves de host nuevas o cambiadas se contrastan desde la terminal privada; el launcher exige su verificación. Un fallo muestra instrucciones saneadas, sin publicar URLs con credenciales ni la salida original de error. El acceso Git local no acredita que CodeConnections esté autorizado.

### Etapas de aprovisionamiento

| Etapa            | Operación y condición para continuar                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| 0. Git local     | Comprobación inicial ya implementada: limpio continúa; cambios requieren consentimiento vigente             |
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
| 13. Aceptación   | Cognito, nota, fichero, HMAC, persistencia, recuperación y aislamiento reales                               |

Runtime y Build pueden solaparse tras Foundation; ambos deben terminar antes de Publish. No se duplicarán ejecuciones ni se adoptará otra revisión silenciosamente. En AWS, una rama local distinta de main no demuestra que su commit esté en la rama remota dev.

**Actualización** sigue el pipeline existente. Solo incorpora revisión/despliegue de platform cuando cambian plataforma, IAM o toolsVersion. Código ordinario reutiliza secretos compatibles; cambios de referencias o valores requieren una generación nueva.

**Test** verifica configuración, identidad y recursos existentes, smoke de la revisión publicada y aceptación manual. No crea recursos, publica secretos ni inicia ejecuciones; obtiene el SHA esperado de la publicación, sin presuponer el HEAD local.

### Runtime y fuente de secretos

El almacén unificado alimentará las generaciones AWS con las mismas dependencias de runtime que Local/Dinahosting, incluidas referencias en strings y nombres antiguos Google/MySQL/demo; se excluye el acceso de publicación. Secrets Manager cifra el subconjunto y Lambda lo consulta mediante IAM, sin sobre file ni contraseña de apertura.

El navegador seleccionará entradas del almacén desbloqueado y guardado. Un worker local dedicado recibirá únicamente ese subconjunto en memoria y lo enviará mediante SDK a un ARN validado para cuenta/región/proyecto/entorno. No recibirá la clave maestra ni el almacén completo; no habrá valores en argumentos, variables de build, archivos temporales, logs, errores, CloudFormation ni artefactos. AWS usará la cadena de credenciales del perfil/SSO, sin guardarlas como secretos de aplicación.

Cada preparación creará una versión pendiente con generación e idempotencia; un manifiesto sin valores conservará ARN, versión, nombres y revisión/configuración. Publish comprobará compatibilidad con el commit y fijará versionId en WEB_TEMPLATE_RUNTIME_CONFIGURATION. Actualmente AwsSecrets consulta AWSCURRENT: hace falta ampliar esquema/proveedor para [leer una versión concreta](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_GetSecretValue.html).

La [escritura con ClientRequestToken](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_PutSecretValue.html) permitirá reconciliar resultados ambiguos sin generar versiones en cada reintento. Publish coordinará promoción y registro; se conservarán las versiones necesarias para rollback con retención acotada. Preparar valores nuevos no alterará el runtime publicado. Foundation creará el contenedor, dejando de generar demo.signingKey en este flujo; las instalaciones antiguas que usan AWSCURRENT necesitan transición explícita.

Entre Application y Publish se añadirá una comprobación real: con generación compatible continúa automáticamente; si falta, falla indicando los nombres pendientes, sin desplegar application. Tras preparar secretos se reintenta esa etapa de la misma ejecución. No habrá aprobación manual por commit ni una pausa ficticia dependiente del navegador.

### Desmantelamiento

Retirará dev, main o ambos mediante inventarios independientes. Excluye almacén local, zona Route 53, toolkit CDK y conexiones Git externas compartidas. Una CodeConnection propia creada por platform sí se retira.

| Modalidad                           | Resultado                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Conservar datos**, predeterminada | Eliminar stacks/servicios de ejecución y conservar recursos Retain: datos, usuarios, secreto, imágenes, artefactos, logs y certificado. Enumerar identificadores y costes restantes                                |
| **Eliminar recursos y datos**       | Además, eliminar los retenidos aprobados, incluidas versiones/marcadores de buckets e imágenes ECR. Programar el secreto para eliminación con periodo de recuperación; distinguir eliminación completa y pendiente |

Secuencia:

1. Consultar STS, stacks, IDs físicos, pertenencia, dependencias y ejecuciones, sin leer secretos.
2. Presentar y confirmar un plan concreto de cuenta/proyecto/entornos, modalidad y recursos a eliminar/conservar. Para eliminar datos, indicar pérdida y copias externas.
3. Desactivar disparadores y bloquear transiciones; detener ejecuciones activas/en espera y esperar CodeBuild/CloudFormation. Refrescar el inventario dentro del alcance confirmado.
4. Retirar application y esperar eliminación de CloudFront, API, Lambda y DNS propios.
5. Retirar foundation/certificate respetando Retain.
6. Retirar platform al final, manteniendo los roles de las otras capas hasta terminar.
7. Conservar los retenidos o eliminar exclusivamente los aprobados usando una identidad externa que sobreviva a platform.
8. Verificar eliminados, conservados, pendientes y fallidos; no declarar retirada completa con operaciones activas.

Consultar/preparar planes es de lectura. La confirmación precede a la primera modificación remota; cambios que amplíen el alcance requieren revisión. No se borran recursos por prefijo solamente. Si hay un fallo, se reanuda desde el estado real y no se reactivan publicaciones automáticamente.

Se usará [Stop and wait](https://docs.aws.amazon.com/codepipeline/latest/userguide/pipelines-stop.html), comprobando también los servicios subyacentes; abandonar no espera sus acciones. [Retain conserva recursos al eliminar stacks](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html): reinstalar exige importación/reconciliación, no recrear nombres ocupados. Conservar Cognito no conserva necesariamente cliente/dominio; se registran para reconstruirlos. La [eliminación programada del secreto](https://docs.aws.amazon.com/secretsmanager/latest/userguide/manage_delete-secret.html) también debe resolverse antes de reutilizar su nombre. La retirada no cambia permanentemente las políticas de retención de las instalaciones normales.

### Estado, recuperación y fases de implementación

La cabecera mostrará entorno, cuenta/región, URL, SHA esperado/publicado y ejecución. Estados: pendiente, listo, ejecutando, esperando acción externa, completado y fallido. Sesión caducada, referencia ausente y error de stack/pipeline nunca se acreditan como completados. Cambiar cuenta/configuración/entorno/generación/SHA invalida planes afectados.

Se persistirán solo identificadores públicos y resultados saneados para retomar seguimiento tras reiniciar el launcher. Cerrar el navegador no cancela AWS; dejar de seguir y detener una ejecución son acciones distintas. Recuperar una publicación requiere imagen, frontend, snapshot y versión de secretos coherentes; no revierte datos/foundation.

Orden de implementación:

1. Controlador y vista de las cuatro operaciones; planes/estados y pruebas simuladas; sin credenciales se explora con ejecución deshabilitada.
2. Identidad, configuración, toolkit, síntesis y diff; consultas acotadas a cuenta/proyecto/entorno.
3. Plataforma, autorización Git y seguimiento/reintento por SHA.
4. Generaciones en Secrets Manager, permisos y control previo a Publish.
5. Desmantelamiento con inventario, detención, retención/eliminación y recuperación parcial.
6. Smoke/aceptación real dev, después main y coexistencia. Probar retirada/reinstalación con datos ficticios antes de eliminar datos reales.

Pruebas: cuenta o rama incorrecta, cambios de plan, conexión pendiente, fallos de stacks/pipeline, resultados ambiguos, referencias ausentes, aislamiento, ausencia de secretos en salidas, catálogos sintéticos rechazados y recursos compartidos protegidos. Este diseño no modifica todavía los stacks/scripts ni añade un comando de retirada.
