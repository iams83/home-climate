# Estado y próximos pasos

Revisado el **2 de noviembre de 2026**. [Arquitectura](arquitectura.md) define decisiones y [configuración](configuracion.md), el contrato de ejecución. Cada fork conserva su evidencia y aceptación en `product/docs/`; el historial pertenece a Git.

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

Existe aceptación previa de identidad, zona y toolkit CDK en la instalación configurada; no se ha repetido ni ampliado durante esta integración. La primera publicación AWS y la aceptación dev/main con servicios reales siguen pendientes. La evidencia anterior de Local/Dinahosting tampoco acredita el contrato actual de documentos ni la persistencia tras reiniciar.

## Pendientes prioritarios

1. Aceptar las instalaciones con el [checklist por destino](deployment/README.md): sesiones, permisos, persistencia tras reinicio y copias/restauración.
2. Verificar MySQL/MariaDB y DynamoDB reales: concurrencia, consultas, transacciones, idempotencia, TTL y permisos sobre el esquema vigente.
3. Operar retención física, caducados y copias/restauración conforme a [desarrollo local](desarrollo-local.md#mysql-y-mariadb-desde-local).
4. Cerrar AWS: caché HTML, retención de assets y cabeceras CloudFront, bases Docker por digest, aprovisionamiento del launcher, generaciones de secretos y retirada.
5. Aceptar la interfaz del launcher en una instalación real: accesibilidad, responsive, almacén y conflictos.

Los cambios del núcleo se revisan, verifican y registran según [forks](forks.md#actualizar-web-template). Cada producto conserva sus fallos y aceptación en `product/docs/estado.md`.
