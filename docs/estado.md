# Estado y próximos pasos

Actualizado el **12 de octubre de 2026**. **Desarrollo incompleto**: la demo y el asistente tienen funcionalidad implementada, pero falta la aceptación de los despliegues externos y completar el proceso AWS del asistente. Este documento conserva evidencia vigente y pendientes; el historial pertenece a Git.

## Qué funciona

| Área                        | Implementación                                                                                                      | Límite actual                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Hello world                 | Hono/Lit, OIDC Google/Cognito, sesión persistente, nota con revisión, fichero y HMAC                                | Falta aceptación con proveedores reales en los tres destinos.               |
| Proveedores                 | NeDB, MySQL/MariaDB y DynamoDB; disco/S3; fichero cifrado/Secrets Manager                                           | MySQL como servidor no se ha verificado; NeDB exige un proceso por fichero. |
| Configuración               | Cinco capas YAML, seis montajes dev/main por destino, catálogo y separación runtime/despliegue                      | Dominios/IDs de ejemplo requieren personalización.                          |
| Asistente Local/Dinahosting | Git con confirmación, editor YAML validado, secretos cifrados, pasos locales, consola TTY y SFTP por URI con huella | Passenger y aceptación son manuales; Dinahosting real pendiente.            |
| Asistente AWS               | Editor YAML y guardado cifrado de referencias de acceso; recursos tentativos solo en memoria                        | Proceso y secretos remotos simulados; no autentica ni despliega en AWS.     |
| Infraestructura AWS         | CDK, cuatro stacks por entorno, pipeline y empaquetado Lambda                                                       | Falta primera ejecución real, imagen Docker y verificación IAM/DNS/TLS.     |

## Evidencia vigente

Verificado con Node **24.19.0** y npm **11.17.0**; mínimo Node 22.16.

| Comprobación                               | Resultado                                                                                                         | Alcance                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `npm run check` en dev y main              | Por entorno: 97 pruebas de aplicación, 8 de infraestructura y 3 de release superadas; una integración SQL omitida | Copia temporal de fuentes públicas, dependencias instaladas y revisión ficticia fija.                      |
| `aws:synth` en dev y main                  | Cuatro stacks sintetizados por entorno                                                                            | No acredita recursos ni permisos efectivos.                                                                |
| `npm test --prefix utils/deploy-assistant` | 58 pruebas superadas                                                                                              | Incluye URI SFTP, consola PTY y transferencias en loopback; no despliega en un proveedor real.             |
| TypeScript/formato                         | Correctos en las fuentes modificadas                                                                              | Incluye el asistente y la documentación.                                                                   |
| Asistente en navegador                     | Capas y validación en vivo, guardados local/SFTP, Git/colores, secretos y conversión de campos SFTP a URI         | Datos ficticios y SFTP simulado; selector nativo de guardado y arrastre pendientes de comprobación manual. |
| MariaDB real en local                      | Integración superada: caducidad, persistencia, CAS entre pools, revisiones y consumo atómico                      | MariaDB 11.8 según el panel comunicado por el usuario; MySQL real pendiente.                               |
| Google y demo local real                   | Login/logout/nuevo login, nota y fichero recuperados, borrado, HMAC y smoke correctos                             | dev/local, revisión development; falta repetir persistencia tras reiniciar con MariaDB.                    |

Las pruebas cubren caducidad común, consumo OAuth atómico, Origin/CSRF, aislamiento, proveedores sin fallback, identidad del build y empaquetado. El asistente añade bloqueo por actividad, guardados por versión, protección de sobres, ANSI/TTY, SFTP en loopback, conflictos y sustitución atómica. La URI admite credenciales codificadas e IPv6; cambiar el endpoint invalida el editor. No se han leído/migrado secretos reales ni reiniciado la aplicación del usuario.

## Pendientes, por orden

| Paso | Trabajo                                                 | Criterio de cierre                                                                                                                           |
| ---- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | [Dinahosting](deployment/dinahosting.md)                | Passenger real, TLS, Google, operaciones privadas, persistencia tras reinicio, limpieza/copia/restauración y separación dev/main.            |
| 2    | [AWS dev](deployment/aws.md)                            | Imagen Linux/amd64 y pipeline completo con cuenta, zona, toolkit y CodeConnection; IAM, DNS/TLS, Cognito, datos, ficheros y secretos reales. |
| 3    | [AWS main y coexistencia](aws.md)                       | Recursos, usuarios, datos e imágenes aislados entre entornos/proyectos.                                                                      |
| 4    | Asistente AWS                                           | Sustituir simulaciones por procesos reales y concretar sus referencias de autenticación.                                                     |
| 5    | [Recuperación](aws.md#permisos-recuperación-y-retirada) | Restaurar una revisión coherente de backend/frontend y datos; fijar bases Docker por digest tras construirlas.                               |

Para stacks AWS ya existentes, actualizar platform en ambos entornos y después application según [la guía IAM](aws.md#permisos-recuperación-y-retirada). Una síntesis, un mock o Passenger simulado no cierran un despliegue real.

Mejoras no bloqueantes: completar OpenAPI con cookie/CSRF/413, automatizar UI, comprobar accesibilidad/responsive y registrar errores operativos saneados. Para continuar, seguir [README](../README.md) → [AGENTS](../AGENTS.md) → contrato/guía del cambio; no crear seguimientos paralelos.
