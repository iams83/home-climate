# Estado y continuidad

Actualizado el **10 de octubre de 2026**. Este documento es el único seguimiento de implementación y verificación. Las decisiones vigentes están en [arquitectura](arquitectura.md); el contrato de configuración está en [configuración](configuracion.md).

## Situación actual

El hello world, los adaptadores, los paquetes y la infraestructura están implementados. El siguiente trabajo consiste en validar los servicios/despliegues reales y corregir lo que esa validación revele. No hay que reiniciar la implementación ni reconstruir un plan antiguo.

Disponible:

- Backend Hono/Zod/OpenAPI, frontend Lit/Vite y Swagger con assets locales, cookie de sesión y CSRF.
- YAML por capas y catálogo ligado a proyecto/entorno/destino.
- Disco/S3, NeDB/MongoDB/DynamoDB, sobre cifrado/Secrets Manager y Google/Cognito.
- Login OIDC/PKCE, sesión NoSQL y demo de nota con revisión, fichero privado y HMAC.
- Bundles autocontenidos Node/Passenger y Lambda; Dockerfiles y CLI de secretos/fork/publicación.
- CDK en cuatro stacks por entorno, ECR y pipelines propios dev/main, DNS de proyecto y API bajo /api.

Las versiones exactas están en los manifiestos, lockfile y Dockerfiles. El mínimo de Node es 22.16; el entorno de desarrollo y las pruebas se han ejecutado con 24.19.0. No se ha confirmado la versión de la cuenta Dinahosting.

## Evidencia disponible

Últimas comprobaciones registradas durante la implementación; la limpieza de documentación no añade una nueva ejecución de estas suites.

| Comprobación             | Resultado                                                       | Qué acredita                                                                                                                |
| ------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `npm test`               | 24 superadas; 1 MongoDB externa omitida                         | Configuración, archivos/CLI, NeDB real, CAS, consumo, bloqueo, separación de bases, sesión y Swagger; OIDC/AWS simulados    |
| `npm run test:infra`     | 5 superadas                                                     | Templates CDK: recursos por entorno, retención, API, certificado, ECR/pipeline y cuenta común                               |
| `npm run test:release`   | 3 superadas                                                     | Contenido de bundles; HTTP Node con Passenger simulado en raíz/subcarpeta y NeDB; handler HTTP API v2 y Swagger Node/Lambda |
| `npm run aws:synth`      | 4 stacks dev y 4 main                                           | Síntesis con catálogo/revisión ilustrativos; no despliegue                                                                  |
| Formato y `config:check` | Correctos en el perfil local                                    | Formato y contrato compuesto del perfil                                                                                     |
| Navegador local          | Web conectada; Swagger «Try it out» GET /api/hello devuelve 200 | Render y petición pública reales por HTTP local                                                                             |

Las capturas de la sesión están en `.local/screenshots/2026-10-10/` y no se versionan ni se incluyen en el fork.

NeDB y los archivos usan disco real temporal. OIDC usa respuestas firmadas de prueba mediante transporte simulado; la sesión del test de artefacto se prepara directamente en la base. Passenger se simula y los adaptadores AWS utilizan SDK simulado. Ninguno acredita un cliente OAuth, despliegue Dinahosting o servicio AWS real.

En esta máquina Windows, el sandbox bloqueó el renombrado de temporales; las pruebas de disco/CLI se completaron fuera de él. Si reaparece ese error, distingue el fallo de permisos del comportamiento de la aplicación.

## Próximo trabajo

| Prioridad | Acción                              | Datos necesarios                                                             | Criterio de cierre                                                                   |
| --------- | ----------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1         | Login Google real en local          | Cliente web, retorno y ubicación privada del secreto                         | Login/logout, nota, fichero y HMAC; sesión/datos tras reiniciar                      |
| 2         | MongoDB de Dinahosting              | URI en sobre, base de prueba por proyecto/entorno y permisos de conexión/TTL | Ejecutar la integración optativa y comprobar persistencia, CAS y consumo             |
| 3         | Publicar en Dinahosting             | Versión Node compatible, montaje Passenger y rutas privadas                  | Smoke, login, operaciones privadas, reinicio y separación dev/main                   |
| 4         | Construir Docker y arrancar AWS dev | Cuenta/región, zona, toolkit, Git/CodeConnection y acceso a Docker/ECR       | Imagen Lambda válida y pipeline completo con DNS/TLS/Cognito/datos/ficheros/secretos |
| 5         | Validar main y coexistencia         | Rama main y un segundo prefijo de prueba                                     | Recursos e imágenes propios, usuarios/datos aislados y coexistencia real             |
| 6         | Ensayar actualización/recuperación  | SHA de imagen y frontend de la misma revisión                                | Publicar una actualización y recuperar la anterior conservando datos                 |

Las prioridades permiten avanzar de forma incremental; las tareas externas pueden prepararse en paralelo cuando existan sus accesos. Los valores privados deben entregarse por archivos/variables o canales de secretos, nunca pegados en documentación/chat ni guardados en Git.

Guías de ejecución: [local y MongoDB](desarrollo-local.md), [Dinahosting](dinahosting.md), [AWS](aws.md). La primera ejecución AWS debe comprobar IAM real: la síntesis no verifica permisos. Las bases Docker aún no se han resuelto/fijado por digest mediante una construcción real.

## Criterio de aceptación

La plantilla estará validada cuando local, Dinahosting y AWS demuestren el mismo flujo funcional con sus proveedores reales, Google y Cognito tengan retornos válidos, los datos sobrevivan al reinicio y dev/main permanezcan separados. AWS debe demostrar también dos prefijos coexistentes y una recuperación con backend/frontend de la misma revisión.

Actualizar este documento con comando, entorno, resultado y límite de cada evidencia nueva. Eliminar un pendiente solo cuando se cumpla su criterio; no sustituir una prueba real por un mock o una síntesis.
