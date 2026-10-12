# Estado y próximos pasos

Actualizado el **12 de octubre de 2026**. Demo y asistente Local/Dinahosting implementados; faltan la aceptación externa y el proceso AWS real del asistente. Este documento reúne resultados y pendientes; los contratos están en las guías y el historial en Git.

## Qué funciona

| Área                  | Implementación                                                                      | Límite                                                                          |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Hello world           | Hono/Lit, OIDC Google/Cognito, sesión persistente, nota, fichero y HMAC             | Aceptación completa pendiente.                                                  |
| Proveedores           | NeDB, MySQL/MariaDB, DynamoDB, disco/S3 y secretos cifrados/Secrets Manager         | MariaDB real probado; MySQL real pendiente. NeDB admite un proceso por fichero. |
| Configuración         | Capas YAML, dev/main por destino, catálogo y proyección pública                     | Personalizar dominios/IDs de ejemplo.                                           |
| Asistente Local       | Editor, secretos, preparación independiente del servidor, switch y arranque forzado | Comprobación visual del switch pendiente.                                       |
| Asistente Dinahosting | Bundle, comparación/subida SFTP, consola y smoke                                    | Passenger y aceptación manuales; hosting real pendiente.                        |
| AWS                   | CDK, cuatro stacks por entorno, pipeline y Lambda Docker                            | Despliegue real pendiente; proceso/secretos del asistente simulados.            |

## Evidencia vigente

Node **24.19.0**, npm **11.17.0**; mínimo Node 22.16. Síntesis, fixtures OIDC/AWS y Passenger simulado no acreditan proveedores ni despliegues reales.

| Comprobación                  | Resultado                                                                                                                                                      | Alcance                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `npm run check` en dev y main | Por entorno: 111 pruebas de aplicación (67 del asistente), 8 de infraestructura y 3 de release; una integración SQL omitida                                    | Copia pública temporal con dependencias instaladas, sin credenciales heredadas y revisión ficticia fija. |
| `aws:synth` en dev y main     | Cuatro stacks por entorno                                                                                                                                      | No comprueba autorización IAM ni recursos reales.                                                        |
| TypeScript, formato y enlaces | Correctos                                                                                                                                                      | Fuentes del asistente y documentación; enlaces externos sin comprobar.                                   |
| UI y procesos con fixtures    | Demo: sesión, nota, fichero, HMAC y logout. Asistente: YAML, SFTP y secretos; proceso local, arranque forzado, caída y actualización de estado durante edición | Demo/asistente en navegador con datos ficticios; switch y desconexión comprobados con DOM/red simulados. |
| MariaDB real en local         | Caducidad, persistencia, CAS entre pools, revisiones y consumo atómico                                                                                         | MariaDB 11.8 según el panel comunicado por el usuario.                                                   |
| Google y demo local real      | Login/logout, nota/fichero recuperados y borrados, HMAC y smoke                                                                                                | dev/local; falta comprobar persistencia tras reiniciar con MariaDB.                                      |

## Pendientes, por orden

| Paso | Trabajo                                                 | Criterio de cierre                                                                                                               |
| ---- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1    | [Dinahosting](deployment/dinahosting.md)                | Passenger, TLS, Google, operaciones privadas, persistencia tras reinicio, copia/restauración y separación dev/main.              |
| 2    | [AWS dev](deployment/aws.md)                            | Imagen Linux/amd64 y pipeline con cuenta, zona, toolkit y CodeConnection; IAM, DNS/TLS, Cognito, datos/ficheros/secretos reales. |
| 3    | [AWS main y coexistencia](aws.md)                       | Recursos, usuarios, datos e imágenes aislados entre proyectos/entornos.                                                          |
| 4    | Asistente AWS                                           | Reemplazar simulaciones por procesos reales y definir las referencias de autenticación.                                          |
| 5    | [Recuperación](aws.md#permisos-recuperación-y-retirada) | Restaurar backend/frontend/datos coherentes y fijar bases Docker por digest tras construirlas.                                   |

En local, falta repetir la persistencia de la demo tras reiniciar con MariaDB. En la UI, comprobar visualmente el switch, selector nativo de guardado, arrastre, accesibilidad y responsive. Mejoras no bloqueantes: completar OpenAPI con cookie/CSRF/413 y registrar errores operativos saneados.

Para stacks AWS existentes, actualizar platform en dev/main y después application según la [guía IAM](aws.md#permisos-recuperación-y-retirada).
