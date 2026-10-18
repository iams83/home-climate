# Estado y próximos pasos

Evidencia vigente al **18 de octubre de 2026**. Los contratos están en [arquitectura](arquitectura.md) y [configuración](configuracion.md); el historial de cambios pertenece a Git.

## Operación real

| Destino     | Verificado                                                                                                                                                                                                | Pendiente                                                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Local       | El usuario confirma instalación, actualización y desinstalación repetidas. Google, nota, fichero, HMAC y reutilización tras reiniciar.                                                                    | Persistencia de la demo con MariaDB.                                                                                             |
| Dinahosting | Instalación, actualización y desinstalación previamente confirmadas por el usuario. Nueva instalación main con 403 de Apache: identificado un resto del bloqueo de Desinstalación en el `.htaccess` raíz. | Corrección del launcher implementada; pendiente confirmar recuperación HTTP y repetir el [checklist](deployment/dinahosting.md). |
| AWS         | Infraestructura y pipelines implementados; editor y comprobación Git del launcher reales.                                                                                                                 | Proceso del launcher y publicación de subconjuntos de secretos; primera publicación real y aceptación dev/main.                  |

Comprobación actual del frontend en Local/main: «Backend conectado», saludo, cuatro recursos OK, recomprobación y lectura privada con la sesión existente. La UI se actualiza con Lit y mantiene la CSP sin scripts inline ni intentos de `eval`. Regresiones en [frontend-health](../tests/frontend-health.test.mjs) y [frontend-runtime](../tests/frontend-runtime.test.mjs).

Estilos del launcher comprobados en navegador: «Operaciones previstas» usa el componente compartido de Local/Dinahosting/AWS, y «Runtime local seleccionado» presenta las rutas con tipografía monoespaciada y ajuste de línea. El resumen se revisó con datos ficticios y rutas largas, sin leer secretos reales; TypeScript del asistente correcto.

Se han retirado los marcos exteriores de los paneles, las operaciones y las rutas del runtime, conservando fondos y separadores internos. El formato CSS está comprobado; falta revisar visualmente este último ajuste, ya que el navegador no pudo conectar con el launcher.

MariaDB **11.8**: caducidad, persistencia del adaptador, CAS entre pools, revisiones y consumo atómico comprobados con una base real. Falta verificar la demo tras reiniciar.

## Comprobaciones automatizadas

Node **24.19.0**, npm **11.17.0**, sin perfiles privados y con SQL externo desactivado. Las pruebas de sockets/procesos se ejecutaron fuera del aislamiento de Windows.

| Comprobación            | Resultado                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aplicación y launcher   | **302 correctas en dev y en main**; una integración SQL real omitida en cada entorno.                                                                              |
| TypeScript del launcher | Correcto.                                                                                                                                                          |
| Passenger y planes      | **76 regresiones correctas**: reinstalación retira solo el bloqueo global generado por Desinstalación; conserva reglas propias, protección privada e idempotencia. |
| Recursos opcionales     | Configuración/snapshot, runtime, health, UI y smoke con `provider: none` correctos; sin accesos a recursos desactivados ni fallback en memoria.                    |
| Infraestructura         | **11 correctas**, incluidas combinaciones opcionales en dev/main; cuatro stacks sintetizados.                                                                      |
| Empaquetado             | **8 correctas en dev y en main**, incluido Lambda sin base de datos, ficheros ni Cognito, sin llamadas AWS.                                                        |
| Documentación           | Enlaces y anclajes locales, formato y comandos contrastados con las fuentes.                                                                                       |

Transportes Node incorporados a la API pública mayor 1 y demo de eco WebSocket comprobados en dev/main: raíz/subcarpeta, sesión y Origin, revalidación por mensaje y periódica, revocación, tamaño/binario, aislamiento entre conexiones, reconexión y descarte de respuestas tardías. El fork generado incluye su propio eco; el proxy Vite transporta upgrade y conserva Origin externo. SSE cancela su productor al revocar sesión o cerrar la aplicación. La caché de credenciales máquina comparte lecturas, caduca en un segundo y falla sin reutilizar valores vencidos.

El paquete Passenger simulado devuelve el eco sobre un socket real; las dos regresiones Lambda HTTP siguen ejecutándose. La comprobación de rechazo AWS para productos exclusivamente Node se omite en la plantilla, que admite AWS. Los controles de Lit se comprobaron también en un DOM de prueba con dependencias de Argos: campo editable, envío por formulario, respuesta de solo lectura y texto escapado. Esto no acredita un navegador con Google real ni el proxy público de Dinahosting; queda pendiente ejecutar allí el [checklist WebSocket](deployment/dinahosting.md#aceptación-y-recuperación).

Cobertura relevante:

- Sesión/CSRF, revisión condicional, caducidad y respuestas tardías; selección de proveedores y seis composiciones públicas.
- Launcher: generaciones cifradas, recuperación/renovación SFTP, consentimiento Git, huella de fuentes, arranque manual, omisiones y aceptación. Las pruebas de protocolo no acreditan el panel real ni el efecto de `.htaccess` en Apache.
- [Actualización de un fork](../tests/product-update.test.mjs): historial Git real, sustitución de demo por negocio, dependencia propia y conflicto de lockfile. Conserva las fuentes del producto y comprueba rutas privadas, archivos estáticos y bundle Lambda HTTP API v2 sin llamadas a AWS.
- CDK/IAM: separación por proyecto/entorno, permisos y frontera del producto, retención y política HTTPS del bucket. Síntesis, SDK/OIDC simulados y Passenger simulado no acreditan despliegue ni permisos efectivos.

## Siguiente trabajo

1. **Mantener Local/Dinahosting y aceptar forks reales.** Conservar regresiones y verificar el flujo demo → negocio → actualización con los proveedores de cada fork. La validación de esta plantilla no valida automáticamente un proyecto derivado.
2. **Completar el launcher AWS.** Implementar controlador/identidad, plataformas/pipelines, seguimiento por SHA, generaciones en Secrets Manager, control previo a Publish y desmantelamiento. Seguir las [fases acordadas](aws.md#estado-recuperación-y-fases-de-implementación).
3. **Aceptar AWS: dev antes de main.** Personalizar cuenta/zona/repositorio; comprobar IAM, DNS/TLS, Cognito, datos y coexistencia. Resolver caché HTML, retención de assets y cabeceras del frontend CloudFront. Seguir el [checklist AWS](deployment/aws.md).
4. **Verificar recuperación y retirada AWS.** Probar restauración, retención/eliminación y reinstalación; fijar imágenes base por digest tras construirlas.

También pendientes: persistencia de la demo con MariaDB y revisión visual/accesible del gestor de secretos, switch, guardado, arrastre, conflictos y responsive del launcher. Mejoras no bloqueantes: OpenAPI con cookie/CSRF/413 y diagnósticos operativos saneados más completos.
