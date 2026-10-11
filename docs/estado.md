# Estado y próximos pasos

Actualizado el **11 de octubre de 2026**. Este es el único seguimiento vigente; el historial de cambios está en Git.

## Resumen

La plantilla hello world está implementada: identidad OIDC, sesión en el repositorio de documentos, comunicación frontend/backend, nota con revisión, fichero privado y prueba HMAC. Los proveedores de documentos son NeDB, MySQL/MariaDB y DynamoDB; local selecciona NeDB y Dinahosting selecciona `mysql`. La CLI de secretos permite crear, actualizar, renovar cifrado, listar, revelar una entrada y borrarla.

**La integración MariaDB real y el flujo web con Google funcionan en `dev/local`.** El siguiente trabajo es publicar en Dinahosting. Los despliegues externos y la aceptación completa siguen pendientes.

Para continuar, lee [README](../README.md), [AGENTS](../AGENTS.md) si eres un agente y solo la guía del destino que vayas a verificar. Los contratos están en [arquitectura](arquitectura.md) y [configuración](configuracion.md); los comandos para reproducir la integración SQL están en [desarrollo local](desarrollo-local.md#mysql-y-mariadb-desde-local).

## Evidencia vigente

Verificación con Node **24.19.0** y npm **11.17.0**; el mínimo declarado es Node 22.16. El check dev seleccionó el entorno explícitamente; main se infirió de la rama Git sin `WEB_TEMPLATE_ENVIRONMENT`. Ambos mantuvieron `APP_REVISION=5515546618364894ba72fab3fb001a42c9f5489f-dirty`, conservada durante build y pruebas. Se excluyeron configuración privada, catálogos y claves reales. Las suites se ejecutaron fuera del aislamiento Windows tras fallos de permisos sobre sus temporales.

| Comprobación                              | Resultado                                                                                                | Alcance                                                                                              |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `npm run check`, dev y main               | 49 superadas y 1 integración SQL omitida por entorno: 38 aplicación, 8 infraestructura y 3 release       | Disco/NeDB reales; OIDC, SDK AWS, MySQL y Passenger simulados                                        |
| Síntesis CDK, dev y main                  | Cuatro stacks por entorno                                                                                | Templates/manifiestos; no acredita permisos efectivos ni despliegue                                  |
| Configuración, formato y enlaces internos | Correctos; ejemplos PowerShell con sintaxis válida y ejemplo YAML validado                               | Perfiles local/Dinahosting dev/main, fuentes modificadas y documentación; sin leer ficheros privados |
| Integración MariaDB real desde local      | 1 prueba superada, sin omisiones                                                                         | `dev/local`, proveedor `mysql`; MariaDB 11.8 según el panel comunicado por el usuario                |
| Navegador y smoke local real              | Login/logout/nuevo login Google, nota y fichero recuperados, borrado del fichero, HMAC y smoke correctos | `dev/local`, revisión `development`; sin reinicio del servidor en esta comprobación                  |

La integración SQL verifica caducidad, carreras CAS entre dos pools, 20 escrituras con revisiones consecutivas, 12 consumos con un único ganador, claves exactas y persistencia tras cerrar/reabrir el repositorio. El ensayo elimina sus propias claves. La versión 11.8 procede del panel comunicado por el usuario; no se consultó mediante SQL. MySQL como servidor sigue sin verificarse.

La matriz común de caducidad cubre escrituras incondicionales y CAS, lectura/consumo, ausencia de TTL, epoch 0, pasado, futuro y fechas inválidas en los tres adaptadores. Las simulaciones MySQL añaden selección TLS/base, rechazo de motores sin transacciones, rollback/liberación, reintentos acotados y commit de resultado desconocido sin repetición. OIDC, SDK AWS y Passenger se verifican mediante simulaciones, además del login Google real indicado arriba.

La CLI se prueba con sobres temporales y valores ficticios: listar/revelar no modifica el fichero; borrar conserva las demás entradas y admite un diccionario vacío; claves erróneas, nombres ausentes y argumentos inválidos fallan sin modificarlo. Los comandos de escritura no muestran valores. El agente no consulta secretos reales; el usuario entrega la clave al runtime desde su terminal privada.

Los [checklists de despliegue](deployment/README.md) cubren local, Dinahosting con build local/FreeFileSync/panel y AWS por pipeline. El build captura SHA Git y `-dirty` automáticamente salvo revisión explícita de CI/pruebas, y conserva la identidad en HTML y `REVISION`. Las pruebas verifican Git limpio/staged/unstaged/no versionado, privados ignorados, rechazo de variables incompatibles y health/hello coherentes. El entorno se infiere de la rama dev/main al construir y se guarda en `ENVIRONMENT`; los bundles Passenger/Lambda arrancan sin `WEB_TEMPLATE_ENVIRONMENT` ni `APP_REVISION` y leen su identidad guardada; health aparece en OpenAPI. Las rutas relativas/absolutas de `services.files.directory` se prueban con disco real en local/Dinahosting, desde un cwd distinto y dos instalaciones. Las relativas parten de la raíz de aplicación. El pipeline pasa SHA/entorno al build Docker sin `.git`; la construcción real de esa imagen sigue pendiente.

En la prueba del navegador, nota y fichero se recuperaron tras recargar y abrir una nueva sesión. Después se restauró la nota vacía inicial y se borró el fichero de prueba. HMAC acredita el uso de `demo.signingKey` por el backend. El usuario también había confirmado persistencia tras reiniciar con el proveedor local anterior; queda verificar ese reinicio con MariaDB. No se han construido imágenes Docker ni desplegado recursos externos.

## Pendientes, por orden de ejecución

| Paso | Acción y guía                             | Requisitos                                                       | Criterio de cierre                                                                                                                                      |
| ---- | ----------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | [Publicar en Dinahosting](dinahosting.md) | Node compatible, Passenger, rutas privadas y base MariaDB propia | Smoke, Google, operaciones privadas, persistencia de sesión/datos tras reiniciar, TLS, limpieza de caducados, copias/restauración y separación dev/main |
| 2    | [AWS dev](aws.md)                         | Docker/ECR, cuenta/región, zona, toolkit y Git/CodeConnection    | Imagen Lambda y pipeline completo; IAM, DNS/TLS, Cognito, datos, ficheros y secretos reales                                                             |
| 3    | [AWS main y coexistencia](aws.md)         | Rama main y un segundo prefijo de prueba                         | Usuarios, datos, recursos e imágenes aislados entre entornos/proyectos                                                                                  |
| 4    | [Actualización y recuperación](aws.md)    | Imagen y frontend de la misma revisión                           | Publicar/recuperar una revisión conservando datos y fijar bases Docker por digest                                                                       |

Para stacks AWS existentes, actualiza platform en ambos entornos y después application para aplicar los permisos S3/Cognito y el límite del rol Lambda, según [la guía AWS](aws.md#permisos-recuperación-y-retirada). Entrega los secretos mediante archivos/variables privados o el servicio de secretos, nunca en Git o el chat.

Mejoras no bloqueantes: ampliar OpenAPI con cookie/CSRF y respuestas 413, automatizar interacción de UI y registrar errores operativos saneados. No se ha realizado una auditoría completa de accesibilidad/responsive.

La aceptación requiere el mismo flujo con proveedores reales en los tres destinos, persistencia tras reinicio, aislamiento dev/main, coexistencia de proyectos y recuperación coherente de backend/frontend. Una simulación o síntesis no cierra una verificación externa.
