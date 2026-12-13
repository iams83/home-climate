# Estado y próximos pasos

Revisado el **18 de noviembre de 2026**. [Arquitectura](arquitectura.md) define decisiones y [configuración](configuracion.md), el contrato de ejecución. Cada fork conserva su evidencia y aceptación en `product/docs/`; el historial pertenece a Git.

## Implementado

- Identidad proyecto/entorno/revisión, OIDC Google/Cognito, sesiones persistentes, Origin/CSRF y API keys con permisos explícitos. Los transportes admiten verificadores de credenciales del producto, revalidación y fecha de autenticación para operaciones sensibles. [Contrato](autenticacion.md).
- Documentos API 2 con claves compuestas, consultas ordenadas, revisiones, TTL, consumo atómico y transacciones idempotentes en SQLite, MySQL/MariaDB y DynamoDB. Ficheros disco/S3 y secretos cifrados/Secrets Manager; recursos opcionales explícitos.
- Producto aislado, demo generada mediante `fork:init`, transportes unificados de WebSocket (emulación Node en Local/Dinahosting y API Gateway WebSocket en AWS) y HTTP/SSE, con bundles Node/Passenger y Lambda. El protocolo y la coordinación de cada producto permanecen fuera del núcleo.
- Deploy Assistant Local/Dinahosting con generaciones, procesos, planes y SFTP; Configuración puede probar MySQL y consultar el fingerprint SFTP sin autenticación. [CLI por ID/cursor](../utils/deploy-assistant/CLI.md) y tokens temporales de 1/4/8 horas o 3/7 días. Los canales privados conservan los secretos fuera del contexto del agente.
- Puente LAN Local gestionado por el servidor con `runtime.lanHost`; arranque con rollback, cierre conjunto y smoke sobre ambos orígenes. [Acceso LAN](desarrollo-local.md#acceso-desde-la-lan).
- AWS comprueba Git, identidad, DNS, bootstrap, pruebas y revisión de cambios. Platform requiere confirmación y registra su trabajo por ID. El launcher sigue el pipeline por SHA e ID, prepara las entradas necesarias en Secrets Manager y reintenta Publish tras verificar el diccionario. La autorización inicial de GitHub se hace en CodeConnections. Test y retirada tienen pasos pendientes. [Operación AWS](aws.md).
- La base versionada permite habilitar o deshabilitar Local, Dinahosting y AWS por proyecto. El asistente y el empaquetado aplican esa selección, y AWS publica su frontend desde `release/frontend`. [Destinos habilitados](configuracion.md#destinos-habilitados).

El snapshot vigente contiene `deployment` y `configuration`; las referencias usan `${deployment.environment}` y `${secret.nombre}`. La API de extensión es mayor 2. Regenera runtime y paquete al actualizar estos contratos; no se convierten formatos retirados ni se leen, importan o modifican datos privados.

## Verificación

Tools prepara por sí mismo el cargador de configuración que necesita antes de consultar ECR. Una ejecución local desde un checkout temporal sin `node_modules` ni `dist` instaló desde el lockfile, compiló y se detuvo con `DESTINATION_DISABLED` al usar una base de prueba con AWS deshabilitado. Pasaron las 14 pruebas de infraestructura y la síntesis de dev y main. Queda comprobar la etapa Tools con la revisión corregida en CodeBuild.

El runner de las suites limita la concurrencia a cuatro archivos. Las pruebas
que compilan forks temporales comparten recursos con las demás; el límite evita
que la carga agote su plazo de ejecución, sin ampliar los timeouts ni omitir
pruebas. Se aplica también a `npm run check` y a la revisión AWS del launcher.

La prueba de actualización del fork reconcilia el lockfile con
`npm install --prefer-offline --ignore-scripts --no-audit --no-fund`.
`npm ci` puede almacenar los tarballs sin los metadatos que necesita esa
reconciliación: una caché temporal aislada reprodujo `ENOTCACHED` en offline y
completó la instalación permitiendo consultar el registro. No se exige una caché
preparada para ejecutar la prueba en CodeBuild.

Las pruebas de interfaz cubren el acceso directo a las vistas por destino desde el panel de despliegues.

La cobertura de destinos habilitados incluye la precedencia del fork, el rechazo de operaciones directas en el asistente, el inventario común y el estado vacío. La prueba de empaquetado ejecutó cada destino como único habilitado y comprobó la retirada de artefactos obsoletos. La entrada CDK rechaza AWS deshabilitado en dev y main antes de generar un ensamblado. Queda verificar una publicación con el nuevo artefacto de frontend en AWS.

La secuencia **Ejecutar plan** de AWS tiene pruebas simuladas de comprobaciones en orden, pausa y continuación tras confirmar Git y plataforma, detención tras la operación en curso y bloqueo al fallar o alcanzar un paso pendiente. También cubren la preparación de secretos tras Foundation, el seguimiento por SHA e ID, el reintento de Publish condicionado a las claves vigentes y la aceptación manual tras el smoke. Las pruebas del diccionario verifican reejecución idempotente, conflictos, reutilización con `-` y una promoción concurrente de `AWSCURRENT`.

El cambio de preparación de secretos pasó `npm run check` y `npm run aws:synth` en `dev` y `main`. La publicación de main completó la comprobación previa de Publish y el usuario confirmó su funcionamiento, incluida la autenticación, el 17 de noviembre.

El gestor de secretos tiene pruebas con datos ficticios para el árbol por nombre lógico, la búsqueda, las referencias pendientes y el menú contextual con plegado y borrado confirmado, además de la vista de ficheros adicionales.

Las pruebas del inventario confirman que `global.demo.signingKey` aparece en los seis perfiles versionados y que el secreto de Google directo corresponde a AWS main. El inventario solo pide el identificador del cliente si el montaje lo referencia como secreto. La interfaz verifica el estado de las entradas guardadas sin uso y lo actualiza al releer las capas. `npm run check` y `npm run aws:synth` pasaron en `dev` y `main`. Las referencias nuevas requieren preparar los valores y, para Local/Dinahosting, generar el runtime de nuevo.

La limpieza final de Dinahosting verifica la selección de Passenger y comunica las generaciones eliminadas al cliente. Las pruebas con SFTP y almacén ficticios verifican la retirada de claves en la web y en el CLI, su alcance por entorno, la conservación de la clave vigente y el reintento tras un inventario incierto o un conflicto de guardado.

Base genérica verificada con Node **24.22.3** y npm **12.2.2**, sin modo de desarrollo del núcleo, perfiles privados ni SQL externo. La demo de plantilla se comprueba independientemente del negocio de Argos.

| Comprobación                 | dev                                                                | main                                                               |
| ---------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Frontera, TypeScript y build | Correctos                                                          | Correctos                                                          |
| Aplicación y launcher        | 447 pruebas: 446 correctas, SQL externo omitido                    | 447 pruebas: 446 correctas, SQL externo omitido                    |
| Infraestructura              | 13 correctas                                                       | 13 correctas                                                       |
| Empaquetado                  | 9 pruebas: 8 correctas, rechazo de producto solo Node no aplicable | 9 pruebas: 8 correctas, rechazo de producto solo Node no aplicable |
| Síntesis CDK                 | Cuatro stacks                                                      | Cuatro stacks                                                      |

`npm run check` y `npm run aws:synth` pasaron en ambos entornos. Se mantuvo una revisión explícita fija durante cada build/prueba. Ambas pruebas Lambda HTTP se ejecutaron y pasaron en la demo. Los enlaces locales de las guías también se comprueban.

El pipeline sintetizado configura el clon Git completo y permisos sobre la conexión seleccionada. La prueba de un fork con Git real verifica el paquete Lambda y su identidad. Rechaza un SHA distinto, rutas ajenas al paquete y assets de frontend enlazados que faltan del artefacto. Con Docker y ECR simulados se comprobó la construcción desde `release/aws`, la reutilización de una imagen con la misma huella y el rechazo de una huella distinta. Queda ejecutar el pipeline actualizado en AWS con un fork de prueba.

Las regresiones WebSocket en loopback verifican el orden de los hooks, el cierre durante el alta y la continuidad de otra conexión tras un fallo. El transporte OIDC simulado verifica la rotación dentro de la misma instancia y el rechazo cuando el almacén falla. El callback HTTP devuelve 503 en ese caso y consume el estado una sola vez.

Las pruebas HTTP verifican `404 API_NOT_FOUND` en métodos y rutas desconocidos, incluso con credenciales presentes, y el rechazo de colisiones de transportes con rutas fijas o parametrizadas. Las pruebas de health cubren la reutilización temporal y la recuperación de una comprobación vencida sin duplicar la operación pendiente. Las lecturas concurrentes de secretos comparten el trabajo en curso y el sobre local usa derivación asíncrona de clave.

La cobertura incluye contrato de documentos y concurrencia simulada, sesiones, scopes, credenciales persistentes del producto, identidad de errores entre bundles, LAN HTTP/WS y CSRF, generaciones y tokens del CLI, recuperación SFTP/Passenger y comprobaciones previas AWS. SQLite/disco y sockets loopback se prueban en temporales. OIDC, DynamoDB, MySQL y consultas AWS usan transportes simulados; síntesis y pruebas no acreditan IAM efectivo, hosting ni hardware.

El diagnóstico de cambio de huella SFTP muestra la esperada y la recibida sin modificar la configuración. Verificado con un servidor SSH real en loopback: rechazo antes de autenticar y sin escrituras, y conexión/copia con la huella correcta. Los errores de autenticación y red conservan el mensaje general sin revelar la causa interna. Esta comprobación no acredita la huella ni la conexión del hosting real.

AWS empieza Aprovisionamiento/Actualización por Git y rama remota. Git real y la interfaz verifican continuación con cambios tras consentimiento, cancelación, omisión con comprobación local e invalidación ante otra edición de igual tamaño. Las pruebas HTTP comprueban que Revisión y Plataforma reutilizan el consentimiento vigente y conservan la marca SHA-dirty, mientras el commit remoto sigue siendo el origen de CodePipeline.

La plataforma AWS del launcher está verificada con transportes simulados para dev/main: ensamblado y revisión vigentes, confirmación, comprobación de identidad/Git/bootstrap, bloqueo ante cambios locales/remotos, peticiones repetidas y recuperación del registro tras reiniciar sin reenviar CDK. Las pruebas HTTP comprueban Origin/CSRF, campos y bloqueo durante el trabajo; la interfaz comprueba confirmación, progreso y resultado. Fallos, rollback, consultas inciertas y plantillas distintas no acreditan el despliegue. Esta cobertura simulada no crea recursos ni acredita permisos efectivos de la aplicación en una cuenta AWS. El diagnóstico distingue creación terminada de verificación pendiente, clasifica errores sin salida original y presenta eventos recientes del stack. Una nueva revisión de la misma plantilla reconoce el trabajo anterior sin otro CDK deploy; un cambio real conserva la comprobación de bootstrap antes de escribir. La interfaz separa fallos previos al envío del intento actual y resultados de revisiones anteriores.

La plataforma configurada `web-template-main-platform` en `eu-west-1` quedó inicialmente en `CREATE_COMPLETE`. La comprobación confirmó la coincidencia de la plantilla con la revisión y recuperó el trabajo del launcher como `succeeded` sin reenviar CDK. CDKToolkit se verificó en `CREATE_COMPLETE` con versión pública 32 en `eu-west-1` y `us-east-1`.

El primer intento de `web-template-main` (`a110ba32-0025-4e18-a480-4272580bd9da`, del 2 de noviembre) falló en `Source / Git` cuando la conexión estaba pendiente. Tras autorizar GitHub, el 15 de noviembre `Tools` falló al resolver `public.ecr.aws/codebuild/standard:7.0`. El repositorio ECR de herramientas estaba vacío. El commit `cd5f34f` fijó por digest la base pública CodeBuild Amazon Linux 2023 `linux/amd64` y se publicó en `main` y en la nueva rama `dev`. En la ejecución `f967ce5b-8782-431c-9418-f59aacc529f5`, CodeBuild terminó `Tools` en `SUCCEEDED` y publicó `v1` en el ECR de `main`. La plataforma de `dev` requiere su propio aprovisionamiento.

En esa ejecución, el primer intento de `Foundation` creó `web-template-main-foundation` y su recurso de Secrets Manager. El stack `web-template-main-certificate` en `us-east-1` terminó en `ROLLBACK_COMPLETE` tras un `AccessDenied` de `acm:RequestCertificate` y el certificado quedó sin ID físico. Mediante AWS CLI se aplicó un change set que solo modificó la política IAM del rol de certificate y se eliminó el stack fallido tras comprobar su inventario. El reintento en la misma ejecución terminó en `Succeeded`; se comprobó el mismo ID del stack de datos, el nuevo `certificate` en `CREATE_COMPLETE` y el certificado de `web-template.lavandadev.net` en `ISSUED`, con exportación desactivada.

`Application` completó la compilación. El primer intento de `Publish` terminó con `application` en `ROLLBACK_FAILED` por `iam:GetRole` e `iam:DeleteRole` sobre el nombre del rol de runtime antes de existir. Se comprobó la ausencia del rol, el bucket web y el grupo de logs. Un change set de `platform` añadió únicamente esas dos acciones sobre el nombre exacto de main. AWS CLI retiró el stack fallido y reintentó `Publish` con los artefactos de la misma ejecución.

El siguiente intento llegó a crear recursos de application y falló al etiquetar el stage por defecto de HTTP API. El proveedor de CloudFormation declara `apigateway:TagResource` y `apigateway:UntagResource`; un segundo change set de `platform` los acotó a la colección de stages y a `$default`. El rollback dejó retenidos el bucket web y el grupo de logs. AWS CLI retiró el stack en rollback e importó ambos recursos con sus IDs lógicos originales antes de reintentar `Publish` en la misma ejecución.

El 15 de noviembre `Publish` terminó en `Succeeded` para la revisión `cd5f34ff1755e882ba5cb2fe340829753e536e40`. `application` quedó en `UPDATE_COMPLETE` con Lambda y CloudFront creados y conservó los stacks foundation y certificate. Un smoke independiente verificó la URL `https://web-template.lavandadev.net`, la identidad y revisión de frontend/API, health y assets. El perfil publicado tiene autenticación, documentos y ficheros en `none`.

`main` publica Google directo y DynamoDB en la revisión `6320869abb464392509e1085b7aa58ec18e0e658` (ejecución `c679ce27-eef8-4173-87ec-4b758aa526ed` en `Succeeded`). `platform` quedó en `UPDATE_COMPLETE` con permisos limitados a `web-template-main-documents-v2`. La tabla se verificó `ACTIVE` con claves `pk/sk`. Pasó un smoke independiente y `/api/auth/login` devolvió HTTP 302 hacia Google con PKCE S256 y el callback `https://web-template.lavandadev.net/api/auth/callback`. La prueba de empaquetado Lambda usa configuración y catálogo ficticios independientes del perfil publicado.

`main` habilitó S3 de ficheros en la revisión `71ddb0ab65908f5947469e9d9bc1e1c4e6315ab3` (ejecución `fb14dfc4-e1bb-4f75-89b4-d68458ab51be` en `Succeeded`). `foundation` creó `web-template-main-files-423733189921` en `eu-west-1`. Se verificaron acceso público bloqueado, política no pública, cifrado AES256 y versionado. El smoke independiente pasó, health devolvió `files: OK` y `/api/product/file` devolvió HTTP 401 sin sesión. El simulador IAM autorizó `GetObject`, `PutObject` y `DeleteObject` al rol de runtime sobre un objeto del bucket.

El 16 de noviembre `main` publicó la revisión `d23bc49ceb747bcb4347c35098df252d89f8d041` con las cinco etapas en `Succeeded` (ejecución `16a73091-cd56-4fd9-8b4e-fb32411a2dab`). CloudFormation creó las rutas WebSocket y actualizó CloudFront. El dominio público sirvió la revisión, `Cache-Control: no-cache` en raíz y ruta SPA, CSP, `nosniff` y `Referrer-Policy: same-origin`. El JavaScript de la revisión anterior conservó HTTP 200. API Gateway rechazó el handshake anónimo con HTTP 401. El usuario confirmó el eco desde el navegador tras entrar con Google, acreditando el callback y la sesión real. También confirmó que el texto guardado en el fichero privado de S3 reapareció al recargar. La suite `npm run check` pasó en ambos entornos y se sintetizaron los cuatro stacks de cada uno.

El mismo día se aprovisionó `web-template-dev-platform` reutilizando la conexión GitHub disponible. La primera ejecución de `dev` (`c607d687-c685-4286-825a-43cd25298135`) publicó la misma revisión con las cinco etapas en `Succeeded`. Se crearon foundation, certificado y aplicación. En `https://web-template-dev.lavandadev.net` se verificaron la revisión, las cabeceras de seguridad y caché, la redirección a Cognito con el callback de dev y el HTTP 401 sin sesión para WebSocket y ficheros. Queda pendiente la aceptación autenticada de Cognito en `dev`.

El 17 de noviembre, main quedó publicado con las referencias vigentes `aws.main.google.clientSecret` y `global.demo.signingKey`. En la revisión `8406dd3`, health devolvió HTTP 200 con todos los recursos en `OK`. Tras diagnosticar en CloudWatch el rechazo del cliente OAuth, el commit `6075db0` corrigió el identificador público del cliente en el perfil AWS de main. El usuario confirmó que AWS, la autenticación y el conjunto de funciones ya funcionan. Se registra como aceptación funcional manual de main.

Las pruebas OIDC simuladas verifican que el callback distingue el código ausente, el rechazo de autorización, el rechazo del cliente o del código y una respuesta inválida. Conserva la respuesta HTTP 400 genérica y registra solo identificadores predefinidos.

La evidencia anterior de Local/Dinahosting no acredita el contrato actual de documentos ni la persistencia tras reiniciar.

### Verificación del checkout `8075d82`

Una copia aislada del commit repitió `npm run check` y `npm run aws:synth` en `dev` y `main` con los resultados de la tabla. Las consultas públicas de `/api/hello` y `/api/health` del 16 de noviembre devolvieron HTTP 200, todos los recursos en `OK` y la revisión anterior `d23bc49` en ambos entornos. [Health de main](https://web-template.lavandadev.net/api/health), [health de dev](https://web-template-dev.lavandadev.net/api/health).

- El validador IAM de las extensiones admite un ARN DynamoDB de otro proyecto cuyo nombre empieza por el mismo prefijo. También admite el comodín sobre ese prefijo. Queda ajustar la comprobación de propiedad del recurso y cubrir estos casos en síntesis.
- La configuración AWS acepta el mismo hostname para `dev` de un proyecto y `main` de otro con el nombre terminado en `-dev`. Queda evitar la colisión en la zona DNS compartida.
- El verificador del artefacto AWS acepta la ausencia de un chunk dinámico y conserva la misma huella si cambia el contenido del JavaScript de entrada. Queda verificar el inventario y el contenido del frontend que se publica.
- En SQLite, una escritura con revisión 1 de un registro borrado puede sobrescribir otro registro creado después con la misma clave y revisión 1. Queda definir la garantía de revisión para productos que reutilizan claves.
- En Node, un socket HTTP actualizado mantiene pendiente el evento `close` hasta cerrar el socket. El servidor de la plantilla inicia el cierre de sus transportes desde ese evento. Queda verificar y corregir el cierre con clientes activos.
- El adaptador HTTP de Lambda acumula el cuerpo SSE hasta que termina el stream. Se reprodujo con un evento emitido y la respuesta pendiente hasta cerrar el stream. Queda precisar el soporte de SSE por destino en la API de extensión.

## Pendientes prioritarios

Queda aceptar el checkout con historial y la construcción desde el bundle verificado en un pipeline AWS real de un fork. Las instalaciones existentes requieren actualizar primero el stack `platform`.

1. Aceptar las instalaciones con el [checklist por destino](deployment/README.md): sesiones, permisos, persistencia tras reinicio y copias/restauración.
2. Verificar MySQL/MariaDB y DynamoDB reales: concurrencia, consultas, transacciones, idempotencia, TTL y permisos sobre el esquema vigente.
3. Operar retención física, caducados y copias/restauración conforme a [desarrollo local](desarrollo-local.md#mysql-y-mariadb-desde-local).
4. Aceptar la preparación de secretos y el reintento en CodePipeline real, y completar Test y retirada desde el launcher.
5. Aceptar la interfaz del launcher en una instalación real: accesibilidad, responsive, almacén y conflictos.

Los cambios del núcleo se revisan, verifican y registran según [forks](forks.md#actualizar-web-template). Cada producto conserva sus fallos y aceptación en `product/docs/estado.md`.
