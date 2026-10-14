# Estado y próximos pasos

Actualizado el **15 de octubre de 2026**. **Trabajo aún a medias.** Local está validado por el usuario. Dinahosting sirve la web, pero el login falla antes de llegar a Google; falta aceptar ambos entornos. AWS dispone de CDK y pipelines, mientras que su proceso del launcher, generaciones de secretos y tear down siguen diseñados, sin implementar.

## Disponible

- Aplicación Hono/Lit con Google/Cognito, sesión, nota, fichero y HMAC. Adaptadores NeDB, MySQL/MariaDB, DynamoDB, disco/S3 y file/Secrets Manager.
- Configuración por capas, referencias `config`/`secret`, contexto `deployment` y campos calculados de solo lectura. Montaje exclusivo de despliegue; build público separado del snapshot de runtime.
- Launcher Local/Dinahosting: almacén unificado, referencias pendientes, generaciones mínimas cifradas y planes secuenciales. Local exige desbloqueo para arrancar. Dinahosting publica por SFTP y configura Passenger automáticamente; el reinicio y la aceptación son manuales.
- AWS: cuatro stacks por entorno y CodePipeline automático para las ramas remotas dev/main. El editor del launcher es tentativo; no ejecuta AWS ni publica secretos.

Los contratos están en [arquitectura](arquitectura.md) y [configuración](configuracion.md); la operación en las guías de cada destino. El historial pertenece a Git.

## Evidencia vigente

Las suites usan datos ficticios y perfiles públicos aislados. OIDC/AWS y Passenger simulados no acreditan los servicios remotos.

| Verificación          | Resultado y límite                                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicación y launcher | `npm run check` en **dev y main**, con revisión fija y perfiles públicos aislados: **182 correctas, 1 integración SQL omitida por entorno**. TypeScript correcto. Incluye configuración, generaciones, proveedores, planes, SFTP en loopback y diagnóstico privado del login. |
| Infraestructura       | **8 pruebas correctas** y síntesis de cuatro stacks por entorno en dev/main. Sin despliegue ni permisos efectivos verificados.                                                                                                                                                |
| Release               | **7 pruebas correctas por entorno**, dev/main: paquetes Node/Lambda, arranque Passenger simulado, clave privada en memoria, HMAC y redirección OIDC con discovery simulado.                                                                                                   |
| Local real            | El usuario confirma generación, Google, nota, fichero, HMAC y reutilización tras reiniciar servidor/launcher.                                                                                                                                                                 |
| MariaDB real          | Caducidad, persistencia, CAS entre pools, revisiones y consumo atómico comprobados. Falta probar persistencia de la demo tras reiniciar. Versión 11.8 comunicada por el usuario.                                                                                              |
| Documentación         | 13 guías revisadas, 194 enlaces locales válidos y formato comprobado.                                                                                                                                                                                                         |
| Dinahosting real      | Node 22.23 y web accesible confirmados por el usuario. Login devuelve `PROVIDER_UNAVAILABLE` antes de Google. El diagnóstico añadido aún debe publicarse y consultarse en el hosting.                                                                                         |

## Siguiente trabajo

1. **Resolver y aceptar Dinahosting dev/main.** Publicar la actualización, obtener únicamente la línea privada `[auth/login]` y corregir la fase indicada. Después verificar Google, SQL, nota, fichero, HMAC, persistencia, TLS, protección de archivos y recuperación según el [checklist](deployment/dinahosting.md).
2. **Implementar el proceso AWS del launcher.** Seguir las [fases acordadas](aws.md#estado-recuperación-y-fases-de-implementación): controlador/identidad, primera instalación de plataformas y pipelines, seguimiento por SHA, generaciones en Secrets Manager, control previo a Publish y Tear down. Conservar publicación automática por commits a dev/main.
3. **Publicar y aceptar AWS dev, después main.** Personalizar cuenta/zona/repositorio; verificar IAM, DNS/TLS, Cognito, datos y aislamiento. Seguir el [checklist AWS](deployment/aws.md).
4. **Verificar recuperación y retirada.** Restaurar una publicación coherente; probar retención, eliminación y reinstalación con datos ficticios. Fijar bases Docker por digest después de construirlas.

Además quedan la persistencia local de la demo con MariaDB y la revisión visual/accesible de Secretos, switch, guardado, arrastre y responsive. Mejoras no bloqueantes: completar OpenAPI con cookie/CSRF/413 y ampliar diagnósticos operativos saneados.
