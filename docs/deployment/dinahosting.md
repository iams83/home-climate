# Checklist: Dinahosting

[Índice](README.md) · [Contrato y diagnóstico](../dinahosting.md)

Flujo: **preparar hosting → ejecutar plan del launcher → reiniciar en el panel → aceptar**. El bundle se compila localmente y no requiere instalar dependencias en el servidor.

## Preparación del hosting — una vez por entorno

- [ ] Confirmar Node **>= 22.16**, Passenger, HTTPS, SFTP y base MySQL/MariaDB propia con InnoDB y [permisos SQL](../desarrollo-local.md#mysql-y-mariadb-desde-local).
- [ ] Crear una aplicación por entorno en **Servidor → Otras aplicaciones / Ruby & Node**, con su directorio y `start.cjs` como entrada. [Guía del panel](https://dinahosting.com/ayuda/como-creo-una-aplicacion-con-node-js/).
- [ ] Revisar `app.publicUrl`, `app.homeDir`, acceso SFTP y base asignada en el [montaje](../dinahosting.md#configuración-de-la-instalación). homeDir es la ruta vista por Passenger; SFTP puede usar otra. No declarar campos calculados.
- [ ] Registrar en Google el retorno exacto `<publicUrl>/api/auth/callback`, incluida la subcarpeta.
- [ ] Confirmar lectura de `.htaccess` (0644), SetEnv, protección HTTP de `.local` y lectura de archivos privados por Node (0600). Dar escritura al directorio de ficheros. No definir entorno/revisión que contradigan el paquete ni crear `.env`.
- [ ] Preparar copias de datos y del paquete/generación anteriores; utilizar URL, base y directorios distintos para dev/main.

## Primera publicación y cada actualización

- [ ] Arrancar el [launcher](../../utils/deploy-assistant/README.md#arranque), desbloquear el almacén unificado e introducir/guardar sus referencias pendientes. Los [nombres preparados](../dinahosting.md#montajes-preparados) son referencias, no valores.
- [ ] Seleccionar la rama: main → main, otra rama con nombre → dev. Guardar YAML, revisar la huella SSH por un canal de confianza y aplicar **Dinahosting → Configuración**. Preferir un commit limpio para una publicación reproducible.
- [ ] Elegir **Primera instalación** o **Actualización** y **Ejecutar plan**. El primer paso comprueba Git: si está limpio continúa automáticamente; si hay cambios, pregunta si se acepta continuar con una versión que podría no ser trazable. Cancelar detiene el avance. La primera instalación incluye dependencias locales; ambos planes construyen/prueban `release/node`, validan y generan runtime con un nuevo ID/clave. Incluye pruebas de release, no toda la suite `npm run check`.
- [ ] Revisar **Plan de subida**: archivos nuevos/distintos se crean/reemplazan y los iguales/adicionales se conservan. Se envía el contenido de `release/node/`, sin añadir un nivel de directorio; el almacén maestro, datos y claves quedan fuera del bundle.
- [ ] Detener la aplicación o activar mantenimiento antes de confirmar **Subir el paquete por SFTP**. La copia no es atómica. Esperar verificación de hashes, incluido snapshot/sobre de la nueva generación. Si falla, mantener el sitio detenido, corregir y repetir comparación/subida.
- [ ] Ejecutar **Configurar Passenger automáticamente**, con el almacén desbloqueado. El plan escribe la clave privada y actualiza/verifica el bloque SetEnv y la protección de `.local`. Un conflicto o fallo bloquea el paso siguiente; consultar [el contrato](../dinahosting.md#crear-y-publicar-el-paquete).
- [ ] **Reiniciar Passenger** desde el panel y confirmar en el launcher. Si no hay reinicio, utilizar parar/arrancar o el mecanismo `tmp/restart.txt` confirmado con soporte. [Reinicio Passenger](https://www.phusionpassenger.com/docs/advanced_guides/troubleshooting/apache/restart_app.html).
- [ ] Completar smoke y aceptación. El plan pausa en tareas manuales/subida; continúa tras confirmarlas. El navegador renueva el acceso SFTP antes de usarlo si el maestro está desbloqueado. Si ha caducado con el maestro bloqueado, desbloquear y repetir el paso; se conserva el progreso.

**Test** construye/valida, conecta, compara y comprueba la publicación existente. No genera, sube, configura Passenger ni reinicia.

Para construir fuera del launcher, seguir el [contrato de identidad](README.md#revisión-que-se-publica), seleccionar `WEB_TEMPLATE_DESTINATION=dinahosting` y ejecutar `npm run test:release` (o `release` después de validar). El montaje/YAML privado no se lee en compilación. Conservar cada paquete antes de reconstruir el siguiente entorno.

## Aceptación y recuperación

- [ ] Abrir web, `<publicUrl>/api/health`, `/api/docs` y `/api/openapi.json` con el mismo prefijo; confirmar HTTPS y API sin caché.
- [ ] Obtener 200 en `<publicUrl>/api/health` sin iniciar sesión: comprueba secretos, ficheros, base de datos e identidad. Si devuelve 503, consultar el [diagnóstico privado de recursos](../dinahosting.md#recursos-sin-iniciar-sesión). Las escrituras se verifican con la demo.
- [ ] Exigir la identidad exacta publicada: `npm run smoke -- URL proyecto entorno revisión`. Proyecto, entorno y revisión deben coincidir con el paquete.
- [ ] Comprobar 403/404 para fuentes/configuración, `start.cjs`, metadatos del paquete, `swagger-ui/` físico, `.htaccess`, snapshot, sobre, clave y `.local/diagnostics/{auth,health}.log`. El launcher lo verifica sin leer sus cuerpos e indica la ruta/HTTP que falla. Si Apache sirve archivos existentes, reaplicar **Configurar Passenger automáticamente** con el launcher actualizado. Swagger permanece accesible a través de `/api/docs`.
- [ ] Probar Google, nota, fichero y HMAC; reiniciar y verificar persistencia, sesión, logout/nuevo login y aislamiento dev/main. Si falla antes de Google, seguir [diagnóstico](../dinahosting.md#login-antes-de-llegar-a-google).
- [ ] Comprobar SQL/TLS, limpieza de caducados y copias/restauración. Registrar resultados reales en [estado](../estado.md).
- [ ] Para recuperar, mantener el sitio detenido y restaurar juntos paquete, snapshot y clave anteriores mediante SFTP externo; reiniciar y ejecutar smoke de esa revisión. El launcher solo publica el checkout actual.

Los datos y generaciones no se borran al publicar. La limpieza de assets antiguos, montajes heredados o generaciones es manual, después de validar publicación y recuperación.

## Desinstalación completa de una instalación

- [ ] Seleccionar la rama/entorno y aplicar el acceso SFTP. Elegir **Desinstalación** en Proceso y revisar host y carpeta exclusiva de esa instalación.
- [ ] Detener Passenger desde el panel y conservar las copias necesarias del contenido y de SQL fuera de la carpeta que se va a vaciar. Confirmar la tarea manual.
- [ ] Conectar y ejecutar **Enumerar todo el contenido SFTP**; revisar toda la lista, incluidos ocultos, datos, sobres y claves remotos. El inventario no descarga contenidos.
- [ ] Abrir **Borrar el contenido SFTP**, revisar host, entorno, raíz y lista, y confirmar el borrado irreversible. Esperar a que termine cada eliminación y a la verificación de carpeta vacía. Ante fallo, mantener Passenger detenido, pulsar **Volver a enumerar para reintentar** y confirmar solo los restos. Revisar la ruta y el código del error; si indica permisos, revisar el acceso del usuario SFTP a la carpeta padre con el hosting.
- [ ] Seguir **Retirar los recursos del panel**: borrar la aplicación y carpeta vacía, SQL y su usuario exclusivos, revisar dominio/DNS/TLS, acceso SFTP y retorno Google; retirar manualmente datos externos y entradas locales que ya no se necesiten. Conservar recursos compartidos y copias elegidas. Confirmar el último paso.

Consultar [el alcance y los límites](../dinahosting.md#desinstalación). SFTP solo vacía su carpeta seleccionada; no elimina la base de datos ni otros recursos del panel. La operación se realiza por separado para dev y main.
