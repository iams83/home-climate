# AWS: creación por capas y publicación

La infraestructura está definida en CDK TypeScript y se valida mediante síntesis sin credenciales. Los datos de ejemplo no sirven para desplegar. La primera ejecución real sigue pendiente; consulta [estado](estado.md). El contrato YAML está en [configuración](configuracion.md).

Para ejecutar preparación, primera publicación y actualizaciones en orden, sigue el [checklist AWS](deployment/aws.md). CodeBuild aporta el SHA de Source como revisión explícita; el build lo guarda en el HTML y paquetes, y Lambda lo contrasta con su `APP_REVISION` al arrancar.

En el [asistente](../utils/deploy-assistant/README.md), AWS comparte el editor YAML y el fichero cifrado de despliegue. Su configuración selecciona dev/main desde Git, sin selector adicional. YAML privado y catálogo son ficheros locales seleccionados; sin catálogo real, la mezcla se marca tentativa con recursos ilustrativos solo en memoria. Los campos de perfil CLI/SSO, rol y sesión se pueden guardar cifrados, pero su uso es provisional: el proceso y los secretos remotos siguen simulados y no conectan a AWS. Cuenta, región, zona y repositorio permanecen en YAML.

## Preparación del fork y de la cuenta

Personaliza el marcador antes de crear recursos. Usa un nombre de hasta 27 caracteres para que proyecto-main quepa en el límite de 32. En `config/destinations/aws.yaml` completa la cuenta de doce dígitos, región, zona Route 53 existente y repositorio GitHub. La cuenta/región son comunes a dev/main; la zona compartida predeterminada es `lavandadev.net`. Cambia también las URL en `config/deployments/{dev,main}/aws.yaml` si cambias la zona.

El primer destino CloudFront usa la raíz del dominio, con API en `/api`. Main publica `web-template-project.lavandadev.net`; dev publica `web-template-project-dev.lavandadev.net`. La API no tiene un subdominio adicional.

El editor y CDK comparten la validación del dominio, HTTPS/raíz, límite de nombres y cuenta/región comunes. Completa los ajustes de runtime en las capas públicas versionadas antes del build: la imagen Lambda solo contiene esas capas y recibe el catálogo desde CloudFormation. Un YAML privado local seleccionado para una vista previa o para CDK no se incorpora ni se aplica automáticamente a Lambda. Los valores secretos se gestionan en Secrets Manager.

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

Secuencia de pipeline, para las ramas homónimas `dev` y `main`:

1. **Source** obtiene Git desde CodeConnections.
2. **Tools** usa CodeBuild administrado para crear/verificar la imagen de herramientas del entorno. Así no necesita una imagen que aún no existe.
3. **Foundation** usa esa imagen ECR para desplegar recursos persistentes y certificado, publicando el catálogo de recursos de identidad/datos.
4. **Application** usa herramientas ECR, instala desde lockfile, verifica el proyecto y construye la imagen Lambda y el artefacto frontend.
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

El catálogo se transmite como output JSON `ResourceCatalog` de foundation. El proceso de publicación lo lee mediante CloudFormation y lo entrega a Lambda en `WEB_TEMPLATE_RESOURCES`, acompañado de proyecto/entorno/destino. No contiene valores secretos. También se guarda una copia local generada después de desplegar foundation. Cada capa se sintetiza por separado para no exigir a la plataforma un catálogo aún inexistente.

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

Los roles propios de despliegue publican también sus templates CDK en el bucket bootstrap compartido, bajo `<proyecto>-<entorno>/<capa>/`. El sintetizador fija ese rol y prefijo; foundation/certificate/application no dependen del rol estándar de publicación de archivos. La plataforma inicial sigue utilizando el bootstrap estándar. El permiso runtime DynamoDB incluye UpdateItem para las escrituras incondicionales atómicas.

El rol Lambda y su límite de permisos incluyen ListBucket sobre el bucket de ficheros propio, separado de GetObject/PutObject/DeleteObject sobre sus objetos. S3 puede así devolver NoSuchKey cuando falta un fichero; AccessDenied sigue siendo un error de proveedor. Foundation autoriza DescribeUserPoolDomain en una declaración separada sobre `*`, sin condiciones de etiquetas que esa consulta no admite; las operaciones restantes sobre dominios mantienen el ámbito userpool. Si ya hay stacks desplegados, actualiza platform en dev/main para aplicar el límite y los permisos CloudFormation, y redepliega application para actualizar el rol Lambda.

La creación ACM se autoriza sobre `*`, limitada por dominio, validación DNS y etiquetas de proyecto/entorno. La creación de distribuciones y funciones CloudFront usa `*` con etiquetas; OAC requiere `*` y no admite esas condiciones de pertenencia. Las operaciones sobre recursos existentes conservan sus ARNs acotados. Las pruebas comprueban estas políticas y los manifiestos de publicación en ambas regiones, pero su autorización efectiva sigue pendiente en AWS.

Los recursos persistentes y ECR tienen Retain. Eliminar un stack no borra sus datos y tampoco elimina la zona/toolkit. Para reconstruir stacks retirados con recursos retenidos, utiliza importación/reconciliación de CloudFormation; no intentes recrear el mismo nombre sin inventario previo. Los clientes/dominios Cognito, rutas y distribución son configuración de aplicación que habrá que recuperar junto al pool.

Para rollback conserva el SHA de imagen y artefacto frontend del mismo commit, redepliega application y vuelve a publicar ese frontend. Si también cambió infraestructura, revisa primero el diff: volver a una revisión de aplicación no revierte por sí solo los cambios persistentes. No hay migraciones automáticas entre proveedores.

Tras publicar, comprueba en navegador login, nota, fichero y HMAC; verifica persistencia, aislamiento dev/main y recuperación de una revisión coherente. Registra la evidencia y las comprobaciones de coexistencia/IAM en [estado](estado.md).
