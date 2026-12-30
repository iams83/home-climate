// Descriptive plans, never evidence that an operation has already succeeded.
const common = {
  'git-clean': [
    'Consultar rama y SHA con git branch --show-current y git rev-parse; consultar preparados, modificaciones y no versionados con git status --porcelain.',
    'Calcular huellas del estado Git y de las fuentes para detectar cambios posteriores. Solicitar consentimiento vigente si hay cambios; no crear commits ni copiar archivos.',
  ],
  dependencies: [
    'Ejecutar npm ci en la raíz con package.json y package-lock.json; reinstalar node_modules y los enlaces de los workspaces.',
    'Comprobar el código de salida y mostrar la salida pública del proceso. Local omite esa salida si hay un YAML privado seleccionado. Este paso no instala dependencias en el hosting.',
  ],
  smoke: [
    'Consultar <URL>/api/hello y /api/health: comprobar proyecto, entorno, revisión y estado de secretos, ficheros, documentos e identidad.',
    'Comprobar JSON en /api/auth/session y 404 en /api/unknown.',
    'Descargar el HTML y sus scripts/hojas de estilo; contrastar identidad frontend/backend, origen, tipo de contenido y assets no vacíos. Rechazar redirecciones.',
  ],
  accept: [
    'Comprobación manual: iniciar sesión, guardar y recuperar nota, subir y recuperar fichero y comprobar HMAC.',
    'Reiniciar la aplicación, comprobar persistencia, cerrar sesión y volver a entrar. Registrar la confirmación del usuario en el historial de esta sesión.',
  ],
};
const build = [
  'Compilar contracts, config y backend en packages/*/dist y apps/backend/dist; Vite genera apps/frontend/dist con HTML y assets.',
  'Preparar los assets Swagger en .generated/swagger-ui y guardar .generated/ENVIRONMENT, .generated/REVISION y .generated/SOURCE_FINGERPRINT tras un build correcto y estable.',
];
const local = {
  prepare: [
    'Comprobar Node ≥ 22.16, rama, SHA, huella de fuentes y presencia de package-lock.json en la raíz seleccionada.',
    'Comprobar dependencias existentes para actualización/test; main selecciona main y las demás ramas con nombre seleccionan dev. No se generan archivos.',
  ],
  build: [
    ...build,
    'Volver a consultar Git y contrastar entorno, revisión y huella de fuentes con el build; invalidar preparación anterior si falla o cambia el checkout.',
  ],
  config: [
    'Componer config/base.yaml → config/environments/<entorno>.yaml → config/destinations/local.yaml → montaje opcional → YAML privado seleccionado.',
    'Resolver variables, validar esquema/proveedores y URL/puerto de loopback; comprobar identidad del build. Mostrar rutas y proyección pública sin abrir el sobre cifrado.',
  ],
  runtime: [
    'Validar todas las capas guardadas y referencias; en el navegador, comprobar entradas no vacías en el almacén desbloqueado y cifrar solo las necesarias con una contraseña nueva.',
    'Guardar la contraseña de generación cifrada en el almacén unificado. Crear .local/<entorno>/local/deployments/<UUID>/runtime.yaml y secrets.enc.json con permisos solicitados 0600.',
    'Actualizar .local/<entorno>/local/current-runtime.json mediante temporal y renombrado; conservar rutas y huellas, sin contraseña. Verificar generación, archivos y huellas antes de armar el servidor apagado.',
  ],
  tests: [
    'Ejecutar node scripts/test.mjs app con entorno y revisión del build; descubrir las suites y fallar si no hay pruebas.',
    'Usar fixtures y directorios temporales de pruebas, sin credenciales heredadas ni integración SQL externa. Comprobar el código de salida y mostrar resultados.',
  ],
  start: [
    'Si runtime.lanHost está configurado, abrir el puente TCP de esa IPv4 privada hacia el servidor de loopback; cerrarlo junto con la aplicación. Un fallo del puente impide confirmar el arranque.',
    'Esperar a que el usuario encienda Servidor local desde el switch de la cabecera; el plan no inicia el proceso automáticamente.',
    'Comprobar preparación e identidad y, en arranque normal, probar que el puerto de loopback esté libre.',
    'Verificar runtime.yaml y secrets.enc.json de la generación seleccionada; entregar su clave al proceso en memoria y lanzar application-worker.mjs, que importa apps/backend/dist/server.js y llama a startServer.',
    'Esperar la confirmación de arranque del proceso antes de completar el paso y avanzar a Comprobar la publicación. Los proveedores pueden crear la base de datos y directorios de ficheros en sus rutas configuradas.',
  ],
  stop: [
    'Enviar la parada al proceso propio y esperar su salida; liberar el control del proceso y registrar la parada. Los procesos ajenos no se adoptan.',
  ],
};
const dinahosting = {
  'block-http': [
    'Reemplazar por completo <carpeta SFTP>/.htaccess con Require all denied y una regla RewriteRule [F,END]; las directivas anteriores se sustituyen.',
    'Escribir mediante temporal y renombrado, verificar contenido y permisos 0644. Enumerar después el inventario de borrado; volver a comprobar el bloqueo antes de eliminar archivos.',
  ],
  'prune-runtime': [
    'Exigir publicación, configuración Passenger, reinicio, smoke y aceptación correctos sin omisiones; verificar que .htaccess sigue seleccionando la generación vigente.',
    'Enumerar nombres/metadatos de .local/runtime y conservar la carpeta vigente. Borrar los archivos de las otras generaciones y después sus carpetas, sin seguir enlaces ni leer sobres o claves.',
    'Verificar los restos e informar de las carpetas pendientes. El navegador o CLI retira del almacén unificado las claves del mismo entorno cuya generación consta como eliminada.',
  ],
  prepare: [
    'Comprobar Node ≥ 22.16, rama, SHA y entorno; validar perfil de instalación, URL HTTPS y carpeta SFTP absoluta del destino seleccionado.',
    'Consultar configuración de acceso aplicada en esta sesión. La conexión y la huella SSH se comprueban por red en el paso Conexión SFTP.',
  ],
  build: [
    ...build,
    'Ejecutar npm run test:release: reconstruir release/node y release/aws; copiar configuración pública, Swagger, frontend y start.cjs y empaquetar dependencias JavaScript del backend.',
    'Generar package.json, ENVIRONMENT y REVISION en los paquetes; ejecutar pruebas de artefactos Node/Passenger y Lambda con fixtures.',
    'Enumerar release/node, tamaños y SHA-256; verificar identidad y huella de fuentes. Ese inventario es el origen de la comparación y subida.',
  ],
  config: [
    'Cargar la configuración pública del paquete Node/Passenger y comprobar proyecto y entorno contra el inventario construido.',
    'Validar el perfil Passenger sin incorporar montaje, YAML privado ni secretos al bundle. La composición privada se valida al generar el runtime.',
  ],
  runtime: [
    'Validar capas y variables; comprobar secretos necesarios en el navegador con el almacén guardado y desbloqueado.',
    'Asignar un ID aleatorio de ocho caracteres alfanuméricos, preparar runtime.yaml con referencias y cifrar el subconjunto en secrets.enc.json. Guardar su contraseña cifrada en el almacén unificado.',
    'Mantener YAML y sobre preparados en memoria del launcher para <carpeta SFTP>/.local/runtime/<ID>/. Este paso todavía no escribe esos archivos en el hosting.',
  ],
  connect: [
    'Abrir sesión SFTP con el acceso vigente y verificar la huella SSH fijada antes de autenticar.',
    'Consultar existencia y tipo de la carpeta remota; rechazar un destino incompatible y cerrar la conexión al terminar. No copiar archivos.',
  ],
  compare: [
    'Recorrer los archivos del inventario release/node; comprobar rutas remotas sin seguir enlaces, consultar tamaños y leer contenido del bundle para calcular SHA-256.',
    'Clasificar cada archivo como crear, reemplazar o sin cambios; enumerar nombres y tamaños de ficheros públicos extra, sin seguir enlaces ni leer su contenido. Guardar la revisión en memoria para autorizar la limpieza en Activar mantenimiento.',
  ],
  maintenance: [
    'Tarea manual en el panel: comprobar Node/Passenger, HTTPS, base y usuario SQL propios con InnoDB, permisos de datos, retorno OAuth, rutas y variables privadas de este entorno.',
    'Conservar fuera del destino copias recuperables del paquete anterior, la base de datos, los ficheros de usuario y las generaciones anteriores. El asistente registra tu confirmación; no crea esas copias.',
    'Después, detener Passenger o activar mantenimiento y revisar el plan de archivos. Esta confirmación autoriza subir el paquete por SFTP y eliminar después los extras enumerados tras verificar la subida. La sustitución del paquete completo no es atómica.',
    'Mantener el sitio detenido ante fallos hasta completar la publicación o restaurar la copia anterior.',
  ],
  upload: [
    'Recomparar el destino contra el plan confirmado; abortar si ha cambiado. Para cada archivo cambiado comprobar el hash local y crear las carpetas necesarias.',
    'Copiar release/node/<ruta> → <carpeta SFTP>/<ruta>, releer la copia y comprobar tamaño/SHA-256. Escribir REVISION al final. Solo después, volver a inventariar y eliminar los ficheros/enlaces extra de la lista autorizada en Activar mantenimiento; verificar que ya no están y bloquear el avance si queda alguno.',
    'Publicar o comprobar .local/runtime/<ID>/secrets.enc.json y runtime.yaml de la generación preparada; solicitar 0600 al crearlos y comprobar el contenido. Conservar generaciones anteriores.',
  ],
  passenger: [
    'Releer runtime.yaml y el sobre remoto y contrastar sus huellas con la generación preparada antes de cambiar Passenger.',
    'Escribir y verificar .local/.htaccess (0644), .local/runtime/<ID>/passenger-key.json (0600) y el bloque gestionado del .htaccess raíz (0644), mediante temporales y renombrado.',
    'Proteger código/configuración y .local; fijar destino, ruta de runtime y ruta de clave para Passenger. Conservar las demás directivas; no mostrar la contraseña ni reiniciar desde este paso.',
  ],
  restart: [
    'Tarea manual: reiniciar la aplicación existente desde Servidor → Otras aplicaciones en Dinahosting.',
    'Comprobar antes de registrar la confirmación que la generación esté publicada y Passenger configurado; la disponibilidad HTTP se verifica en el smoke posterior.',
  ],
  smoke: [
    ...common.smoke,
    'Solicitar rutas físicas de código/configuración, diagnósticos, .htaccess y generación publicada; exigir HTTP 403/404 y cancelar los cuerpos sin leerlos.',
  ],
  accept: [
    ...common.accept,
    'Comprobar manualmente aislamiento de datos y sesiones entre dev/main y otras instalaciones.',
  ],
  retire: [
    'Tarea manual: detener Passenger y conservar fuera de la carpeta a borrar las copias de paquete, ficheros, SQL y generaciones. Confirmar carpeta exclusiva y alcance.',
  ],
  inventory: [
    'Enumerar con list/lstat todos los archivos, ocultos, enlaces y subcarpetas, sin leer contenidos ni seguir enlaces; rechazar raíces inseguras y solapamientos.',
    'Guardar en memoria un inventario con identificador de revisión y mostrar las rutas para confirmar antes de borrar.',
  ],
  remove: [
    'Exigir inventario y confirmación vigentes; volver a comprobar el contenido antes de borrar y rechazar cambios.',
    'Eliminar archivos y enlaces individualmente y después carpetas vacías con rmdir; registrar cada éxito o fallo y continuar con las demás entradas. Conservar .htaccess mientras proteja contenido pendiente.',
    'Consultar al final los restos y mostrar sus rutas y motivos; si no se puede completar esa consulta, indicar que la lista no está verificada. No acreditar el borrado completo si quedan entradas. Reintentar exige inventario y confirmación nuevos.',
  ],
  cleanup: [
    'Tarea manual: retirar aplicación Passenger, base/usuario SQL, DNS/TLS, acceso SFTP y retorno OAuth que sean exclusivos de esta instalación.',
    'Revisar datos en rutas externas y entradas locales del almacén; conservar recursos compartidos y copias necesarias. Registrar confirmación sin ejecutar cambios en los paneles.',
  ],
};
export function stepOperations(destination, id, process) {
  if (destination === 'dinahosting' && id === 'restart' && process === 'install')
    return [
      'Tarea manual: crear la aplicación Node desde Servidor → Otras aplicaciones / Ruby & Node en Dinahosting, después de publicar el paquete y configurar Passenger.',
      'Seleccionar Node compatible, la raíz app.homeDir y start.cjs como entrada; arrancar la aplicación y confirmar el alta. Este paso no crea archivos ni realiza llamadas al panel desde el launcher.',
      'Comprobar que la generación esté publicada y Passenger configurado antes de registrar la confirmación; el smoke posterior verificará la disponibilidad HTTP.',
    ];
  return (destination === 'local' ? local : dinahosting)[id] ?? common[id] ?? [];
}
