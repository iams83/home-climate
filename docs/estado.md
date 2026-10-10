# Estado y próximos pasos

Actualizado el **10 de octubre de 2026**. Este es el único seguimiento vigente; el historial de cambios está en Git.

## Resumen

La plantilla hello world está implementada: identidad OIDC, sesión NoSQL, comunicación frontend/backend, nota con revisión, fichero privado y prueba HMAC de un secreto. Incluye perfiles local/Dinahosting/AWS, bundles Node/Passenger y Lambda, y cuatro stacks CDK por entorno.

**El check completo pasa en dev y main.** Los fallos de identidad del release, permisos S3/Cognito y caducidad `expiresAt: 0` están corregidos y cubiertos por regresiones. Falta validar los proveedores y despliegues reales; la plantilla todavía no cumple la aceptación completa.

Para trabajar, sigue [README](../README.md). Un agente debe consultar además [AGENTS](../AGENTS.md); los contratos están en [arquitectura](arquitectura.md) y [configuración](configuracion.md). Abre solo la guía del destino afectado.

## Evidencia vigente

Verificación con Node **24.19.0** y npm **11.17.0**; el mínimo declarado es Node 22.16. Los checks usaron `WEB_TEMPLATE_ENVIRONMENT=dev/main` y `APP_REVISION=fix-validation-dev/main`, conservados durante build y pruebas.

| Comprobación                              | Resultado                                                                                          | Alcance                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `npm run check`, dev y main               | 42 superadas y 1 MongoDB externa omitida por entorno: 31 aplicación, 8 infraestructura y 3 release | Disco/NeDB reales; OIDC, SDK AWS, colección MongoDB y Passenger simulados |
| `npm run aws:synth`, dev y main           | Cuatro stacks por entorno                                                                          | Templates y manifiestos; no acredita permisos efectivos ni despliegue     |
| `npm run config:check`, dev y main        | Perfiles locales válidos                                                                           | Esquema y selección; no comprueba conexiones ni secretos                  |
| `npm run format:check` y enlaces internos | Correctos                                                                                          | Fuentes y documentación; ajustes locales de Obsidian excluidos            |
| `npm ci` y `npm audit --json`             | Instalación limpia; 0 vulnerabilidades conocidas informadas                                        | Lockfile y registro npm en la revisión del mismo día                      |
| Navegador y smoke HTTP local              | UI pública, Swagger GET hello 200, identidad/revisión y assets correctos                           | Sin login real; el smoke del bundle también se ejecuta en release         |

La matriz de caducidad comprueba escrituras incondicionales y CAS, lectura/consumo, ausencia de TTL, epoch 0, pasado, futuro y fechas inválidas en los tres adaptadores. La integración MongoDB optativa incorpora esa matriz, pero no se ha ejecutado contra una base externa.

En Windows el sandbox bloqueó renombrados temporales de NeDB/disco y DNS de npm; instalación, audit y checks se completaron fuera de él. Ante esos errores, distingue restricciones del entorno de un defecto de aplicación. No se han construido imágenes Docker ni desplegado recursos externos.

## Pendientes, por orden de ejecución

| Paso | Acción y guía                                      | Requisitos                                                     | Criterio de cierre                                                                          |
| ---- | -------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1    | [Google real en local](desarrollo-local.md)        | Cliente web, retorno y secreto en sobre privado                | Login/logout, nota, fichero, HMAC y sesión/datos tras reiniciar                             |
| 2    | [MongoDB real de Dinahosting](desarrollo-local.md) | URI privada y base de prueba propia con permisos de índice TTL | Integración optativa: persistencia, CAS, consumo y matriz de caducidad                      |
| 3    | [Publicar en Dinahosting](dinahosting.md)          | Node compatible en la cuenta, Passenger y rutas privadas       | Smoke, login, operaciones privadas, reinicio y separación dev/main                          |
| 4    | [AWS dev](aws.md)                                  | Docker/ECR, cuenta/región, zona, toolkit y Git/CodeConnection  | Imagen Lambda y pipeline completo; IAM, DNS/TLS, Cognito, datos, ficheros y secretos reales |
| 5    | [AWS main y coexistencia](aws.md)                  | Rama main y un segundo prefijo de prueba                       | Usuarios, datos, recursos e imágenes aislados entre entornos/proyectos                      |
| 6    | [Actualización y recuperación](aws.md)             | Imagen y frontend de la misma revisión                         | Publicar y recuperar una revisión conservando datos; resolver/fijar bases Docker por digest |

Para stacks AWS existentes, actualiza platform en ambos entornos y después application para aplicar los permisos de S3/Cognito y el límite del rol Lambda. Los secretos se entregan mediante archivos/variables privados o el servicio de secretos, nunca en Git o el chat.

Mejoras no bloqueantes: ampliar OpenAPI con cookie/CSRF y respuestas 413, añadir pruebas de interacción de UI y registrar errores operativos saneados. No se ha realizado una auditoría completa de accesibilidad/responsive.

La aceptación requiere el mismo flujo con proveedores reales en los tres destinos, persistencia tras reinicio, aislamiento dev/main, coexistencia de proyectos y recuperación de backend/frontend coherentes. Actualiza este documento solo al obtener evidencia nueva; una simulación o síntesis no cierra una verificación externa.
