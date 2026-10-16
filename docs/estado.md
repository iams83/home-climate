# Estado y próximos pasos

Actualizado el **17 de octubre de 2026**; última verificación integral en dev/main: **17 de octubre**. Para retomar el trabajo, empieza por la fila del destino y su siguiente acción. Los contratos están en [arquitectura](arquitectura.md) y [configuración](configuracion.md); el historial está en Git.

| Destino     | Estado real                                                                                                                              | Siguiente acción                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Local       | **Instalación, actualización y desinstalación depuradas, probadas varias veces y funcionando correctamente**, según el usuario.          | Mantener regresiones; completar persistencia de la demo con MariaDB.                                                |
| Dinahosting | **Instalación, actualización y desinstalación depuradas, probadas varias veces y funcionando correctamente**, según el usuario.          | Mantener regresiones y repetir el [checklist](deployment/dinahosting.md) en nuevas publicaciones.                   |
| AWS         | CDK y CodePipeline implementados; ninguna publicación real aceptada. Launcher con editor y Git local reales, resto del proceso simulado. | Implementar el [proceso acordado](aws.md#estado-recuperación-y-fases-de-implementación); aceptar dev antes de main. |

## Disponible

- Demo Hono/Lit: OIDC Google/Cognito, sesión, nota con revisiones, fichero y HMAC. Documentos NeDB/MySQL/DynamoDB; ficheros disco/S3; secretos file/Secrets Manager. Health por recurso, sin login, integrado en web y smoke.
- YAML por capas, referencias `config`/`secret` y metadatos calculados. Compilación pública separada del runtime privado.
- Launcher Local/Dinahosting: almacén unificado, generaciones cifradas, planes secuenciales, recuperación de acceso y omisiones registradas. Local prepara el runtime, espera el encendido manual desde el switch y avanza al confirmar el arranque; sigue con Comprobar la publicación y Aceptar el flujo funcional dentro del plan. Dinahosting publica por SFTP, configura Passenger y permite desinstalar su carpeta. Reinicio/aceptación y retirada de recursos externos son manuales.
- Instalación/actualización de los tres destinos empiezan comprobando Git: limpio continúa; con cambios exige aceptar que la versión podría no ser trazable. Cancelar no avanza, una confirmación antigua no sirve y Saltar paso exige el mismo aviso. En AWS solo esta comprobación del proceso es real.
- Catálogo exclusivo de AWS; Local/Dinahosting configuran sus recursos en YAML. Los pasos del launcher muestran operaciones previstas y trazas de archivos, copias, verificaciones y confirmaciones manuales; AWS conserva la etiqueta de simulación.
- Consola con una única vista Salida y controles de tamaño, plegado y limpieza. Local/Dinahosting concentran la configuración en el editor YAML y generan runtime desde Proceso. [Recorrido y resultados de cada plan](../utils/deploy-assistant/README.md#procesos-y-consola).
- Desinstalación SFTP: un fallo de entrada se registra y el borrado continúa con las demás. Al final muestra los restos y sus motivos; conserva las protecciones de contenido pendiente e indica si no pudo verificar el inventario final.
- Dinahosting: bloqueo HTTP mediante reemplazo completo de `.htaccess` antes de enumerar/borrar; limpieza de runtimes obsoletos al terminar Actualización, tras reinicio, smoke y aceptación. Los nuevos IDs tienen ocho caracteres alfanuméricos; se conservan la generación vigente y la compatibilidad con UUID anteriores.
- Primera instalación de Dinahosting pide **Dar de alta a la aplicación en Dinahosting**, crearla y arrancarla tras publicar/configurar; Actualización conserva **Reiniciar Passenger**. Diálogo, operaciones previstas y trazas reflejan cada tarea manual.

## Evidencia vigente

**Validación operativa confirmada por el usuario el 17 de octubre de 2026:** los procesos de **instalación, actualización y desinstalación de Local y Dinahosting** ya se han depurado y probado varias veces, y **funcionan correctamente**. Esta confirmación corresponde a su uso real y se añade a la evidencia automatizada siguiente. En Local se mantiene además la validación de Google, nota, fichero, HMAC y reutilización tras reiniciar servidor/launcher.

Node **24.19.0**, npm **11.17.0**. TypeScript y suites de aplicación, infraestructura y empaquetado completadas en dev/main con revisión fija por ejecución, sin perfiles privados y con SQL externo desactivado. Las pruebas que necesitan sockets/procesos se ejecutaron fuera del aislamiento. Los protocolos usan perfiles ficticios; también se validan las seis composiciones públicas. Simulación OIDC/AWS/Passenger y síntesis no acreditan servicios remotos.

| Comprobación          | Resultado por entorno                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicación y launcher | **Dev y main: 272 correctas y 1 integración SQL real omitida por entorno**; TypeScript del asistente correcto.                            |
| Infraestructura       | **8 correctas**; `aws:synth` genera los cuatro stacks en dev y main. Sin IAM efectivo ni despliegue verificados.                          |
| Empaquetado           | **7 correctas**: Node/Passenger simulado y Lambda; identidad, health, HMAC, OIDC y diagnósticos sin exposición HTTP.                      |
| Dependencias          | Último `npm audit --package-lock-only --ignore-scripts`: **0 vulnerabilidades conocidas** en raíz y launcher. Sin reinstalación.          |
| Documentación         | 13 documentos y 242 enlaces locales/anclajes comprobados, sin errores; formato Prettier correcto y guías contrastadas con código/pruebas. |

Las regresiones cubren consentimiento Git y huella de fuentes; sesión/CSRF, conflictos y respuestas tardías; generaciones, recuperación y renovación SFTP; omisiones sin acreditar recursos; catálogo exclusivo de AWS; y retención del bucket junto con su política HTTPS. Los detalles ejecutables están en las pruebas enlazadas desde [AGENTS.md](../AGENTS.md).

Launcher con DOM simulado: generación desde los pasos, espera al switch sin arranque automático, avance solo con proceso listo y pausa para aceptación; arranque fallido conserva el error. API con runtime de prueba: rechazo del arranque desde Ejecutar paso y confirmación al usar el control del servidor. También conservación de borradores y scroll del panel principal, barra lateral y lista de secretos; el scroll se reinicia al cambiar de vista. Las trazas con fixtures comprueban rutas, escape HTML y ausencia de valores secretos. Pendiente de revisión visual en navegador.

SFTP con fixtures: bloqueo raíz antes del inventario y rechazo del borrado si cambia; continuación tras fallos por entrada y conservación de `.htaccess` con restos; resumen final verificado o marcado como no verificable; reintento con inventario/confirmación nuevos. La limpieza de Actualización conserva la generación seleccionada, acepta carpetas cortas/UUID y registra fallos parciales sin leer sobres/claves. API/snapshots conservan los IDs cortos. No acredita el efecto HTTP en Apache ni la recuperación del hosting real.

Activación de Dinahosting: 65 regresiones del destino y TypeScript del asistente correctos tras distinguir alta inicial y reinicio; el diálogo usa los metadatos reales del plan y conserva la confirmación manual. Estas regresiones no realizan operaciones sobre el panel real.

MariaDB: caducidad, persistencia, CAS entre pools, revisiones y consumo atómico comprobados con base real; falta persistencia de la demo tras reiniciar. Versión **11.8** comunicada por el usuario.

## Siguiente trabajo

1. **Mantener Local y Dinahosting.** Conservar las regresiones de instalación, actualización y desinstalación ya validadas. Repetir el [checklist](deployment/dinahosting.md) en nuevas publicaciones y mantener permisos, protección HTTP, copias y aislamiento por entorno.
2. **Completar el launcher AWS.** Controlador/identidad, plataformas y pipelines, seguimiento por SHA, generaciones en Secrets Manager, control previo a Publish y Desmantelamiento; conservar publicación automática desde dev/main. [Fases](aws.md#estado-recuperación-y-fases-de-implementación).
3. **Aceptar AWS real: dev y después main.** Personalizar cuenta/zona/repositorio y verificar IAM, DNS/TLS, Cognito, datos, coexistencia y aislamiento. Resolver la política de caché HTML/retención de assets y las cabeceras de seguridad del frontend CloudFront; las carencias están confirmadas por código/síntesis, sin reproducción remota. [Publicación y límites actuales](aws.md#comandos). [Checklist](deployment/aws.md).
4. **Verificar recuperación y retirada AWS.** Probar restauración, retención/eliminación y reinstalación con datos ficticios, incluida política HTTPS retenida. Fijar las bases Docker por digest tras construirlas.

También pendientes: persistencia local de la demo con MariaDB y revisión visual/accesible de Secretos, switch, guardado, arrastre, conflictos y responsive. Mejoras no bloqueantes: OpenAPI con cookie/CSRF/413 y diagnósticos operativos saneados más completos.
