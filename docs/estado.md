# Estado y próximos pasos

Actualizado el **13 de octubre de 2026**. **Trabajo aún a medias:** Local funciona; Dinahosting requiere publicación real; el proceso AWS del launcher, sus generaciones en Secrets Manager y tear down están diseñados, pendientes de implementar. Aquí se conserva la evidencia vigente; los contratos están en las guías y el historial en Git.

## Implementación actual

| Área                 | Disponible                                                                                                                        | Falta                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Aplicación           | Hono/Lit, Google/Cognito, sesión, nota, fichero y HMAC; NeDB, MySQL/MariaDB y DynamoDB; disco/S3 y file/Secrets Manager           | Aceptación con proveedores reales en los destinos remotos; MySQL real                 |
| Configuración        | Capas YAML; montaje exclusivo de despliegue; referencias ${secret.*}; build público sin montaje ni secretos; snapshots de runtime | Personalizar los marcadores AWS                                                       |
| Launcher Local       | Almacén unificado, secretos pendientes, generaciones mínimas cifradas, selección persistida y arranque con desbloqueo obligatorio | Persistencia de la demo tras reiniciar con MariaDB; revisión visual completa          |
| Launcher Dinahosting | Montajes dev/main, generación obligatoria de runtime, plan SFTP, subida/verificación y smoke                                      | Preparar accesos y aplicaciones Passenger; publicar, activar y aceptar ambos entornos |
| AWS                  | Cuatro stacks CDK por entorno y CodePipeline automático para ramas dev/main                                                       | Despliegue real; controlador del launcher, versiones de secretos fijadas y retirada   |

## Evidencia vigente

Las pruebas usan datos ficticios y copias públicas aisladas cuando requieren perfiles iniciales. No leen los almacenes reales. Fixtures OIDC/AWS, SFTP y Passenger simulado no acreditan despliegues reales.

| Verificación          | Resultado y límite                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicación y launcher | Última suite main: **146 correctas, 1 integración SQL omitida**; TypeScript correcto. Incluye publicación SFTP dev/main, generaciones, referencias ausentes, borradores y plan sin conexión |
| Infraestructura       | **8 pruebas correctas** y síntesis de cuatro stacks por entorno en dev/main. Permisos efectivos y recursos reales pendientes                                                                |
| Release               | **3 pruebas correctas**; bundle personalizado main y snapshots Node/Lambda. Passenger y Lambda simulados                                                                                    |
| Local real            | El usuario confirma generación, Google, nota, fichero, HMAC y reutilización tras apagar/encender y reiniciar el launcher                                                                    |
| MariaDB real          | Caducidad, persistencia, CAS entre pools, revisiones y consumo atómico comprobados; falta persistencia de la demo tras reiniciar. MariaDB 11.8 según el panel comunicado por el usuario     |
| Documentación         | Guías revisadas, formato y enlaces locales comprobados; diseño AWS contrastado con CDK/scripts y documentación oficial                                                                      |

## Siguiente trabajo

1. **Implementar el launcher AWS**, empezando por controlador, estados, identidad y plan de primera instalación. Seguir las [fases acordadas](aws.md#estado-recuperación-y-fases-de-implementación): crear plataforma/pipelines, seguir ejecuciones, preparar generaciones en Secrets Manager, verificar Publish y añadir Tear down por entorno. Las actualizaciones seguirán siendo automáticas al subir commits a dev/main.
2. **Aceptar Dinahosting dev/main** con Node/Passenger compatible, TLS, Google, SQL, operaciones privadas, persistencia y recuperación. Los montajes ya están preparados; nombres y rutas en [Dinahosting](dinahosting.md). Introducir los secretos privadamente y seguir su [checklist](deployment/dinahosting.md).
3. **Publicar AWS dev y después main**, verificando IAM, DNS/TLS, Cognito, datos y separación entre proyectos/entornos. Cuenta/zona/repositorio siguen con marcadores; zona y toolkit son dependencias compartidas. Seguir el [checklist AWS](deployment/aws.md).
4. **Verificar recuperación y retirada**: restaurar una publicación coherente; probar retención/eliminación y reinstalación con datos ficticios antes de retirar datos reales; fijar bases Docker por digest tras construirlas.

Además: persistencia local con MariaDB; revisión visual de Secretos, switch, guardado nativo, arrastre, accesibilidad y responsive. Mejoras no bloqueantes: completar OpenAPI con cookie/CSRF/413 y registrar errores operativos saneados.
