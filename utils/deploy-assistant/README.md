# Asistente de despliegue

Web Node local en `utils/deploy-assistant`. Local y Dinahosting ejecutan pasos reales; AWS permite configurar, pero su proceso y la publicación de secretos siguen pendientes. La evidencia está en [estado](../../docs/estado.md).

## Arranque

Desde la raíz, con Node 22.16 o superior y dependencias de la aplicación instaladas:

Las dependencias del launcher, incluido esbuild, son independientes: `--prefix` las instala; **Instalar dependencias** en Local/Dinahosting ejecuta `npm ci` de la aplicación. Detén el launcher antes de reinstalar sus propias dependencias. Si Windows bloquea esbuild con EPERM, cierra el proceso que lo está usando y repite la instalación.

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abre <http://127.0.0.1:4317>. Reinicia el launcher y recarga la web después de actualizar fuentes. Desbloquea el almacén unificado `.local/local/secrets.enc.json` con su contraseña; si falta, créalo desde **Secretos**. Si has perdido la contraseña, borra manualmente ese fichero y pulsa **Recargar fichero** en Secretos. Solo cuando ya no existe se ofrece crear una contraseña nueva y empezar de cero. Se pierden sus entradas y las contraseñas de generaciones previas: añade los secretos y genera otro runtime. Este es el único almacén maestro; los sobres de runtime son subconjuntos derivados con contraseñas independientes. La aplicación usa otro puerto, por defecto 3000.

## Rama y entorno

`main` selecciona main; las demás ramas con nombre seleccionan dev y comparten sus destinos. HEAD separado bloquea el despliegue. El botón de rama ofrece ramas locales, pide confirmación y muestra cambios staged/unstaged/no versionados. Usa `git switch` sin forzar, descartar ni hacer stash. Detén el proceso y termina operaciones/ediciones pendientes antes de cambiar.

Cambiar de rama invalida el proceso de publicación, paquete y comparación. El almacén central y los ficheros adicionales conservan sus sesiones. El [contrato del build](../../docs/deployment/README.md#revisión-que-se-publica) define la identidad publicada.

## Servidor local

1. En **Configuración**, valida/aplica YAML y referencias de acceso. Prepara login/HMAC en **Secretos** de la barra lateral.
2. Ejecuta **Primera instalación** o **Actualización** en orden. Terminan con el sistema armado y apagado.
3. Enciende con **Servidor local**, ejecuta smoke y confirma la aceptación funcional. **Test** también espera el encendido desde la cabecera.

La cabecera muestra el estado del proceso propio también durante la edición, sin reemplazar borradores. Recargar/cerrar la pestaña no detiene Node; cerrar el launcher sí. No adopta procesos ajenos. **Forzar arranque** intenta ejecutar el build disponible sin instalar, compilar ni acreditar preparación. Conserva identidad, loopback y exclusión de arranques; configuración inválida, archivos ausentes o puerto ocupado dejan el proceso apagado.

**Generar runtime local** sigue a la validación y aplica los requisitos de [Secretos del runtime](#secretos-del-runtime). El arranque comprueba composición e integridad de los archivos. Apagar/encender y reiniciar el launcher reutilizan la selección de `current-runtime.json` en `.local/<entorno>/local/`, con rutas/huellas y sin claves. Cada arranque, incluido **Forzar arranque**, exige una generación válida y desbloquear el almacén; las antiguas generaciones de saludo público se rechazan.

## Configuración cifrada de despliegue

Los valores secretos de todos los destinos se guardan en el almacén unificado, con nombres elegidos por el usuario. YAML almacena sus referencias `${secret.nombre}`. El acceso SFTP se configura en `deployment`, según [configuración](../../docs/configuracion.md).

Las referencias complementarias de selección todavía utilizan `deployment.<destino>.<entorno>.config.privatefile` y `config.resourcesfile` dentro del almacén central. Son rutas del hosting para Dinahosting y locales para los demás. El formulario conserva `sftp.uri` y `sftp.fingerprint` antiguos para migración. Los ajustes AWS CLI/SSO siguen siendo tentativos. **Guardar y aplicar selección** guarda estos metadatos cifrados si el almacén está desbloqueado; de otro modo permanecen durante la sesión.

## Configuración YAML

El editor enumera base → entorno → destino → montaje → YAML privado; el catálogo aparece aparte. Las capas versionadas son locales. En Dinahosting, solo las capas privadas seleccionadas requieren SFTP. Conserva borradores de varias capas y muestra mezcla/orígenes. **Guardar borradores** exige resultado válido, contexto vigente, runtime local detenido y versiones sin cambios externos. El guardado es por fichero, sin transacción entre capas; un fallo parcial conserva los borradores restantes. Rechaza enlaces, sobres y credenciales; límite 128 KiB por YAML.

**Resultado efectivo** ofrece **Incluir montaje**, inicialmente activado, y **Resolver secretos**, inicialmente desactivado. Esta última consulta el almacén central desbloqueado para cualquier destino/entorno y muestra valores completos en el navegador. Admite referencias completas y strings compuestos. Si falta una entrada conserva el string y muestra solo su nombre lógico en el error. No envía valores al servidor ni los guarda en borradores. Desmarcarla recupera referencias.

La compilación ignora montaje y YAML privado. El despliegue compone todas las capas. Guardar valida la composición completa independientemente de los checkbox. Las referencias en servicios y demo también se resuelven en ejecución; el acceso de publicación queda excluido del snapshot del servidor.

Desactivar **Incluir montaje** muestra **Vista parcial**, sin exigir campos de ejecución como `app.publicUrl` que puede aportar esa capa. Conserva los errores de YAML/referencias. La validación de ejecución se realiza con todas las capas al guardar o generar el runtime.

AWS sin catálogo muestra identificadores `tentative-*` en memoria, sin escribirlos ni acreditar recursos. Cuenta/región, DNS, repositorio y herramientas se configuran en YAML. El editor comparte las restricciones de CDK. CDK entrega la configuración compuesta con referencias a Lambda mediante variables de despliegue; la publicación del launcher a Secrets Manager sigue pendiente.

## SFTP por URI

```yaml
deployment:
  provider: sftp_copy
  url: sftp://${secret.deployment.sftp.user}@example.invalid:22/home/usuario/app
  password: ${secret.deployment.sftp.password}
  fingerprint: SHA256:HUELLA_VERIFICADA
```

La contraseña separada se codifica como componente URL. Si incluyes usuario/contraseña dentro de `url`, sus componentes deben estar codificados. Puerto predeterminado 22; IPv6 entre corchetes. La carpeta es absoluta y específica; se rechazan raíz genérica, segmentos relativos, consulta y fragmento.

**Consultar huella SSH** obtiene la clave sin autenticar; contrástala por un canal de confianza y guárdala en YAML. La conexión exige esa huella. Las credenciales del servidor caducan a los 30 minutos y se pueden olvidar; reaplica la selección para recuperarlas. No aparecen en comandos, logs ni snapshots.

## Procesos y consola

**Ir al siguiente paso** selecciona sin ejecutar; **Repetir paso** vuelve a ejecutarlo. El historial dura hasta reiniciar el launcher y la aceptación es manual. La consola conserva ANSI/TTY y se puede redimensionar.

Dinahosting construye `release/node`, compara SHA-256 y sube con verificación, conservando archivos adicionales. La copia del paquete no es atómica. Test comprueba una publicación existente sin subir/reiniciar. Passenger, mantenimiento y aceptación siguen siendo manuales; el launcher no ejecuta comandos SSH. Sigue el [checklist](../../docs/deployment/dinahosting.md).

**Proceso** de Dinahosting permite explorar el plan incluso antes de aplicar una conexión SFTP. En ese estado muestra **Pendiente de configuración**, deshabilita la ejecución y no ofrece abrir una aplicación sin URL. **Primera instalación** y **Actualización** incluyen **Generar runtime Dinahosting** después de validar el perfil: el navegador prepara y guarda la clave y el subconjunto cifrado antes de completar el paso. Exige YAML y almacén guardados, todos los secretos necesarios y una generación vigente. La generación se mantiene preparada hasta **Subir el paquete por SFTP**; generar no conecta ni publica si no hay capas privadas remotas seleccionadas. **Test** no genera ni sustituye el runtime publicado.

## Secretos del runtime

No hay una pestaña Secretos dentro de cada destino. En **Local/Dinahosting → Configuración**, **Generar configuración y secretos del runtime** exige YAML y almacén guardados. Instalar/actualizar incorpora el mismo paso. Comprueba variables resueltas y referencias completas; si falta una entrada o está vacía, enumera sus nombres y no crea archivos ni clave. Prepara:

- `runtime.yaml`: resultado efectivo con referencias, sin infraestructura ni acceso SFTP.
- `secrets.enc.json`: únicamente las entradas referenciadas por ese runtime, incluida la firma de la demo y las dependencias antiguas Google/MySQL.
- Una contraseña aleatoria distinta por generación, guardada cifrada bajo `launcher.runtime.<destino>.<entorno>.<generación>.password` en el almacén central.

El navegador descifra y cifra el subconjunto. En Dinahosting, el servidor del launcher recibe únicamente YAML con referencias y el sobre cifrado, sin su clave. La subida publica ambos en `<carpeta SFTP>/.local/<entorno>/dinahosting/deployments/<UUID>/`, con temporales, permisos 0600 y verificación. Local los guarda en `.local/<entorno>/local/deployments/<UUID>/` y entrega su clave al proceso en memoria mediante `keyEnv`, junto con `WEB_TEMPLATE_RUNTIME_CONFIG`. Build/pruebas no reciben claves; la contraseña maestra no sale del navegador. No se sustituyen generaciones anteriores. Cambios de configuración/acceso/contexto invalidan lo preparado; cambiar secretos no altera generaciones existentes.

Antes de reiniciar Passenger, configura `WEB_TEMPLATE_RUNTIME_CONFIG` con la ruta mostrada y la variable `keyEnv` con la contraseña de esa generación. El diálogo permite mostrarla explícitamente desde el almacén central desbloqueado. La configuración y el sobre deben estar fuera del acceso HTTP de Apache. Para recuperar una publicación, restaura conjuntamente paquete, ruta y contraseña anteriores. No se borran generaciones antiguas automáticamente.

AWS continúa usando Secrets Manager y CDK, sin exportación de subconjuntos desde el launcher.

El [diseño del proceso AWS](../../docs/aws.md#diseño-del-proceso-aws-del-launcher) define primera instalación de todos los recursos del proyecto, incluidos los CodePipeline de dev/main; actualización automática por commits; Test; y Tear down con conservación o eliminación explícita de datos. Incluye seguimiento del pipeline y publicación de subconjuntos con una versión de secretos fijada por runtime. Es trabajo pendiente: los pasos AWS actuales siguen simulados y la guía distingue el diseño de los comandos ya implementados.

## Gestor de secretos independiente

**Secretos** muestra primero el almacén unificado, fijo y marcado como fuente del sistema. **Abrir fichero…**, arrastrar un sobre o **Nuevo fichero…** añaden entradas a la lista con su propia contraseña, selección, búsqueda, cambios y bloqueo. Cambiar de fichero no cierra los demás. Bloquear o cerrar afecta solo a esa sesión y pide descartar cambios pendientes. El almacén central no se puede cerrar ni sustituir al abrir otro.

Permite buscar, mostrar valores bajo petición, crear/editar/renombrar/borrar, generar valores, renovar contraseña y guardar/descargar. Los ficheros adicionales no alimentan la configuración. **Copiar entrada/todas al unificado** revisa conflictos antes de sustituir; puedes cancelar y renombrar en origen. La copia no borra el original ni guarda automáticamente el almacén central.

Al desbloquear el almacén unificado, también enumera los secretos solicitados por las configuraciones guardadas de Local, Dinahosting y AWS en dev/main. Los nombres que faltan aparecen como **No introducido todavía**; seleccionarlos muestra qué destinos/entornos los piden y permite **Introducir valor**, con el nombre ya fijado. Los pendientes no se escriben como entradas vacías: solo se crean al darles un valor y deben guardarse mediante **Guardar fichero**. **Actualizar referencias** relee las configuraciones sin descartar los cambios del almacén.

La lista respeta la mezcla de capas y el reemplazo de proveedores, incluye referencias dentro de strings y los nombres lógicos antiguos de Google/MySQL/demo. Consulta las capas locales y el YAML privado seleccionado; no busca ficheros privados automáticamente. La capa privada remota de Dinahosting utiliza la última lectura de su editor, sin abrir conexiones SFTP desde Secretos. Si todavía no se ha consultado, indica que hay que abrir esa configuración para incluirla. Las capas ausentes o inválidas se indican sin mostrar su contenido; los borradores sin guardar no participan.

Formato v1 AES-256-GCM/scrypt compatible con [CLI](../../scripts/secrets.mjs). Contraseña de 16–1024 bytes, diccionario de hasta 64 KiB/1000 entradas y nombres de hasta 256 caracteres. Bloquea tras diez minutos de inactividad sin cambios pendientes. El selector de guardado escribe directamente cuando está disponible; las descargas requieren confirmar que se guardaron.

## Compatibilidad de perfiles anteriores

No hay migración automática de archivos reales. Abre `.local/deployment.enc.json` y los antiguos sobres por destino como ficheros adicionales, introduciendo sus contraseñas privadamente. Copia al almacén central las entradas necesarias, revisa conflictos y guarda. La contraseña de apertura del almacén central no se guarda dentro de él. Sus claves de apertura antiguas dejan de participar en el despliegue.

Revisa nombres duplicados entre destinos: renómbralos y actualiza sus referencias YAML. Trasladar ajustes antiguos mediante **Preparar traslado al YAML privado** sigue preparando un borrador revisable; puede perder comentarios. El formulario SFTP antiguo permite seguir operando durante la migración, pero usa preferentemente `deployment.url/password/fingerprint` en YAML. Conserva los sobres antiguos hasta comprobar la instalación y tus copias.

## Protección y pruebas

Servidor en loopback con Host/Origin/CSRF, cuerpos acotados y acciones/assets enumerados. Ejecuta scripts de un checkout de confianza, sin shell/PIDs arbitrarios. La salida de procesos privados se suprime. Revisa YAML privados y secretos únicamente desde tu sesión local.

`npm test` incluye pruebas del launcher con datos ficticios, SFTP en loopback y fallos simulados. `npm run typecheck:assistant` forma parte de `npm run check`. Smoke comprueba identidad y assets públicos; las simulaciones no acreditan Passenger, Google, AWS ni un despliegue real.
