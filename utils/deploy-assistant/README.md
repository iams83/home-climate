# Asistente de despliegue

**Desde un agente:** empieza por la [lectura según la tarea del CLI](CLI.md#lectura-según-la-tarea).
Para la sesión abierta en memoria del servidor (4h), consulta [sesión en caliente del almacén](CLI.md#sesión-en-caliente-del-almacén).
Esta página describe el manejo de la interfaz web.

Servidor Node local con web y [CLI para agentes](CLI.md) para editar configuración, gestionar secretos y ejecutar Local/Dinahosting. Los planes de AWS en la web comprueban Git y la cuenta, despliegan platform después de confirmar el ensamblado revisado y siguen CodePipeline por SHA e ID. La web también prepara los secretos y permite reintentar Publish. Consulta la [guía de AWS](../../docs/aws.md) y el [estado](../../docs/estado.md) antes de retomar una instalación.

Para operar, sigue Arranque y el recorrido mínimo. Consulta después solo el apartado necesario: [YAML/acceso](#configuración-yaml), [generaciones de runtime](#secretos-del-runtime), [controles y recuperación del plan](#procesos-y-consola) o [gestor de secretos](#gestor-de-secretos-independiente).

## Arranque

Para agentes y terminal está disponible el [CLI](CLI.md): utiliza la misma API (contrato de configuración 8), opera sobre la sesión en memoria del almacén del servidor sin contraseñas ni tokens y controla Local, Dinahosting y AWS sin navegador.

Base de datos y ficheros son [recursos opcionales](../../docs/configuracion.md#recursos-opcionales): puedes seleccionar `provider: none` en el editor YAML. Sin base de datos desactiva también auth. El worker no exige OAuth/SQL para esos servicios y la aceptación manual comprueba las funciones habilitadas; el almacén unificado y las generaciones de secretos conservan su flujo habitual.

Desde la raíz, con Node **>= 22.16** y dependencias de la aplicación instaladas:

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abrir <http://127.0.0.1:4317>. Reiniciar el launcher y recargar tras cambiar fuentes. Sus dependencias son independientes: **Instalar dependencias** del plan ejecuta `npm ci` de la aplicación. Detener el launcher antes de reinstalar sus propias dependencias; si Windows devuelve EPERM para esbuild, cerrar el proceso que lo utiliza y repetir.

El almacén maestro es `.local/local/secrets.enc.json`, compartido entre ramas/destinos. Crearlo/desbloquearlo desde **Secretos**. Si se pierde la contraseña, el usuario puede borrar manualmente ese fichero y pulsar **Recargar fichero**; solo cuando falta se ofrece empezar de cero. Se pierden entradas y claves de generaciones anteriores, que deben volver a prepararse.

En **Despliegues**, abre **Configuración**, **Proceso** o **Historial** directamente bajo **Local**, **Dinahosting** o **AWS** en el panel izquierdo.

El panel muestra los [destinos habilitados](../../docs/configuracion.md#destinos-habilitados) en la base versionada. Edita esa base para habilitar o deshabilitar un destino. El gestor de secretos sigue disponible y muestra las referencias de los perfiles habilitados. Si el asistente aún controla un servidor Local tras deshabilitarlo, puedes detenerlo desde el panel de despliegues.

Recorrido mínimo:

1. **Secretos:** crear/desbloquear el maestro e introducir y guardar las referencias pendientes.
2. **Destino → Configuración:** seleccionar el YAML privado con **Aplicar selección de ficheros** y guardar las capas. En Dinahosting, definir `infrastructure.sftp` con la huella SSH contrastada; usar **Aplicar acceso SFTP** si la sesión lo solicita.
3. **Proceso → Primera instalación/Actualización → Ejecutar plan:** comprobar Git y confirmar las intervenciones que solicite.
4. **Local:** encender Servidor local y aceptar la demo. **Dinahosting:** dar de alta y arrancar la aplicación en Primera instalación, o reiniciar Passenger en Actualización, y completar el [checklist](../../docs/deployment/dinahosting.md). **AWS:** seleccionar el perfil CLI/SSO y abrir Aprovisionamiento o Actualización. Ejecutar el plan, confirmar la plataforma y preparar los secretos cuando termine Foundation. Sigue el [checklist AWS](../../docs/deployment/aws.md) hasta el smoke y la aceptación.

## Rama y entorno

`main` → main; otras ramas con nombre → dev. HEAD separado bloquea el despliegue. El selector cambia a una rama local con `git switch`, confirmación y aviso de cambios, sin forzar, descartar ni hacer stash. Terminar operaciones/ediciones antes de cambiar.

El acento de la rama main es amarillo; el de dev es azul. Las alertas de error se muestran en rojo, independientemente del acento.

Cambiar de rama invalida proceso, paquete y comparación; conserva las sesiones de secretos. La [identidad compilada](../../docs/deployment/README.md#revisión-que-se-publica) se mantiene al arrancar/publicar.

Editar las fuentes públicas también invalida la preparación y el paquete, incluso si la revisión continúa siendo `SHA-dirty`. El build guarda una huella adicional local y rechaza cambios durante la compilación; después de un fallo o de actualizar un build antiguo hay que reconstruir. Los datos privados, montajes y salidas generadas quedan fuera de esa huella.

### Comprobación inicial de Git

**Primera instalación** y **Actualización** empiezan por **Comprobar que Git está limpio** en Local y Dinahosting. Consulta cambios preparados, sin preparar y archivos no versionados que Git no ignore. Si está limpio, el plan continúa sin pedir confirmación. Si hay cambios, se detiene con el aviso «La versión del programa que se va a desplegar podría no ser trazable» y permite **Cancelar** o **Continuar**. La confirmación corresponde al estado revisado: un cambio posterior obliga a comprobarlo de nuevo. **Saltar paso** también realiza esta comprobación y exige el mismo consentimiento. Test y Desinstalación conservan sus pasos. En AWS, **Comprobar Git y rama remota** es el primer paso de Aprovisionamiento/Actualización y ofrece el mismo consentimiento para continuar con cambios locales. También al omitirlo comprueba Git local. La comprobación remota sigue exigiendo origin correcto y HEAD publicado en la rama del entorno; Revisión y Plataforma reutilizan únicamente el consentimiento vigente. Los cambios aceptados se identifican como SHA-dirty: la plataforma usa el ensamblado local revisado y CodePipeline obtiene el commit remoto, sin esos cambios. Configuración y herramientas locales son reales; Identidad consulta STS y DNS/bootstrap verifica la zona pública, CDKToolkit y su versión en la región seleccionada y us-east-1 con el perfil CLI. Si falta bootstrap, muestra la preparación de cuenta necesaria sin ejecutarla. Revisión ejecuta check, sintetiza y compara plantillas sin change sets; conserva un resumen saneado por stack y señala application provisional si faltan catálogo/certificado. Tras crear o actualizar la plataforma, el launcher sigue la ejecución identificada por SHA e ID.

## Configuración YAML

El editor presenta base → entorno → destino → montaje → YAML privado; AWS ofrece además el catálogo. Local y Dinahosting no tienen selector ni capa de catálogo. Las capas versionadas son locales. Dinahosting lee/escribe por SFTP solo el YAML privado seleccionado; Local/AWS usan archivos locales. El [contrato YAML](../../docs/configuracion.md) define mezcla, referencias, campos calculados y validación.

Local y Dinahosting concentran los ajustes y la selección del YAML privado en el editor YAML. Si el destino usa MySQL, **Configuración** permite probar la conexión y una consulta `SELECT 1` sin guardar cambios; las referencias se resuelven desde el almacén unificado en el navegador. En Dinahosting, **Probar SFTP y obtener huella** consulta `infrastructure.sftp.url` sin enviar credenciales. Contrasta el fingerprint con tu proveedor, guárdalo en la referencia indicada por `infrastructure.sftp.fingerprint` y aplica el acceso desde **Proceso**. El runtime se genera desde **Proceso**, en **Generar runtime local** o **Generar runtime Dinahosting** durante Instalación/Actualización. Test de Local también genera runtime; Test de Dinahosting comprueba la publicación existente.

Se mantienen borradores por capa con mezcla/orígenes. **Guardar borradores** valida todas las capas y exige contexto vigente, Local detenido y ausencia de cambios externos. El guardado es por fichero, sin transacción: un fallo parcial conserva los borradores restantes. Rechaza enlaces y ficheros de secretos; límite 128 KiB por YAML.

**Resultado efectivo** ofrece **Incluir montaje** y tres modos:

| Modo                            | Resultado                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fuente**                      | Mezcla de capas/borradores con referencias originales, sin campos calculados ni catálogo tentativo.                                               |
| **Resolver variables**, inicial | Calcula referencias de configuración, contexto, rutas y recursos; conserva secretos y el ID aún no asignado.                                      |
| **Resolver secretos**           | Además muestra valores completos en el navegador usando el almacén desbloqueado. Si falta una entrada, conserva la referencia e indica su nombre. |

Cambiar la vista no modifica borradores ni envía secretos al servidor. Desactivar montaje produce una vista parcial, que conserva errores de YAML/referencias pero no exige campos de ejecución aportados por esa capa. Alternarlo conserva selección/borradores; guardar o generar siempre valida la composición completa.

`deployment.environment/destination/id`, `app.origin/basePath/apiBase` y las rutas de secretos son calculados. Declararlos en una capa editable falla. `${config.<ruta>}` referencia escalares del árbol compuesto; `${deployment.id}` se asigna al generar runtime. Build omite Montaje/YAML privado; el snapshot excluye infraestructura/acceso de publicación.

AWS sin catálogo muestra identificadores `tentative-*` solo en memoria. No acredita recursos ni permisos; el editor comparte las restricciones de CDK.

### Selección de archivos y acceso

YAML contiene los parámetros y `${secret.nombre}`; el acceso SFTP vive en `infrastructure.sftp`, con `infrastructure.provider: sftp_copy`. La selección explícita de YAML privado utiliza `deployment.<destino>.<entorno>.config.privatefile` del almacén; el catálogo utiliza exclusivamente `deployment.aws.<entorno>.config.resourcesfile`. **Aplicar selección de ficheros** los persiste cifrados si está desbloqueado; en otro caso duran la sesión. Aplicar una ruta no guarda los borradores: para ello utiliza **Guardar borradores**.

Cada destino se aplica independientemente. Un fallo de Local no bloquea Dinahosting/AWS; los reintentos afectan a destinos pendientes. **Proceso** Dinahosting permite explorar sin conexión y muestra el error concreto y **Aplicar acceso SFTP**; hasta aplicarlo, deshabilita ejecución. Tener YAML válido no implica que el acceso esté aplicado en la sesión. Tras reiniciar el launcher, el navegador detecta la nueva sesión y reaplica los destinos usando el almacén desbloqueado; los sondeos normales conservan el progreso. Si falta el bloque SFTP, indica los campos necesarios. Bloquear el almacén no reaplica perfiles vacíos ni elimina la sesión SFTP ya preparada. Al desbloquearlo, reaplicar un acceso vigente idéntico conserva pasos, paquete y generación; cambiar el destino invalida el plan. Los pasos que necesitan leer el maestro siguen exigiendo su desbloqueo. Un perfil SFTP incompleto retira las credenciales y la comparación, sin eliminar el destino, el paquete ni los pasos anteriores a la conexión; un perfil válido permite retomarlos.

## SFTP por URI

```yaml
infrastructure:
  provider: sftp_copy
  sftp:
    url: sftp://${secret.deployment.sftp.user}@example.invalid:22/home/usuario/app
    password: ${secret.deployment.sftp.password}
    fingerprint: SHA256:HUELLA_VERIFICADA
```

La contraseña separada se codifica como componente URL. Credenciales interpoladas dentro de url deben estar ya codificadas. Puerto inicial 22; IPv6 entre corchetes; carpeta absoluta específica, sin raíz genérica, segmentos relativos, consulta ni fragmento.

**Consultar huella SSH** obtiene la clave sin autenticar: contrastarla por un canal de confianza antes de guardarla. La conexión exige esa huella. Las credenciales no aparecen en comandos, logs ni snapshots.

Si el servidor presenta una huella distinta durante una operación SFTP, el error muestra la huella esperada y la recibida. La conexión se rechaza antes de autenticar; la huella guardada no cambia. Contrasta la nueva con Dinahosting, actualiza `infrastructure.sftp.fingerprint` o la entrada del almacén que referencia y pulsa **Aplicar acceso SFTP** antes de revisar y retomar el plan. Los fallos sin discrepancia de huella conservan el mensaje general de SFTP.

## Secretos del runtime

Local/Dinahosting exigen YAML y almacén guardados para generar. Primero comprueban variables resueltas y entradas necesarias no vacías; un fallo enumera nombres y no crea archivos/clave.

Dinahosting también exige el acceso SFTP aplicado en la sesión para calcular las rutas remotas. Ante `409 / SFTP_ACCESS_NOT_APPLIED`, **Generar runtime** aplica el acceso desde el almacén desbloqueado y reintenta una sola vez, antes de crear la generación o guardar su contraseña. Otros errores no se reintentan. En **Proceso**, el panel **Acceso SFTP de esta sesión** permite aplicarlo manualmente; explica que solo prepara la sesión y muestra las referencias que falten. Aplicar un acceso idéntico conserva paquete y pasos. Los errores identifican la fase (configuración o sobre cifrado) y el estado HTTP; la salida de build/validación anterior puede haber terminado correctamente.

Las credenciales SFTP de sesión caducan a los 30 minutos. Antes de las operaciones SFTP, incluidos bloqueo HTTP, inventario, borrado y limpieza de runtimes, el navegador las renueva desde el almacén desbloqueado mediante una petición que conserva pasos, paquete, comparación y generación. Compara la conexión interpretada: campos vacíos/ausentes, codificaciones equivalentes de URI y relleno de huella no constituyen cambios; usuario y contraseña conservan su texto exacto tras una sola decodificación. Si se perdió el perfil de sesión, lo recupera únicamente para el destino ya seleccionado y sin cambiar las capas privadas. Los cambios reales enumeran los campos afectados, sin valores, y exigen aplicar y revisar el plan. Con el almacén bloqueado puede utilizar una sesión vigente; si ha caducado, pide desbloquear y repetir el paso. La subida mantiene la comparación que el usuario confirmó.

| Salida             | Contenido                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `runtime.yaml`     | Resultado efectivo con referencias de secretos, sin infraestructura ni acceso de publicación. |
| `secrets.enc.json` | Solo entradas utilizadas por el runtime, incluidas referencias dentro de strings.             |
| Contraseña nueva   | Cifrada en el maestro bajo `launcher.runtime.<destino>.<entorno>.<ID>.password`.              |

El servidor resuelve y cifra el subconjunto desde la sesión caliente del almacén unificado en memoria (sin transmitir la contraseña maestra ni secretos al navegador o al CLI). Generar asigna un UUID en Local y ocho caracteres alfanuméricos aleatorios en Dinahosting, y fija rutas calculadas. Una colisión remota con contenido distinto exige generar de nuevo. Cambios de capas, acceso o contexto invalidan lo preparado. Genera otro runtime para aplicar cambios en secretos. Tras aceptar una actualización de Dinahosting, `POST /api/dinahosting/clean-runtime-keys` retira las contraseñas de generaciones anteriores cuya eliminación confirma el inventario remoto final. La [guía de Dinahosting](../../docs/dinahosting.md#limpieza-de-runtimes-tras-actualizar) explica cómo retomar la retirada y conservar copias de recuperación.

- **Local:** `.local/<entorno>/local/deployments/<UUID>/`; el YAML selecciona ese sobre, nunca el maestro. `current-runtime.json` conserva selección/rutas/huellas, sin clave. Arrancar reutiliza esa generación y entrega su clave privadamente al proceso.
- **Dinahosting:** configuración/sobre preparados en memoria hasta la subida a `<carpeta SFTP>/.local/runtime/<ID>/`, sin copia local de esa generación. Snapshot/sobre con 0600 y verificación. `services.secrets.file` es relativo a `app.homeDir`, la carpeta vista por Passenger, y no puede salir de ella. Tras subir, **Configurar Passenger automáticamente** recibe transitoriamente la clave de generación, escribe `passenger-key.json` (0600) y su ruta en SetEnv. Protege código/configuración físicos y retira únicamente el bloqueo global que haya dejado la Desinstalación; conserva las demás directivas. `start.cjs` inyecta la clave en el proveedor file, sin modificar process.env. El launcher no descifra el sobre ni conserva la clave en logs/estado/archivos locales. Ver [contrato de Passenger](../../docs/dinahosting.md#crear-y-publicar-el-paquete).
- **AWS:** **Preparar los secretos del runtime** añade al diccionario de Secrets Manager las entradas del SHA que falten. `-` en el almacén unificado pide reutilizar una entrada de AWS. [Conflictos, permisos y versiones](../../docs/aws.md#runtime-y-fuente-de-secretos).

Después de preparar una generación vigente, Resultado efectivo muestra ID/rutas concretos; antes, conserva la referencia pendiente. Reiniciar/recuperar usa el ID guardado, sin crear otro.

## Servidor local

Con `runtime.lanHost` configurado en Local, el servidor abre y cierra su puente
LAN con la aplicación. Un fallo del puente impide confirmar el arranque. El
estado incluye `application.lanUrl` y el smoke comprueba ambas URLs; consulta
[acceso LAN](../../docs/desarrollo-local.md#acceso-desde-la-lan).

Instalación, Actualización y Test preparan el runtime y llegan a **Arrancar el servidor manualmente**, con el sistema armado y apagado. Enciende **Servidor local** con el switch de la cabecera: el plan no inicia Node por sí solo. El paso espera la confirmación de que el proceso está listo, se completa automáticamente y selecciona **Comprobar la publicación**; si estabas ejecutando el plan, esa comprobación se ejecuta sin pulsar Continuar. Después, **Aceptar el flujo funcional** exige revisar y confirmar login, nota, fichero, HMAC y persistencia. Estos pasos pertenecen a la lista del plan, sin un bloque de verificaciones separado.

Durante el arranque, el switch indica **Arrancando…** y permanece deshabilitado. Un clic no acredita el paso: si falla el puerto, la configuración o el proceso, se conserva el error y no se ejecuta smoke. Corregir la causa y volver a encender; si la secuencia quedó fallida, **Ejecutar plan** retoma los pasos pendientes. Detener el servidor invalida arranque, smoke y aceptación, pero conserva la generación preparada.

Todos los arranques requieren maestro desbloqueado y generación válida, incluido **Forzar arranque**, que usa el build disponible sin instalar/compilar ni acreditar preparación. No hay modo de saludo público.

La cabecera muestra el estado del proceso propio sin reemplazar borradores. Cerrar/recargar la pestaña no detiene Node; cerrar el launcher sí. No adopta ni detiene procesos ajenos. Puerto ocupado, configuración inválida o archivos ausentes dejan el servidor apagado. Apagar/encender o reiniciar el launcher reutiliza la selección persistida, tras desbloquear.

## Procesos y consola

El resultado de cada proceso determina qué queda preparado o publicado:

| Destino / proceso                 | Resultado al terminar                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local · Instalación/Actualización | Prepara build/runtime, espera el switch y continúa con comprobación pública y aceptación manual.                                                                                                                                     |
| Local · Test                      | Reconstruye, valida, ejecuta pruebas y genera runtime; después sigue la misma espera al switch, comprobación pública y aceptación.                                                                                                   |
| Dinahosting · Primera instalación | Paquete/runtime publicados y Passenger configurado; Dar de alta a la aplicación en Dinahosting, arrancar y aceptar manualmente.                                                                                                      |
| Dinahosting · Actualización       | Publicación/configuración, reinicio de Passenger, aceptación y [limpieza final de runtimes obsoletos](../../docs/dinahosting.md#limpieza-de-runtimes-tras-actualizar). Guardar las copias de recuperación fuera de `.local/runtime`. |
| Dinahosting · Test                | Construye/valida y comprueba lo publicado; no genera, sube, configura Passenger ni reinicia.                                                                                                                                         |
| Dinahosting · Desinstalación      | Bloquea HTTP, inventaría y borra el contenido SFTP confirmado; los recursos del panel se retiran manualmente.                                                                                                                        |
| AWS                               | Comprobaciones previas, revisión y plataforma con confirmación. Seguimiento por SHA e ID, preparación de secretos, reintento de Publish y smoke.                                                                                     |

Cada paso muestra **Operaciones previstas**: comandos, entradas, salidas locales/remotas, orden de copia y comprobaciones. Esa lista describe el recorrido; no acredita que se haya ejecutado. La consola distingue operaciones previstas, resultados terminados y confirmaciones manuales. Detalla salidas del build, inventario del paquete con tamaños/SHA-256, origen/destino de cada copia, generación de runtime y archivos Passenger; el smoke registra rutas y estados HTTP. Solo se muestran rutas y metadatos, nunca contenidos privados ni claves. AWS ejecuta comprobaciones previas y despliega la plataforma revisada tras confirmarla. El seguimiento de CodePipeline muestra el SHA, el ID de ejecución y el resultado de sus etapas. La preparación de secretos indica los nombres añadidos y el ID de versión de Secrets Manager. Consulta [crear o actualizar la plataforma](../../docs/aws.md#crear-o-actualizar-la-plataforma) para confirmación, seguimiento y recuperación por ID.

En Dinahosting, **Abrir aplicación** aparece en la cabecera de Configuración, Proceso e Historial cuando hay una instalación seleccionada. Abre su URL pública configurada, incluida la subcarpeta, en otra pestaña.

**Ejecutar plan** encadena pasos pendientes de Local, Dinahosting y AWS y espera cada resultado. Continúa desde el primer paso pendiente y se detiene ante un fallo, desconexión o cambio de contexto. Solo se ejecuta una secuencia a la vez. Guarda los borradores antes de iniciarla.

En AWS, la secuencia pausa para confirmar cambios locales de Git, desplegar la plataforma, preparar los secretos o aceptar el flujo funcional. Si la ejecución sigue en curso, **Continuar plan** vuelve a consultar el mismo ID.

Las lecturas simultáneas comparten una solicitud; cambiar de plan exige una lectura posterior. Un fallo temporal de Git conserva identidad/progreso y bloquea operaciones que lo requieren. Al recuperarse se comparan rama, revisión, estado Git y huella de fuentes: un cambio real invalida la preparación.

Tareas manuales y subida SFTP pausan para revisión/confirmación y luego continúan. **Continuar plan** retoma pendientes; **Detener secuencia** deja terminar el trabajo activo sin lanzar otro. Cerrar/recargar interrumpe el encadenamiento, pero no cancela trabajos enviados.

**Ir al siguiente paso** selecciona sin ejecutar; **Repetir paso** vuelve a ejecutarlo. Historial hasta reiniciar el launcher; consola ANSI/TTY con una única vista **Salida**, redimensionable, plegable y con limpieza de salida. Aceptación funcional manual.

Las actualizaciones internas de estado y consola conservan el desplazamiento del panel principal, la barra lateral y la lista de secretos mientras permanezcas en la misma vista. Cambiar de destino, vista o proceso empieza arriba.

**Saltar paso** está disponible en todos los pasos de Local y Dinahosting, incluidas las comprobaciones de Smoke/aceptación y la Desinstalación, y en los cuatro planes incrementales de AWS. Marca **Omitido por el usuario**, avanza al siguiente paso y permite continuar el plan; registra la omisión en el historial. Puede usarse con requisitos anteriores pendientes o después de un fallo. Se deshabilita mientras haya una operación en curso: no cancela trabajos ya enviados. Al terminar, el resumen distingue los pasos omitidos.

Omitir no prepara recursos ni acredita la ejecución de la tarea. **En Local/Dinahosting, la comprobación inicial de Git sí se realiza al saltarla y exige consentimiento si hay cambios.** En AWS se puede omitir la consulta remota para explorar el plan, pero se comprueba Git local y se exige el consentimiento vigente si hay cambios; la omisión no acredita el SHA remoto. Las acciones posteriores conservan sus requisitos: build/runtime, desbloqueo, conexión y confirmación del inventario. Local no se arma con un build omitido ni acepta un smoke omitido como correcto; omitir el borrado SFTP deja un aviso de retirada manual. **Repetir paso** ejecuta la tarea omitida; en AWS se ejecutan configuración, herramientas locales, identidad STS, Git/rama remota, DNS/bootstrap y revisión de pruebas/síntesis/diff. El progreso Local/Dinahosting dura hasta reiniciar el launcher; el progreso AWS, en la pestaña. Volver desde Configuración a Proceso, cambiar de rama, sesión o selección de ficheros reinicia las comprobaciones AWS. Repetir u omitir un paso invalida sus resultados posteriores.

Dinahosting compara SHA-256 y verifica la subida; no borra archivos adicionales y la copia del paquete no es atómica. El plan automatiza configuración Passenger, pero mantenimiento, reinicio y aceptación requieren intervención. **Comprobar la publicación** verifica también todos los recursos sin iniciar sesión; [diagnóstico y límites](../../docs/dinahosting.md#recursos-sin-iniciar-sesión). **Test** no genera runtime, publica ni reinicia. Seguir el [checklist](../../docs/deployment/dinahosting.md).

**Desinstalación** requiere Passenger detenido y copias fuera del destino. Reemplaza el `.htaccess` raíz antes del inventario y exige confirmar la lista completa antes de borrar. Un fallo de entrada permite continuar con las demás; al final, **Pendientes de borrar** identifica los restos y si se han podido verificar. **Volver a enumerar para reintentar** prepara una lista nueva que hay que confirmar. Conserva la raíz SFTP y no elimina recursos externos ni el almacén local. No requiere build ni runtime preparado. El [procedimiento de Dinahosting](../../docs/dinahosting.md#desinstalación) concentra alcance, protecciones y recuperación.

## Gestor de secretos independiente

El almacén unificado se mantiene desbloqueado en la memoria del servidor durante **4 horas** (nunca en disco), de modo que al recargar o reconectar desde el navegador sigue abierto sin volver a pedir la contraseña y el [CLI](CLI.md) puede operar despliegues y configuraciones sin acceder a la contraseña ni a los valores. Pulsar **Bloquear** o reiniciar el servidor borra inmediatamente la sesión de memoria.

**Secretos** es una sección única del asistente y fija el almacén unificado local como fuente del sistema para todos los destinos. Las vistas de cada despliegue son Configuración, Proceso e Historial. Los proveedores de secretos del servidor se seleccionan en Configuración; no cambian la fuente del asistente. **Abrir fichero…**, arrastrar un sobre o **Nuevo fichero…** añaden sesiones independientes en memoria del navegador con contraseña, selección, búsqueda, cambios y bloqueo tras diez minutos inactivo. Cambiar de fichero no cierra otros; bloquear/cerrar pide resolver cambios pendientes. El maestro no se sustituye ni cierra al abrir otro.

Permite mostrar valores, crear/editar/renombrar/borrar, generar valores, renovar contraseña y guardar/descargar. **Copiar entrada/todas al unificado** revisa conflictos, sin borrar origen ni guardar automáticamente. Los archivos adicionales nunca alimentan la configuración.

Cada almacén muestra los secretos en un árbol plegable. Por ejemplo, `google.oauth.clientSecret` aparece como `clientSecret` dentro de `google` y `oauth`. El detalle muestra el nombre completo. La búsqueda filtra por ese nombre y despliega las ramas de las coincidencias.

Pulsa el botón secundario o `Mayús+F10` sobre una fila para abrir su menú contextual. Desde ahí puedes plegar o desplegar una carpeta, eliminar una clave o eliminar las entradas guardadas de una carpeta y sus subcarpetas. La confirmación de carpeta enumera todas las entradas afectadas, incluso si la búsqueda las oculta. Una clave que coincide con el nombre de la carpeta se elimina desde su propia fila. Los borrados se aplican al fichero al guardarlo.

Las referencias de configuraciones guardadas dev/main ausentes del almacén unificado aparecen como **No introducido todavía**, con sus consumidores y **Introducir valor**. Solo se crean al darles valor y requieren **Guardar fichero**. AWS consume sus entradas desde [Secrets Manager](../../docs/aws.md#api-e-identidad).

Las entradas guardadas bajo `dinahosting.*`, `aws.*` o `local.*` sin referencias en ningún destino ni entorno aparecen como **No necesaria para el despliegue** cuando se han podido consultar todas las capas seleccionadas. **Actualizar referencias** relee las capas guardadas y conserva los borradores del almacén. La capa privada remota Dinahosting usa la última lectura del editor. Abre esa configuración primero si la vista indica que falta consultarla.

Formato v1 AES-256-GCM/scrypt compatible con la [CLI](../../scripts/secrets.mjs): contraseña 16–1024 bytes, diccionario hasta 64 KiB/1000 entradas, nombres hasta 256 caracteres. Bloqueo tras diez minutos inactivo sin cambios pendientes. El selector nativo escribe directamente cuando está disponible; las descargas requieren confirmar guardado.

## Protección y pruebas

Servidor en loopback con Host/Origin/CSRF, cuerpos acotados y acciones/assets enumerados. Los cuerpos JSON se limitan por bytes y se decodifican completos como UTF-8; admiten caracteres repartidos entre fragmentos HTTP y rechazan codificaciones inválidas con 400. Ejecuta scripts de un checkout de confianza, sin shell/PIDs arbitrarios; suprime salida de procesos privados. Gestionar archivos privados desde la sesión del usuario.

`npm test` usa datos ficticios y SFTP en loopback; `npm run typecheck:assistant` forma parte de `check`. Smoke valida identidad/assets públicos. Las simulaciones no acreditan Passenger, Google, AWS ni despliegues reales.
