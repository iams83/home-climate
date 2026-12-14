# Checklist: Dinahosting

[Índice](README.md) · [Contrato y diagnóstico](../dinahosting.md)

Para ejecutar y monitorizar desde un agente, usa el [CLI de Deploy Assistant](../../utils/deploy-assistant/CLI.md) con `--destination dinahosting` en cada invocación. Mantén este checklist para el panel, la revisión de publicación/borrado y la aceptación; la contraseña llega al cliente por un canal privado.

Si has desactivado recursos con `provider: none`, omite la preparación de SQL/Google/ficheros y sus pruebas cuando no correspondan. La protección del runtime sigue siendo obligatoria. [Recursos opcionales](../configuracion.md#recursos-opcionales).

Flujo: **preparar hosting → comparar por SFTP → activar mantenimiento (revisar copias y autorizar limpieza) → publicar con el launcher (subida verificada y luego limpieza de extras en el mismo paso) → dar de alta la aplicación (Primera instalación) o reiniciar (Actualización) → aceptar → limpiar runtimes si es Actualización**. El bundle se compila localmente y no requiere instalar dependencias en el servidor.

## Preparación del hosting — una vez por entorno

- [ ] Confirmar Node **>= 22.16**, Passenger, HTTPS, SFTP y base MySQL/MariaDB propia con InnoDB y [permisos SQL](../desarrollo-local.md#mysql-y-mariadb-desde-local).
- [ ] Preparar URL y directorio SFTP propios por entorno. En Primera instalación, la aplicación Node se dará de alta desde **Servidor → Otras aplicaciones / Ruby & Node** después de publicar el paquete y configurar Passenger, en el paso correspondiente del launcher. [Guía del panel](https://dinahosting.com/ayuda/como-creo-una-aplicacion-con-node-js/).
- [ ] Revisar `app.publicUrl`, `app.homeDir`, acceso SFTP y base asignada en el [montaje](../dinahosting.md#configuración-de-la-instalación). homeDir es la ruta vista por Passenger; SFTP puede usar otra. No declarar campos calculados.
- [ ] Registrar en Google el retorno exacto `<publicUrl>/api/auth/callback`, incluida la subcarpeta.
- [ ] Confirmar lectura de `.htaccess` (0644), SetEnv, protección HTTP de `.local` y lectura de archivos privados por Node (0600). Dar escritura al directorio de ficheros. No definir entorno/revisión que contradigan el paquete ni crear `.env`.
- [ ] Preparar copias de datos y del paquete/generación anteriores; utilizar URL, base y directorios distintos para dev/main.

## Primera publicación y cada actualización

- [ ] Arrancar el [launcher](../../utils/deploy-assistant/README.md#arranque), desbloquear el almacén unificado e introducir/guardar sus referencias pendientes. Los [nombres preparados](../dinahosting.md#montajes-preparados) son referencias, no valores.
- [ ] Seleccionar la rama: main → main, otra rama con nombre → dev. En **Dinahosting → Configuración**, seleccionar el YAML privado con **Aplicar selección de ficheros** y guardar borradores. Configurar `infrastructure.sftp` con la huella SSH contrastada; si Proceso lo solicita, pulsar **Aplicar acceso SFTP**. Preferir un commit limpio para una publicación reproducible.
- [ ] Elegir **Primera instalación** o **Actualización** y **Ejecutar plan**. El primer paso comprueba Git: si está limpio continúa automáticamente; si hay cambios, pregunta si se acepta continuar con una versión que podría no ser trazable. Cancelar detiene el avance. La primera instalación incluye dependencias locales; ambos planes construyen/prueban `release/node`, validan y generan runtime con un nuevo ID/clave. Incluye pruebas de release, no toda la suite `npm run check`.
- [ ] Revisar **Plan de subida y revisión SFTP**: archivos nuevos/distintos se crean/reemplazan y los iguales se conservan; el plan enumera extras públicos por nombre y tamaño. Se envía el contenido de `release/node/`, sin añadir un nivel de directorio; el almacén maestro, datos y claves quedan fuera del bundle.
- [ ] En **Activar mantenimiento**, conservar copias recuperables, detener Passenger o activar mantenimiento y revisar el plan completo. Esta confirmación autoriza borrar los extras enumerados después de subir y verificar el bundle.
- [ ] Confirmar **Subir el paquete por SFTP**. El launcher copia y verifica todos los archivos y solo después vuelve a validar la lista autorizada y elimina esos extras, en la misma operación y sin otra confirmación. No sigue enlaces, no borra carpetas ni lee contenidos; omite rutas privadas/ocultas, el directorio de ficheros configurado, `tmp/` y carpetas comunes de datos. La copia no es atómica. Si falla la subida, la limpieza no comienza; si cambia la lista o falla un borrado, se detiene el plan. Mantener el sitio en mantenimiento, comparar y repetir.
- [ ] Ejecutar **Configurar Passenger automáticamente**, con el almacén desbloqueado. El plan escribe la clave privada y actualiza/verifica el bloque SetEnv y la protección de `.local`. Un conflicto o fallo bloquea el paso siguiente; consultar [el contrato](../dinahosting.md#crear-y-publicar-el-paquete).
- [ ] En **Primera instalación**, completar **Dar de alta a la aplicación en Dinahosting**: crearla en el panel, seleccionar Node compatible, raíz `app.homeDir` y entrada `start.cjs`, arrancarla y confirmar el alta en el launcher. En **Actualización**, completar **Reiniciar Passenger** sobre la aplicación existente. Si no hay reinicio, utilizar parar/arrancar o el mecanismo `tmp/restart.txt` confirmado con soporte. [Reinicio Passenger](https://www.phusionpassenger.com/docs/advanced_guides/troubleshooting/apache/restart_app.html).
- [ ] Completar smoke y aceptación. El plan pausa en tareas manuales/subida; continúa tras confirmarlas. El navegador renueva el acceso SFTP antes de usarlo si el maestro está desbloqueado. Si ha caducado con el maestro bloqueado, desbloquear y repetir el paso; se conserva el progreso.

**Test** construye/valida, conecta, compara y comprueba la publicación existente. No genera, sube, configura Passenger ni reinicia.

Para construir fuera del launcher, seguir el [contrato de identidad](README.md#revisión-que-se-publica), seleccionar `WEB_TEMPLATE_DESTINATION=dinahosting` y ejecutar `npm run test:release` (o `release` después de validar). El montaje/YAML privado no se lee en compilación. Conservar cada paquete antes de reconstruir el siguiente entorno.

## Aceptación y recuperación

- [ ] Abrir web, `<publicUrl>/api/health`, `/api/docs` y `/api/openapi.json` con el mismo prefijo; confirmar HTTPS y API sin caché.
- [ ] Obtener 200 en `<publicUrl>/api/health` sin iniciar sesión: comprueba secretos, ficheros, base de datos e identidad. Si devuelve 503, consultar el [diagnóstico privado de recursos](../dinahosting.md#recursos-sin-iniciar-sesión). Las escrituras se verifican con la demo.
- [ ] Exigir la identidad exacta publicada: `npm run smoke -- URL proyecto entorno revisión`. Proyecto, entorno y revisión deben coincidir con el paquete.
- [ ] Comprobar 403/404 para fuentes/configuración, `start.cjs`, metadatos del paquete, `swagger-ui/` físico, `.htaccess`, snapshot, sobre, clave y `.local/diagnostics/{auth,health}.log`. El launcher lo verifica sin leer sus cuerpos e indica la ruta/HTTP que falla. Si Apache sirve archivos existentes, reaplicar **Configurar Passenger automáticamente** con el launcher actualizado. Swagger permanece accesible a través de `/api/docs`.
- [ ] Probar Google, nota, fichero y HMAC; reiniciar y verificar persistencia, sesión, logout/nuevo login y aislamiento dev/main. Si falla antes de Google, seguir [diagnóstico](../dinahosting.md#login-antes-de-llegar-a-google).
- [ ] Con sesión iniciada, probar Enviar/Enter y el eco WebSocket, reconexión y cierre de sesión. Comprobar que el proxy del plan permite upgrade y conexiones duraderas; HTTP/health correctos no acreditan WebSocket. Consultar [límites del hosting](../dinahosting.md#websocket-y-sse).
- [ ] Comprobar SQL/TLS, limpieza de caducados y copias/restauración. Registrar resultados reales del fork en `product/docs/`.
- [ ] Para recuperar, mantener Passenger detenido y restaurar desde una copia externa el paquete, snapshot, sobre y clave de la misma generación, junto a su selección en `.htaccess`; reiniciar y ejecutar smoke de esa revisión. El launcher solo publica el checkout actual. [Procedimiento y límites](../dinahosting.md#actualización-y-comprobación-real).

- [ ] Solo en **Actualización**, completar **Eliminar runtimes obsoletos** después de reinicio, smoke y aceptación sin omisiones. Revisar generación conservada y pendientes; repetir si hace falta. Las copias de recuperación deben estar fuera de `.local/runtime` antes de este paso. [Alcance de la limpieza](../dinahosting.md#limpieza-de-runtimes-tras-actualizar). Primera instalación y Test no la ejecutan; assets y datos externos se limpian manualmente.

## Desinstalación completa de una instalación

- [ ] Seleccionar la rama/entorno y aplicar el acceso SFTP. Elegir **Desinstalación** en Proceso y revisar host y carpeta exclusiva de esa instalación.
- [ ] Detener Passenger desde el panel y conservar las copias necesarias del contenido y de SQL fuera de la carpeta que se va a vaciar. Confirmar la tarea manual.
- [ ] Conectar y ejecutar **Bloquear acceso HTTP**: reemplaza todo el `.htaccess` raíz por reglas de denegación y verifica contenido/permisos. Confirmar que Apache las aplica; mantener Passenger detenido.
- [ ] Ejecutar **Enumerar todo el contenido SFTP**; revisar toda la lista, incluidos ocultos, datos, sobres y claves remotos. El inventario no descarga contenidos.
- [ ] Abrir **Borrar el contenido SFTP**, revisar host, entorno, raíz y lista, y confirmar el borrado irreversible. Si falla una entrada, esperar a que termine con las demás y revisar **Pendientes de borrar**, con rutas y motivos. Las carpetas con hijos y sus protecciones `.htaccess` se conservan. Una lista no verificada requiere recuperar la conexión y consultar de nuevo. Mantener Passenger detenido, pulsar **Volver a enumerar para reintentar** y confirmar solo los restos. Revisar la ruta y el código del error; si indica permisos, revisar el acceso del usuario SFTP a la carpeta padre con el hosting. Solo dar por terminado el borrado cuando se verifique la carpeta vacía.
- [ ] Seguir **Retirar los recursos del panel**: borrar la aplicación y carpeta vacía, SQL y su usuario exclusivos, revisar dominio/DNS/TLS, acceso SFTP y retorno Google; retirar manualmente datos externos y entradas locales que ya no se necesiten. Conservar recursos compartidos y copias elegidas. Confirmar el último paso.

Consultar [el alcance y los límites](../dinahosting.md#desinstalación). SFTP solo vacía su carpeta seleccionada; no elimina la base de datos ni otros recursos del panel. La operación se realiza por separado para dev y main.
