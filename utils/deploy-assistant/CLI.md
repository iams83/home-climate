# CLI de Deploy Assistant

Interfaz para agentes y terminal: configura Local/Dinahosting, gestiona el
almacén y ejecuta o sigue trabajos por la misma API que la web. AWS admite
configuración y Git; su publicación sigue el [checklist AWS](../../docs/deployment/aws.md).
La contraseña del almacén no sustituye los requisitos del destino, las
revisiones de Git ni la aceptación funcional.

## Lectura según la tarea

| Necesitas                                   | Lee                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Retomar un trabajo o comprobar el launcher  | [Empezar o retomar](#empezar-o-retomar-una-operación) y [salida por ID/cursor](#salida-y-seguimiento-para-agentes) |
| Autorizar al CLI sin entregar la contraseña | [Token temporal del almacén](#token-temporal-del-almacén)                                                          |
| Instalar o actualizar                       | [Actualización Local](#actualización-local-desde-un-agente), con las notas de Dinahosting y AWS de esa sección     |
| Resolver un fallo sin duplicar acciones     | [Recuperación](#recuperación-sin-repetir-operaciones)                                                              |
| Cambiar el mecanismo de tokens              | [Contrato de seguridad](../../docs/arquitectura.md#tokens-temporales-del-launcher) y [pruebas](#verificación)      |

## Empezar o retomar una operación

Desde la raíz, con Node >=22.16 y dependencias instaladas:

```sh
npm --silent run deploy -- --help
npm --silent run deploy -- status
npm --silent run deploy -- jobs
```

Reutiliza el launcher existente. Ante un fallo de conexión en un ejecutor
aislado, repite primero `status` con los permisos necesarios para acceder al
host. Un fallo desde el aislamiento no demuestra que el launcher esté apagado.
Si tampoco responde desde el host, sigue el
[arranque del asistente](README.md#arranque):

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
# Mantén esa terminal abierta; ejecuta el CLI en otra.
```

Antes de escribir, contrasta destino, rama, entorno, proceso, pasos y trabajo
activo en `status`. Si hay un trabajo en marcha, síguelo por su ID antes de
continuar. No hace falta desbloquear el almacén para consultar o monitorizar.

También puede ejecutarse con `node utils/deploy-assistant/cli.mjs` o el script
`cli` de `utils/deploy-assistant/package.json`. Usa la misma API del launcher
(contrato de configuración 7), con Origin/CSRF, revisiones y bloqueos compartidos.
No lee archivos privados del checkout ni ejecuta procesos de despliegue por su cuenta.

En Windows, ejecuta launcher y CLI en el mismo contexto con acceso a loopback.
Si necesitas iniciar el launcher fuera del aislamiento, solicita los permisos
del ejecutor y conserva el proceso. Verifica `status` desde ese contexto antes
de pedir el token; el mensaje de arranque por sí solo no acredita conectividad.
Instala dependencias solo si faltan. Abre la web en `http://127.0.0.1:4317`
para que el usuario pueda crear el token y seguir el progreso desde el inicio.

## Token temporal del almacén

El token permite desbloquear el almacén completo desde el CLI sin introducir su
contraseña. Su creación no desbloquea automáticamente otros procesos o terminales.
No requiere emparejamiento previo ni cambia el formato del almacén.

1. En la web del launcher, abre **Secretos**, desbloquea el almacén unificado y guarda los cambios pendientes.
2. Pulsa **Crear token**, elige la duración del acceso (1 hora, 4 horas, 8 horas, 3 días o 7 días) y copia el resultado. El intervalo comienza al crear el token; la opción inicial es 1 hora. El valor solo se muestra en ese diálogo. Duración máxima: siete días; hasta ocho tokens vigentes.
3. Entrégalo por uno de los canales privados siguientes. Ejecuta después los comandos habituales, conservando destino, revisiones y confirmaciones.

| Canal disponible en el proceso del CLI     | Uso                                                               |
| ------------------------------------------ | ----------------------------------------------------------------- |
| Variable heredada `DEPLOY_ASSISTANT_TOKEN` | Los comandos habituales, sin opciones adicionales                 |
| Otra variable privada heredada             | Añade `--token-env NOMBRE`                                        |
| Entrada privada por stdin                  | Añade `--token-stdin`; reserva stdin exclusivamente para el token |

En la terminal privada PowerShell 7 del usuario, con el token copiado desde la web:

```powershell
try {
  $env:DEPLOY_ASSISTANT_TOKEN = Read-Host 'Token temporal' -MaskInput
  npm.cmd --silent run deploy -- profile apply
} finally {
  Remove-Item Env:DEPLOY_ASSISTANT_TOKEN -ErrorAction SilentlyContinue
}
```

El agente invoca el CLI sin leer ni volcar la variable. Una variable creada en
otra terminal no cambia el entorno de un agente ya iniciado. Si no existe canal
privado, el usuario ejecuta el comando en su terminal y el agente continúa por
ID con `status`, `jobs` o `job ID --wait`, sin credenciales.

Token y contraseña son canales excluyentes; `--token-stdin` tampoco se combina
con `--input -`. Para comandos que reciben JSON privado por stdin, usa el token
en una variable. Un token inválido se rechaza sin intentar la contraseña.
No pegues el token en el chat, argumentos, URLs ni entradas públicas de `--input`.
El CLI consume internamente la credencial y la retira de su entorno; no imprime
el token, la privada ni la contraseña recuperada. El endpoint de tokens está
reservado al cliente y no está disponible mediante `api` o `routes`.

### Vigencia y recuperación

**Tokens CLI** muestra identificadores públicos y caducidades y permite revocar,
también con el almacén bloqueado. Los guardados normales conservan los tokens.
Caducar, revocar, cambiar la contraseña o reiniciar el launcher impide nuevas
aperturas. El proceso que ya abrió el almacén lo conserva hasta salir; los
procesos Local, sesiones SFTP y runtimes publicados siguen su ciclo propio.

| Situación                                   | Acción                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Crear token** deshabilitado               | Desbloquea el almacén unificado y guarda sus cambios.                                                                                            |
| Token perdido, inválido, vencido o revocado | El usuario crea otro en la web y sustituye el canal privado. Sigue los trabajos existentes por ID antes de retomar.                              |
| Límite de ocho tokens                       | Revoca uno desde **Tokens CLI**.                                                                                                                 |
| Error del registro privado                  | El usuario revisa los permisos en su terminal. El agente conserva el error y sigue estado/trabajos; no abre, borra ni repara ficheros de claves. |
| Launcher anterior al mecanismo de tokens    | Conserva el trabajo vigente antes de reiniciarlo con este checkout y recargar la web. El reinicio invalida tokens e historial de trabajos.       |

Los errores de inicialización indican si falló la preparación del directorio,
la protección de permisos o la limpieza de registros anteriores, sin publicar
rutas ni claves. Tras resolver la causa, vuelve a pulsar **Tokens CLI** o
**Crear token**: se repite la inicialización sin reiniciar el launcher. Los
tokens permanecen bloqueados hasta completar los permisos y la limpieza.

La caducidad **no retira claves ya recuperadas**. Copias del token y de su privada
permiten descifrar fuera del launcher. El flujo confía en el usuario local del
sistema y conserva las confirmaciones de despliegue existentes. El
[contrato de seguridad](../../docs/arquitectura.md#tokens-temporales-del-launcher)
detalla cifrado, ficheros privados y limpieza; operarlo no requiere leerlos.

## Contraseña privada

Si stdin es una terminal, solicita la contraseña del maestro sin eco cuando
la necesita. Para agentes, proporciona `DEPLOY_ASSISTANT_PASSWORD` en el entorno
privado del proceso que ejecuta el CLI, o selecciona otra variable mediante
`--password-env NOMBRE`. El agente puede invocar operaciones sin leer su valor.
En una terminal privada PowerShell 7 del usuario:

```powershell
try {
  $env:DEPLOY_ASSISTANT_PASSWORD = Read-Host 'Contraseña del almacén' -MaskInput
  npm.cmd --silent run deploy -- profile apply
} finally {
  Remove-Item Env:DEPLOY_ASSISTANT_PASSWORD -ErrorAction SilentlyContinue
}
```

Una variable creada en otra terminal no modifica el entorno de un agente ya
iniciado. No pegues la contraseña en el chat, comandos, argumentos ni ficheros.
Para ejecución autónoma, el proceso del agente debe heredar la variable de un
canal privado al iniciarse; no debe leerla ni volcar su entorno para comprobarla.
Si no dispone de ese canal, el usuario puede ejecutar el comando que necesita
desbloqueo en su terminal privada; el agente puede seguir su trabajo por ID.
`--password-stdin` permite un canal privado: hasta 1024 bytes UTF-8 más salto
final, incompatible con otra entrada por stdin. No se acepta contraseña en argumentos.

El cliente descarga el sobre por API y reutiliza `SecretVault` AES-GCM/scrypt.
La clave maestra permanece solo en su memoria, no se envía al launcher, no se
guarda ni se hereda por procesos hijos. Al salir bloquea el almacén. Estado y
seguimiento no necesitan desbloqueo. No hay comando para revelar valores.

## Comandos

Destino por defecto `local`; usa `--destination local|dinahosting|aws`.
Los [destinos deshabilitados](../../docs/configuracion.md#destinos-habilitados)
rechazan operaciones nuevas con `DESTINATION_DISABLED`. En Local y Dinahosting
puedes consultar `status` y `jobs`. `stop` sigue disponible para el proceso
Local que inició el asistente.
`--url http://127.0.0.1:4317` selecciona puerto: solo se acepta HTTP loopback
127.0.0.1 con puerto explícito, sin ruta, credenciales ni redirecciones. También
se admite `DEPLOY_ASSISTANT_URL`; `--url` tiene prioridad. En Windows usa
`npm.cmd` si PowerShell bloquea el script `npm.ps1`.

| Comando                                        | Función                                                                                                                                      |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                                       | Estado, pasos, requisitos, inventarios, progreso y último trabajo.                                                                           |
| `jobs`, `job ID`                               | Historial y resultado de un ID concreto.                                                                                                     |
| `watch`, `watch --job ID`, `job ID --wait`     | Estado/logs hasta interrupción o final del trabajo indicado.                                                                                 |
| `profile apply`                                | Aplica la selección del entorno guardada en el maestro. Una vez tras reiniciar el launcher o cambiar selección; puede invalidar preparación. |
| `profile apply --renew`                        | Renueva SFTP conservando el plan compatible.                                                                                                 |
| `process PROCESO`                              | Selecciona `install`, `update`, `test` o `uninstall`; Local no tiene desinstalación propia.                                                  |
| `run PASO --wait`, `skip PASO`                 | Ejecuta/omite con requisitos y registro de la web.                                                                                           |
| `plan [PROCESO]`                               | Encadena pendientes y sigue sus IDs sin repetir completados.                                                                                 |
| `start --wait`, `stop --wait`                  | Controla exclusivamente el proceso Local del launcher.                                                                                       |
| `start --force --wait`                         | Solicita el arranque forzado existente, conservando requisitos de runtime/clave.                                                             |
| `runtime prepare`, `runtime activate`          | Prepara generación; abre la generación local seleccionada. `start` ya la abre.                                                               |
| `branch NOMBRE --confirmation confirmed`       | Cambia a una rama local existente con sus bloqueos.                                                                                          |
| `config load`, `config preview`, `config save` | Lee/valida/guarda YAML mediante referencia y versiones; preview/save requieren `--input`.                                                    |
| `secrets ...`                                  | Gestiona el maestro sin mostrar valores.                                                                                                     |
| `routes`, `api METODO /api/RUTA`               | Catálogo y operaciones HTTP enumeradas, incluidos resize, olvido y sobres remotos. `METODO` es `GET` o `POST`; POST requiere `--input`.      |

`run`, `start` y `stop` sin `--wait` devuelven `accepted` con el ID. El seguimiento localiza
ese trabajo aunque otro cliente haya iniciado uno posterior. Reanuda logs con
`--after N --session ID`; informa de huecos por retención o reinicio. Ajustes:
`--poll-ms` 100–60000 (defecto 500), `--timeout-ms` hasta un día (defecto 30 minutos
por trabajo). **Ctrl+C** detiene el cliente/secuencia; no cancela ni repite
operaciones enviadas. Una escritura sin respuesta no se reenvía: consulta
`status`/`jobs`. La API actual no ofrece idempotencia de acciones ni conserva
historial tras reiniciar el launcher.

## Salida y seguimiento para agentes

stdout de las operaciones es JSON por línea (`--json` también se acepta); `--help`
devuelve texto. Tipos:
`accepted`, `state`, `log`, `gap`, `result`, `error`; prompts privados en stderr.
Usa `npm --silent`. Salidas: **0** correcto/aceptado, **1** fallo/rechazo,
**2** uso no válido, **3** intervención/cambio de contexto/plazo o resultado
desconocido, **130** interrupción. Un ID desaparecido nunca se vuelve a ejecutar.
Un rechazo HTTP, incluido un conflicto 409, devuelve código 1 con `error.status`
y, si el servidor lo proporciona, `error.code`; no todos los conflictos son código 3.

Ejemplo ilustrativo de los campos que debe conservar el agente; los IDs y el
estado concreto dependen del launcher:

```jsonl
{"type":"accepted","data":{"destination":"local","step":"build","job":"TRABAJO"}}
{"type":"log","data":{"id":42,"session":"SESION"}}
{"type":"result","data":{"job":{"id":"TRABAJO","status":"passed"},"session":"SESION","after":42}}
```

Cada `log.data` contiene además los campos del registro del servidor. `accepted`
solo acredita envío; código 0 sin `--wait` no acredita finalización. `result` de
seguimiento incluye el cursor. Guarda la pareja `session`/`after`, no solo el
número, y reanuda contra el mismo destino:

```sh
npm --silent run deploy -- watch --job TRABAJO --session SESION --after 42
# O consultar y esperar sin cursor previo:
npm --silent run deploy -- job TRABAJO --wait
```

Los errores usan `error`, en lugar de `data` (aquí con sangría para leerlo):

```json
{
  "type": "error",
  "error": {
    "message": "El plan espera la revisión y confirmación de este paso.",
    "destination": "local",
    "step": {
      "id": "start",
      "manual": true
    }
  },
  "exitCode": 3
}
```

Un consumidor debe tratar `result` según el comando: por ejemplo, `config save`
puede devolver `data.saved` parcial y `data.error` con HTTP correcto. El código 0
por sí solo tampoco acredita que se hayan guardado todos los borradores.

## Actualización Local desde un agente

Este es el flujo por defecto para peticiones como «compila y republica en
local». El agente dirige la operación hasta dejar la aplicación encendida y
comprobar su publicación. La intervención habitual del usuario es proporcionar
el token temporal; el agente ejecuta los pasos del CLI.

Para una actualización con el perfil guardado basta leer esta sección,
[Empezar o retomar](#empezar-o-retomar-una-operación) y
[Token temporal](#token-temporal-del-almacén). Consulta las demás guías cuando
un error o un cambio de configuración lo requiera. Mantén un único cliente
ejecutando la secuencia; usa la web y otros clientes para observar `status`,
`jobs` y los IDs existentes. No vuelvas a seleccionar proceso ni aplicar perfil
mientras la secuencia esté en marcha: puede invalidar los pasos preparados.

1. **Preparar el launcher antes de pedir credenciales.** Consulta `status` y
   `jobs` desde la raíz y desde el mismo entorno de ejecución que usará el CLI.
   Reutiliza el launcher si responde; si está apagado, arráncalo siguiendo
   [Arranque](README.md#arranque) y espera a que responda. Comprueba destino
   Local, rama, entorno, proceso propio y trabajo activo. Sigue por ID cualquier
   trabajo en curso antes de escribir. Si el launcher necesita reiniciarse para
   cargar cambios, hazlo antes de crear el token: el reinicio lo invalida.
   Instala las dependencias del launcher solo si faltan y conserva su proceso
   durante la publicación y el uso posterior del token.
2. **Solicitar un token CLI temporal.** Prepara primero un canal de entrada
   utilizable por el agente y pide al usuario: «Deploy Assistant está listo.
   Desbloquea el almacén, crea un token CLI temporal de cuatro horas y
   facilítamelo por el canal de entrada disponible para compilar y republicar
   en Local». El usuario puede elegir un plazo menor. La pregunta la hace el
   agente; el CLI recibe la credencial por variable privada o stdin. Usa los
   [canales del token](#token-temporal-del-almacén), sin solicitar la contraseña
   maestra. Reutiliza un token vigente de esta sesión si ya está disponible.
   La web se utiliza para desbloquear el almacén y crear el token; los pasos
   de publicación se ejecutan por el CLI.
3. **Revisar el checkout y actualizar.** Con configuración y secretos ya
   preparados, detén únicamente el proceso Local propio si está encendido.
   Aplica el perfil una vez para esta sesión, selecciona `update` y ejecuta
   `plan`. Conserva IDs y cursores y espera el resultado de cada trabajo.
   Resuelve la comprobación Git con la revisión vigente y autorizaciones ya
   concedidas; pide consentimiento si los cambios concretos no están cubiertos.
4. **Arrancar y verificar.** Cuando `plan` se detenga en `start` con código 3,
   ejecuta `start --wait` y después `run smoke --wait`. La petición de publicar
   en Local ya autoriza ese arranque: no hace falta devolver al usuario al
   switch de la web. Un código 3 no acredita que el paso haya fallado ni que
   el proceso esté arrancado; interpreta siempre el paso y el estado devueltos.
   Si el runtime declara `runtime.lanHost`, el arranque crea su puente y publica
   `application.lanUrl`; el smoke comprueba también esa URL desde el PC. La
   confirmación desde otro dispositivo acredita el recorrido de red externo.
5. **Entregar el resultado.** Comprueba build, runtime, proceso encendido y
   smoke correctos para la misma revisión. Informa de la URL, revisión y
   caducidad del token, sin su valor. Deja la aplicación funcionando. La
   aceptación funcional manual queda pendiente hasta disponer de evidencia
   explícita; no es un requisito para comunicar que se ha compilado y servido.

Comandos del recorrido habitual; ejecuta `stop` solo si el proceso está
encendido y espera cada resultado antes de enviar el siguiente:

```sh
npm --silent run deploy -- status
npm --silent run deploy -- jobs
npm --silent run deploy -- stop --wait
npm --silent run deploy -- profile apply
npm --silent run deploy -- process update
npm --silent run deploy -- plan
# Al llegar a start, el plan devuelve código 3 y espera el arranque autorizado.
npm --silent run deploy -- start --wait
npm --silent run deploy -- run smoke --wait
```

Para una primera instalación cambia `process update` por `process install`.
Usa instalación también si faltan dependencias; una actualización ordinaria
reutiliza las instaladas. Publicar no exige modificar fuentes, ejecutar otra
suite completa de pruebas, crear commits ni cambiar `acceptedRevision`. Si hay
cambios del núcleo pendientes de integrar y la compilación los rechaza, sigue
[el procedimiento del núcleo](../../docs/forks.md#paquetes-compartidos-y-aplicaciones-locales)
antes de publicar; no alteres la revisión aceptada solo para eludir el rechazo.

`profile apply` recupera la selección guardada en
`deployment.local.<entorno>.config.privatefile`; aplícalo al iniciar sesión o
cambiar selección, antes de preparar el plan. No lo repitas para sondear: puede
invalidar preparación. `plan` sin proceso retoma los pasos pendientes del
proceso seleccionado; `plan update` selecciona ese proceso antes de ejecutarlo.

Si Git tiene cambios, el plan devuelve código 3 y la revisión en `error.step`.
Después de revisar y obtener autorización para esos cambios concretos:

```sh
npm --silent run deploy -- run git-clean --confirmation confirmed --review REVISION_REVISADA --wait
npm --silent run deploy -- plan
```

Tras smoke, la aceptación necesita evidencia funcional del usuario. Solo cuando
ya exista, regístrala con `run accept --confirmation verified --wait`. Build o
smoke no prueban login/persistencia. No hay `--yes` para planes completos.

Si falla el acceso loopback por aislamiento o permisos del ejecutor, resuelve
ese acceso en el entorno que ejecuta el CLI; no reinicies el launcher para
corregirlo. Si la sesión del launcher cambia, consulta estado/historial y pide
un token nuevo: no repitas operaciones con respuesta perdida. Si un token llega
explícitamente por una pregunta o mensaje del usuario, trátalo como una entrada
opaca autorizada y entrégalo al CLI por su canal privado, sin copiarlo en
respuestas, argumentos, código, registros ni archivos. Una credencial guardada
en otra terminal no está disponible automáticamente para el agente.

En Dinahosting se resuelve SFTP desde el YAML seleccionado y el maestro,
con huella obligatoria y renovación de acceso. La subida requiere
`run upload --confirmation confirmed --plan ID_COMPARACION --wait`; borrar
requiere el ID del inventario completo vigente en `--plan`. Git usa `--review`.
Panel, reinicio Passenger y aceptación siguen siendo tareas manuales: el CLI
registra confirmaciones explícitas, sin afirmar haber realizado la intervención.
Selecciona Dinahosting con `--destination dinahosting` en **cada invocación**:

```sh
npm --silent run deploy -- status --destination dinahosting
npm --silent run deploy -- profile apply --destination dinahosting
npm --silent run deploy -- plan update --destination dinahosting
```

Consulta los IDs de pasos/revisiones/comparaciones en `status` o en
`error.step`; son del plan vigente, no valores que se puedan inventar o
reutilizar tras cambiar el contexto. La autorización del usuario debe cubrir
la revisión o acción concreta; no hace falta solicitarla de nuevo si ya existe.
Para intervención del panel y aceptación sigue el
[checklist Dinahosting](../../docs/deployment/dinahosting.md).
AWS rechaza `status`, seguimiento, runtime y planes ejecutables; su configuración,
selección de perfil y comprobación/cambio de Git siguen disponibles mediante
`--destination aws`, `routes` y `api`.

### Consola privada en Windows

Si el agente no heredó un token y puede abrir una consola interactiva, prepara
PowerShell 7 con el siguiente bloque desde la raíz del repositorio. Solicita
los permisos del ejecutor si abrirla o acceder a loopback los requiere. El
usuario solo introduce el token en `Read-Host -MaskInput`; el agente sigue los
trabajos por el CLI desde el mismo contexto con acceso al launcher. No debe
pedir al usuario que vuelva a ejecutar el plan desde la web.

El bloque reutiliza dependencias instaladas y se detiene ante errores o una
revisión pendiente. Antes de abrirlo, revisa `status` y `jobs` y termina el
seguimiento de cualquier trabajo activo. Si ya hay un token heredado, utiliza
ese canal directamente, sin abrir otra consola. Una variable creada en esta
consola solo estará disponible para sus comandos, no para el agente.

```powershell
# PowerShell 7, desde la raíz del checkout, con el launcher ya accesible.
try {
  $env:DEPLOY_ASSISTANT_TOKEN = Read-Host 'Token CLI temporal (cuatro horas)' -MaskInput
  $argosState = npm.cmd --silent run deploy -- status | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo consultar el launcher.' }
  if ($argosState.data.job.status -eq 'running') { throw 'Sigue primero el trabajo activo por ID.' }
  if ($argosState.data.application.running) {
    npm.cmd --silent run deploy -- stop --wait
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo detener el proceso propio.' }
  }
  npm.cmd --silent run deploy -- profile apply --token-env DEPLOY_ASSISTANT_TOKEN
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo aplicar el perfil.' }
  npm.cmd --silent run deploy -- process update
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo seleccionar Actualización.' }
  npm.cmd --silent run deploy -- plan --token-env DEPLOY_ASSISTANT_TOKEN
  if ($LASTEXITCODE -ne 3) { throw 'Consulta el resultado del plan antes de continuar.' }
  $argosState = npm.cmd --silent run deploy -- status | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo consultar el estado.' }
  $argosPending = @($argosState.data.steps | Where-Object { -not $_.completed })
  if ($argosPending.Count -eq 0 -or $argosPending[0].id -ne 'start') {
    throw 'El plan requiere una intervención previa; consulta su estado.'
  }
  npm.cmd --silent run deploy -- start --wait --token-env DEPLOY_ASSISTANT_TOKEN
  if ($LASTEXITCODE -ne 0) { throw 'El arranque falló.' }
  npm.cmd --silent run deploy -- run smoke --wait
  if ($LASTEXITCODE -ne 0) { throw 'La comprobación pública falló.' }
} finally {
  Remove-Item Env:DEPLOY_ASSISTANT_TOKEN -ErrorAction SilentlyContinue
}
```

El token se conserva solo en memoria durante el bloque y se retira incluso si
falla. Para reanudar, consulta estado e historial antes de enviar acciones; no
repitas el bloque completo automáticamente. La aceptación funcional sigue
pendiente tras el smoke. Consulta la caducidad real en **Tokens CLI**; pedir
cuatro horas no demuestra que el usuario haya elegido esa duración.

## Configuración y secretos

`config load` devuelve `context`, `environment`, `reference` y los ficheros con ID, contenido
y versión. Para `preview`/`save`, pasa ese contexto/referencia y `drafts`/`versions`
(diccionarios serializados como cadenas JSON) mediante `--input JSON` o `--input -`.
Un contexto anterior o versiones cambiadas se rechazan, sin reintentar guardados.
Los ficheros de entrada son JSON público. En YAML conserva `${secret.nombre}`;
la vista previa normal mantiene las referencias.

Ejemplo de cuerpo público para modificar **solo** una capa, sustituyendo los
marcadores por los valores de la última lectura y el YAML completo de esa capa:

```json
{
  "context": "CONTEXTO_DE_LOAD",
  "environment": "dev",
  "reference": "REFERENCIA_DE_LOAD",
  "drafts": "{\"ID_DE_CAPA\":\"YAML_COMPLETO_CON_REFERENCIAS\\n\"}",
  "versions": "{\"ID_DE_CAPA\":\"VERSION_DE_ESE_FICHERO\"}"
}
```

`environment` también procede de `load`. Construye `drafts` y `versions` con
`JSON.stringify` sobre objetos, evitando escapes manuales. Solo incluye IDs
seleccionados/disponibles y los borradores que deseas cambiar; el YAML sustituye
la capa completa, no se interpreta como parche. No introduzcas valores secretos.
Con el cuerpo en un JSON público, por ejemplo `deploy-edit.json`:

```sh
npm --silent run deploy -- config preview --input deploy-edit.json
npm --silent run deploy -- config save --input deploy-edit.json
npm --silent run deploy -- config load
```

Antes de guardar, exige `data.saveValid: true` en la vista previa y revisa sus
errores/resultado. Tras guardar, comprueba `data.saved` y `data.error` y vuelve a
leer las versiones. El guardado no es transaccional: si es parcial, conserva los
borradores pendientes y recarga antes de recomponer la petición. Local debe
estar detenido. Un archivo JSON público admite hasta 900 KiB, debe ser un
fichero regular `.json` fuera de rutas ocultas o con nombres de secretos,
credenciales o contraseñas; cada YAML tiene límite de 128 KiB. `--input -` acepta
el objeto JSON por stdin con el mismo límite total.

En Dinahosting, `run prune-runtime --wait` y `plan` retiran del almacén unificado las claves de las generaciones cuya eliminación confirma el inventario remoto final. Si se lanzó el paso sin `--wait`, usa `plan` sin argumento para retomar la retirada en el mismo plan y sesión. `status`, `jobs` y la observación por ID siguen siendo consultas.

`runtime prepare` valida entradas, cifra solo el subconjunto necesario y guarda
primero la clave aleatoria de recuperación en
`launcher.runtime.<destino>.<entorno>.<generacion>.password` del maestro. Después
prepara la generación en el launcher. No completa por sí solo el paso del plan;
`run runtime` hace ambas cosas. Un fallo puede dejar una clave adicional para
diagnóstico; no elimina claves de generaciones anteriores.

`secrets list` muestra nombres. `secrets create` crea solo un maestro ausente.
`secrets generate NOMBRE` guarda 32 bytes aleatorios hexadecimales sin mostrarlos.
`secrets remove NOMBRE` y `secrets rename NOMBRE NUEVO` guardan condicionalmente.
`secrets set NOMBRE --input -` recibe un objeto privado `{"value":"..."}`;
`secrets rekey --input -` recibe `{"password":"..."}`, con contraseña actual
en la variable privada. Sus valores solo se reciben por stdin, nunca ficheros
JSON. Cambiar el maestro no altera generaciones ya publicadas: genera otra.

`routes` enumera la API admitida. `api` envía campos/revisiones explícitos,
sin completar confirmaciones ni levantar bloqueos. Todas las salidas omiten
sobres, claves y CSRF; para generar runtimes usa los comandos de alto nivel.

## Recuperación sin repetir operaciones

| Situación                                    | Siguiente acción                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| El launcher no responde                      | Comprueba URL/puerto e inicia el servidor solo si no está disponible.                                        |
| Hay un trabajo activo o vence el seguimiento | `jobs` y `job ID --wait`; el plazo solo detiene la observación.                                              |
| Se perdió la respuesta de un POST            | Consulta `status`/`jobs` y sus efectos antes de decidir; no reenvíes automáticamente.                        |
| Código 3 con `error.step`                    | Revisa el paso, realiza la intervención necesaria y confirma solo con evidencia/autorización vigente.        |
| Cambió contexto, versión o comparación       | Conserva borradores; recarga estado/configuración y revisa de nuevo.                                         |
| Falta un secreto                             | Informa del nombre de `error.missing` y deja su introducción al canal privado; no pidas su valor en el chat. |
| Contraseña incorrecta o sin canal privado    | Deja al usuario desbloquear/operar privadamente; estado y logs siguen disponibles.                           |
| Evento `gap`                                 | Registra el hueco de retención o cambio de sesión; no interpretes la ausencia de logs como éxito.            |
| El ID ya no existe tras reinicio/retención   | Código 3: verifica el estado actual; el historial del launcher no es un registro duradero.                   |

La web y otros clientes comparten selección, bloqueos y revisiones. No ejecutes
dos planes concurrentes. `skip` registra una omisión; no demuestra que el paso
se haya realizado. Los detalles del proceso y sus requisitos están en
[procesos y consola](README.md#procesos-y-consola).

## Verificación

Al desarrollar cambios genéricos del launcher en un fork, build/check requieren
`WEB_TEMPLATE_CORE_DEVELOPMENT=1` hasta integrar la base revisada mediante el
[procedimiento del núcleo](../../docs/forks.md#actualizar-web-template).

`tests/deploy-cli.test.mjs` usa secretos ficticios, HTTP real en loopback,
un maestro cifrado temporal y procesos reales del CLI. Cubre seguridad HTTP,
conflictos, subconjunto/clave de recuperación, SFTP, planes, confirmaciones,
logs, interrupción y los tres canales de token. `tests/deploy-unlock-token.test.mjs`
cubre el formato y el ciclo del registro, incluidas escrituras parciales y errores
de limpieza/cierre. `tests/deploy-vault.test.mjs` cubre la creación, copia y
revocación desde la interfaz. Todas usan valores ficticios y temporales; no
acreditan un despliegue remoto ni la aceptación con secretos reales.
