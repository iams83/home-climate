# Estado y próximos pasos

Revisado el **15 de noviembre de 2026**. [Arquitectura](arquitectura.md) define decisiones y [configuración](configuracion.md), el contrato de ejecución. Cada fork conserva su evidencia y aceptación en `product/docs/`; el historial pertenece a Git.

## Implementado

- Identidad proyecto/entorno/revisión, OIDC Google/Cognito, sesiones persistentes, Origin/CSRF y API keys con permisos explícitos. Los transportes admiten verificadores de credenciales del producto, revalidación y fecha de autenticación para operaciones sensibles. [Contrato](autenticacion.md).
- Documentos API 2 con claves compuestas, consultas ordenadas, revisiones, TTL, consumo atómico y transacciones idempotentes en SQLite, MySQL/MariaDB y DynamoDB. Ficheros disco/S3 y secretos cifrados/Secrets Manager; recursos opcionales explícitos.
- Producto aislado, demo generada mediante `fork:init`, transportes Node HTTP/SSE/WebSocket y bundles Node/Passenger y Lambda HTTP. El protocolo y la coordinación de cada producto permanecen fuera del núcleo.
- Deploy Assistant Local/Dinahosting con generaciones, procesos, planes y SFTP; [CLI por ID/cursor](../utils/deploy-assistant/CLI.md) y tokens temporales de 1/4/8 horas o 3/7 días. Los canales privados conservan los secretos fuera del contexto del agente.
- Puente LAN Local gestionado por el servidor con `runtime.lanHost`; arranque con rollback, cierre conjunto y smoke sobre ambos orígenes. [Acceso LAN](desarrollo-local.md#acceso-desde-la-lan).
- CDK/CodePipeline y comprobaciones previas AWS del launcher: configuración, herramientas, STS, Git/rama remota, DNS/bootstrap y pruebas/síntesis/diff. Aprovisionamiento, publicación de generaciones de secretos y retirada desde el launcher siguen pendientes; sus pasos no se presentan como ejecutados. [Operación AWS](aws.md).

El snapshot vigente contiene `deployment` y `configuration`; las referencias usan `${deployment.environment}` y `${secret.nombre}`. La API de extensión es mayor 2. Regenera runtime y paquete al actualizar estos contratos; no se convierten formatos retirados ni se leen, importan o modifican datos privados.

## Verificación

Las pruebas de interfaz cubren el acceso directo a las vistas por destino desde el panel de despliegues.

El gestor de secretos tiene pruebas con datos ficticios para el árbol por nombre lógico, la búsqueda, las referencias pendientes y el menú contextual con plegado y borrado confirmado, además de la vista de ficheros adicionales.

Base genérica integrada y verificada con Node **24.22.1** y npm **11.19.1**, sin modo de desarrollo del núcleo, perfiles privados ni SQL externo. La demo de plantilla se comprueba independientemente del negocio de Argos.

| Comprobación                 | dev                                                                | main                                                               |
| ---------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Frontera, TypeScript y build | Correctos                                                          | Correctos                                                          |
| Aplicación y launcher        | 391 pruebas: 390 correctas, SQL externo omitido                    | 395 pruebas: 394 correctas, SQL externo omitido                    |
| Infraestructura              | 12 correctas                                                       | 12 correctas                                                       |
| Empaquetado                  | 9 pruebas: 8 correctas, rechazo de producto solo Node no aplicable | 9 pruebas: 8 correctas, rechazo de producto solo Node no aplicable |
| Síntesis CDK                 | Cuatro stacks                                                      | Cuatro stacks                                                      |

En dev, aplicación e infraestructura pasaron dentro de `check` y empaquetado mediante `test:release`; main completó `npm run check`. Se mantuvo una revisión explícita fija durante cada build/prueba. Ambas pruebas Lambda HTTP se ejecutaron y pasaron en la demo. Los enlaces locales de las guías también se comprueban.

La cobertura incluye contrato de documentos y concurrencia simulada, sesiones, scopes, credenciales persistentes del producto, identidad de errores entre bundles, LAN HTTP/WS y CSRF, generaciones y tokens del CLI, recuperación SFTP/Passenger y comprobaciones previas AWS. SQLite/disco y sockets loopback se prueban en temporales. OIDC, DynamoDB, MySQL y consultas AWS usan transportes simulados; síntesis y pruebas no acreditan IAM efectivo, hosting ni hardware.

El diagnóstico de cambio de huella SFTP muestra la esperada y la recibida sin modificar la configuración. Verificado con un servidor SSH real en loopback: rechazo antes de autenticar y sin escrituras, y conexión/copia con la huella correcta. Los errores de autenticación y red conservan el mensaje general sin revelar la causa interna. Esta comprobación no acredita la huella ni la conexión del hosting real.

El primer intento de `web-template-main` (`a110ba32-0025-4e18-a480-4272580bd9da`, del 2 de noviembre) falló en `Source / Git` cuando la conexión estaba pendiente. Tras autorizar GitHub, el 15 de noviembre `Tools` falló al resolver `public.ecr.aws/codebuild/standard:7.0`. El repositorio ECR de herramientas estaba vacío. El commit `cd5f34f` fijó por digest la base pública CodeBuild Amazon Linux 2023 `linux/amd64` y se publicó en `main` y en la nueva rama `dev`. En la ejecución `f967ce5b-8782-431c-9418-f59aacc529f5`, CodeBuild terminó `Tools` en `SUCCEEDED` y publicó `v1` en el ECR de `main`. La plataforma de `dev` requiere su propio aprovisionamiento.

En esa ejecución, el primer intento de `Foundation` creó `web-template-main-foundation` y su recurso de Secrets Manager. El stack `web-template-main-certificate` en `us-east-1` terminó en `ROLLBACK_COMPLETE` tras un `AccessDenied` de `acm:RequestCertificate` y el certificado quedó sin ID físico. Mediante AWS CLI se aplicó un change set que solo modificó la política IAM del rol de certificate y se eliminó el stack fallido tras comprobar su inventario. El reintento en la misma ejecución terminó en `Succeeded`; se comprobó el mismo ID del stack de datos, el nuevo `certificate` en `CREATE_COMPLETE` y el certificado de `web-template.lavandadev.net` en `ISSUED`, con exportación desactivada.

`Application` completó la compilación. El primer intento de `Publish` terminó con `application` en `ROLLBACK_FAILED` por `iam:GetRole` e `iam:DeleteRole` sobre el nombre del rol de runtime antes de existir. Se comprobó la ausencia del rol, el bucket web y el grupo de logs. Un change set de `platform` añadió únicamente esas dos acciones sobre el nombre exacto de main. AWS CLI retiró el stack fallido y reintentó `Publish` con los artefactos de la misma ejecución.

El siguiente intento llegó a crear recursos de application y falló al etiquetar el stage por defecto de HTTP API. El proveedor de CloudFormation declara `apigateway:TagResource` y `apigateway:UntagResource`; un segundo change set de `platform` los acotó a la colección de stages y a `$default`. El rollback dejó retenidos el bucket web y el grupo de logs. AWS CLI retiró el stack en rollback e importó ambos recursos con sus IDs lógicos originales antes de reintentar `Publish` en la misma ejecución.

El 15 de noviembre `Publish` terminó en `Succeeded` para la revisión `cd5f34ff1755e882ba5cb2fe340829753e536e40`. `application` quedó en `UPDATE_COMPLETE` con Lambda y CloudFront creados y conservó los stacks foundation y certificate. Un smoke independiente verificó la URL `https://web-template.lavandadev.net`, la identidad y revisión de frontend/API, health y assets. El perfil publicado tiene autenticación, documentos y ficheros en `none`.

La instalación tenía aceptación previa de identidad, zona y toolkit CDK. Siguen pendientes el despliegue de dev y la aceptación con los proveedores opcionales habilitados. La evidencia anterior de Local/Dinahosting tampoco acredita el contrato actual de documentos ni la persistencia tras reiniciar.

## Pendientes prioritarios

1. Aceptar las instalaciones con el [checklist por destino](deployment/README.md): sesiones, permisos, persistencia tras reinicio y copias/restauración.
2. Verificar MySQL/MariaDB y DynamoDB reales: concurrencia, consultas, transacciones, idempotencia, TTL y permisos sobre el esquema vigente.
3. Operar retención física, caducados y copias/restauración conforme a [desarrollo local](desarrollo-local.md#mysql-y-mariadb-desde-local).
4. Cerrar AWS: caché HTML, retención de assets y cabeceras CloudFront, bases de la imagen Lambda por digest, aprovisionamiento del launcher, generaciones de secretos y retirada.
5. Aceptar la interfaz del launcher en una instalación real: accesibilidad, responsive, almacén y conflictos.

Los cambios del núcleo se revisan, verifican y registran según [forks](forks.md#actualizar-web-template). Cada producto conserva sus fallos y aceptación en `product/docs/estado.md`.
