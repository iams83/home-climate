# Asistente de despliegue

Web Node local para editar configuración, gestionar secretos y ejecutar Local/Dinahosting. AWS comparte el editor, pero su proceso y publicación de secretos están [diseñados, pendientes](../../docs/aws.md#diseño-del-proceso-aws-del-launcher). La evidencia está en [estado](../../docs/estado.md).

## Arranque

Desde la raíz, con Node **>= 22.16** y dependencias de la aplicación instaladas:

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abrir <http://127.0.0.1:4317>. Reiniciar el launcher y recargar tras cambiar fuentes. Sus dependencias son independientes: **Instalar dependencias** del plan ejecuta `npm ci` de la aplicación. Detener el launcher antes de reinstalar sus propias dependencias; si Windows devuelve EPERM para esbuild, cerrar el proceso que lo utiliza y repetir.

El almacén maestro es `.local/local/secrets.enc.json`, compartido entre ramas/destinos. Crearlo/desbloquearlo desde **Secretos**. Si se pierde la contraseña, el usuario puede borrar manualmente ese fichero y pulsar **Recargar fichero**; solo cuando falta se ofrece empezar de cero. Se pierden entradas y claves de generaciones anteriores, que deben volver a prepararse.

## Rama y entorno

`main` → main; otras ramas con nombre → dev. HEAD separado bloquea el despliegue. El selector cambia a una rama local con `git switch`, confirmación y aviso de cambios, sin forzar, descartar ni hacer stash. Terminar operaciones/ediciones antes de cambiar.

Cambiar de rama invalida proceso, paquete y comparación; conserva las sesiones de secretos. La [identidad compilada](../../docs/deployment/README.md#revisión-que-se-publica) se mantiene al arrancar/publicar.

## Configuración YAML

El editor presenta base → entorno → destino → montaje → YAML privado; catálogo aparte. Las capas versionadas son locales. Dinahosting lee/escribe por SFTP solo las capas privadas seleccionadas; Local/AWS usan archivos locales. El [contrato YAML](../../docs/configuracion.md) define mezcla, referencias, campos calculados y validación.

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

YAML contiene los parámetros y `${secret.nombre}`; el acceso SFTP vive en `deployment`. La selección explícita de YAML privado/catálogo utiliza los metadatos `deployment.<destino>.<entorno>.config.privatefile` y `deployment.<destino>.<entorno>.config.resourcesfile` del almacén. **Guardar y aplicar selección** los persiste cifrados si está desbloqueado; en otro caso duran la sesión.

Cada destino se aplica independientemente. Un fallo de Local no bloquea Dinahosting/AWS; los reintentos afectan a destinos pendientes. **Proceso** Dinahosting permite explorar sin conexión y muestra el error concreto y **Aplicar acceso SFTP**; hasta aplicarlo, deshabilita ejecución. Tener YAML válido no implica que el acceso esté aplicado en la sesión. Tras reiniciar el launcher, el navegador detecta la nueva sesión y reaplica los destinos usando el almacén desbloqueado; los sondeos normales conservan el progreso. Si falta el bloque SFTP, indica los campos necesarios. Bloquear el almacén no reaplica perfiles vacíos ni elimina la sesión SFTP ya preparada. Al desbloquearlo, reaplicar un acceso vigente idéntico conserva pasos, paquete y generación; cambiar el destino invalida el plan. Los pasos que necesitan leer el maestro siguen exigiendo su desbloqueo. Un perfil SFTP incompleto retira las credenciales y la comparación, sin eliminar el destino, el paquete ni los pasos anteriores a la conexión; un perfil válido permite retomarlos.

## SFTP por URI

```yaml
deployment:
  provider: sftp_copy
  url: sftp://${secret.deployment.sftp.user}@example.invalid:22/home/usuario/app
  password: ${secret.deployment.sftp.password}
  fingerprint: SHA256:HUELLA_VERIFICADA
```

La contraseña separada se codifica como componente URL. Credenciales interpoladas dentro de url deben estar ya codificadas. Puerto inicial 22; IPv6 entre corchetes; carpeta absoluta específica, sin raíz genérica, segmentos relativos, consulta ni fragmento.

**Consultar huella SSH** obtiene la clave sin autenticar: contrastarla por un canal de confianza antes de guardarla. La conexión exige esa huella. Las credenciales no aparecen en comandos, logs ni snapshots.

## Secretos del runtime

Local/Dinahosting exigen YAML y almacén guardados para generar. Primero comprueban variables resueltas y entradas necesarias no vacías; un fallo enumera nombres y no crea archivos/clave.

Dinahosting también exige el acceso SFTP aplicado en la sesión para calcular las rutas remotas. Ante `409 / SFTP_ACCESS_NOT_APPLIED`, **Generar runtime** aplica el acceso desde el almacén desbloqueado y reintenta una sola vez, antes de crear la generación o guardar su contraseña. Otros errores no se reintentan. **Aplicar acceso SFTP** está siempre visible en el detalle para recuperar la sesión manualmente. Aplicar un acceso idéntico conserva paquete y pasos. Los errores identifican la fase (configuración o sobre cifrado) y el estado HTTP; la salida de build/validación anterior puede haber terminado correctamente.

Las credenciales SFTP de sesión caducan a los 30 minutos. Antes de conectar, comparar, subir o configurar Passenger, el navegador las renueva desde el almacén desbloqueado mediante una petición que conserva pasos, paquete, comparación y generación. Compara la conexión interpretada: campos vacíos/ausentes, codificaciones equivalentes de URI y relleno de huella no constituyen cambios; usuario y contraseña conservan su texto exacto tras una sola decodificación. Si se perdió el perfil de sesión, lo recupera únicamente para el destino ya seleccionado y sin cambiar las capas privadas. Los cambios reales enumeran los campos afectados, sin valores, y exigen aplicar y revisar el plan. Con el almacén bloqueado puede utilizar una sesión vigente; si ha caducado, pide desbloquear y repetir el paso. La subida mantiene la comparación que el usuario confirmó.

| Salida             | Contenido                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `runtime.yaml`     | Resultado efectivo con referencias de secretos, sin infraestructura ni acceso de publicación.                                |
| `secrets.enc.json` | Solo entradas utilizadas por el runtime, también referencias dentro de strings y nombres lógicos antiguos Google/MySQL/demo. |
| Contraseña nueva   | Cifrada en el maestro bajo `launcher.runtime.<destino>.<entorno>.<UUID>.password`.                                           |

El navegador descifra/cifra el subconjunto; la contraseña maestra permanece allí. Generar asigna un UUID y fija rutas calculadas. Cambios de capas/acceso/contexto invalidan lo preparado. Cambiar secretos no altera generaciones existentes: generar otra para aplicarlos. No se reemplazan/borran generaciones anteriores.

- **Local:** `.local/<entorno>/local/deployments/<UUID>/`; el YAML selecciona ese sobre, nunca el maestro. `current-runtime.json` conserva selección/rutas/huellas, sin clave. Arrancar reutiliza esa generación y entrega su clave privadamente al proceso.
- **Dinahosting:** `<carpeta SFTP>/.local/runtime/<UUID>/`; snapshot/sobre con 0600 y verificación. `services.secrets.file` es relativo a `app.homeDir`, la carpeta vista por Passenger, y no puede salir de ella. Tras subir, **Configurar Passenger automáticamente** recibe transitoriamente la clave de generación, escribe `passenger-key.json` (0600) y su ruta en SetEnv. Coloca al principio del `.htaccess` raíz reglas para bloquear código/configuración físicos antes de que Apache los sirva. `start.cjs` inyecta la clave en el proveedor file, sin modificar process.env. El launcher no descifra el sobre ni conserva la clave en logs/estado/archivos locales. Ver [contrato de Passenger](../../docs/dinahosting.md#crear-y-publicar-el-paquete).
- **AWS:** runtime actual con Secrets Manager/CDK; la exportación de subconjuntos y versiones fijadas desde el launcher sigue pendiente.

Después de preparar una generación vigente, Resultado efectivo muestra ID/rutas concretos; antes, conserva la referencia pendiente. Reiniciar/recuperar usa el ID guardado, sin crear otro.

## Servidor local

1. Validar/aplicar **Local → Configuración** y guardar entradas pendientes desde **Secretos**.
2. Ejecutar **Primera instalación** o **Actualización**; terminan armado y apagado.
3. Encender **Servidor local**, ejecutar smoke y aceptar la demo. **Test** también espera el encendido desde la cabecera.

Todos los arranques requieren maestro desbloqueado y generación válida, incluido **Forzar arranque**, que usa el build disponible sin instalar/compilar ni acreditar preparación. No hay modo de saludo público.

La cabecera muestra el estado del proceso propio sin reemplazar borradores. Cerrar/recargar la pestaña no detiene Node; cerrar el launcher sí. No adopta ni detiene procesos ajenos. Puerto ocupado, configuración inválida o archivos ausentes dejan el servidor apagado. Apagar/encender o reiniciar el launcher reutiliza la selección persistida, tras desbloquear.

## Procesos y consola

**Ejecutar plan** encadena pasos pendientes Local/Dinahosting y espera cada resultado; omite completados y se detiene ante fallo, desconexión o cambio de contexto. Solo una secuencia entre ambos destinos. Las lecturas de estado simultáneas comparten una solicitud; tras cambiar de plan se exige una lectura posterior a ese cambio. Un fallo temporal al consultar Git conserva la última rama/revisión y el progreso, mostrando el error de consulta. Guardar borradores antes de iniciarla.

Tareas manuales y subida SFTP pausan para revisión/confirmación y luego continúan. **Continuar plan** retoma pendientes; **Detener secuencia** deja terminar el trabajo activo sin lanzar otro. Cerrar/recargar interrumpe el encadenamiento, pero no cancela trabajos enviados.

**Ir al siguiente paso** selecciona sin ejecutar; **Repetir paso** vuelve a ejecutarlo. Historial hasta reiniciar el launcher; consola ANSI/TTY redimensionable. Aceptación funcional manual.

Dinahosting compara SHA-256 y verifica la subida; no borra archivos adicionales y la copia del paquete no es atómica. El plan automatiza configuración Passenger, pero mantenimiento, reinicio y aceptación requieren intervención. **Comprobar la publicación** verifica también todos los recursos sin iniciar sesión; [diagnóstico y límites](../../docs/dinahosting.md#recursos-sin-iniciar-sesión). **Test** no genera runtime, publica ni reinicia. Seguir el [checklist](../../docs/deployment/dinahosting.md).

## Gestor de secretos independiente

**Secretos** fija el maestro como fuente del sistema. **Abrir fichero…**, arrastrar un sobre o **Nuevo fichero…** añaden sesiones independientes con contraseña, selección, búsqueda, cambios y bloqueo. Cambiar de fichero no cierra otros; bloquear/cerrar pide resolver cambios pendientes. El maestro no se sustituye ni cierra al abrir otro.

Permite mostrar valores, crear/editar/renombrar/borrar, generar valores, renovar contraseña y guardar/descargar. **Copiar entrada/todas al unificado** revisa conflictos, sin borrar origen ni guardar automáticamente. Los archivos adicionales nunca alimentan la configuración.

Las referencias ausentes de configuraciones guardadas dev/main aparecen como **No introducido todavía**, con sus consumidores y **Introducir valor**. Solo se crean al darles valor y requieren **Guardar fichero**. **Actualizar referencias** relee capas sin descartar cambios; borradores no participan. La capa privada remota Dinahosting usa la última lectura del editor: abrir esa configuración primero si falta.

Formato v1 AES-256-GCM/scrypt compatible con la [CLI](../../scripts/secrets.mjs): contraseña 16–1024 bytes, diccionario hasta 64 KiB/1000 entradas, nombres hasta 256 caracteres. Bloqueo tras diez minutos inactivo sin cambios pendientes. El selector nativo escribe directamente cuando está disponible; las descargas requieren confirmar guardado.

## Compatibilidad de perfiles anteriores

No hay migración automática de secretos reales. Abrir antiguos `.local/deployment.enc.json` y sobres por destino como archivos adicionales, copiar entradas necesarias al maestro, revisar conflictos/nombres y actualizar referencias YAML. Conservar originales/copias hasta aceptar la instalación.

**Preparar traslado al YAML privado** produce un borrador revisable y puede perder comentarios. El formulario SFTP antiguo `sftp.uri/fingerprint` se conserva para migración; preferir `deployment.url/password/fingerprint` en YAML. Los campos AWS CLI/SSO son todavía tentativos.

## Protección y pruebas

Servidor en loopback con Host/Origin/CSRF, cuerpos acotados y acciones/assets enumerados. Ejecuta scripts de un checkout de confianza, sin shell/PIDs arbitrarios; suprime salida de procesos privados. Gestionar archivos privados desde la sesión del usuario.

`npm test` usa datos ficticios y SFTP en loopback; `npm run typecheck:assistant` forma parte de `check`. Smoke valida identidad/assets públicos. Las simulaciones no acreditan Passenger, Google, AWS ni despliegues reales.
