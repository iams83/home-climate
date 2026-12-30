# CLI de Deploy Assistant

Interfaz para agentes y terminal: configura y despliega **Local**, **Dinahosting** y **AWS** por la misma API HTTP del launcher, **sin contraseñas ni tokens**. El humano desbloquea el almacén unificado una vez desde la web (`http://127.0.0.1:4317`); la sesión permanece abierta solo en memoria del servidor durante **4 horas** (TTL fijo, nunca en disco), y el CLI opera sobre el servidor sin recibir nunca valores de secretos ni la contraseña maestra.

## Lectura según la tarea

| Necesitas                                       | Lee                                                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Retomar un trabajo o comprobar el launcher      | [Empezar o retomar](#empezar-o-retomar-una-operación) y [salida por ID/cursor](#salida-y-seguimiento-para-agentes) |
| Desbloquear la sesión caliente del almacén (4h) | [Sesión en caliente del almacén](#sesión-en-caliente-del-almacén)                                                  |
| Instalar o actualizar en Local/Dinahosting/AWS  | [Flujos desde un agente](#flujos-desde-un-agente)                                                                  |
| Resolver un fallo sin duplicar acciones         | [Recuperación](#recuperación-sin-repetir-operaciones)                                                              |
| Contrato de seguridad de la sesión en RAM       | [Almacén en memoria del launcher](../../docs/arquitectura.md#almacén-en-memoria-del-launcher)                      |

## Empezar o retomar una operación

Desde la raíz, con Node >=22.16 y dependencias instaladas:

```sh
npm --silent run deploy -- --help
npm --silent run deploy -- vault status
npm --silent run deploy -- status
npm --silent run deploy -- jobs
```

Reutiliza el launcher existente. Ante un fallo de conexión en un ejecutor aislado, repite primero `status` con los permisos necesarios para acceder al host. Si tampoco responde desde el host, sigue el [arranque del asistente](README.md#arranque):

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
# Mantén esa terminal abierta; ejecuta el CLI en otra.
```

Antes de escribir, contrasta destino, rama, entorno, proceso, pasos, estado del almacén (`vault status`) y trabajo activo en `status`. Si hay un trabajo en marcha, síguelo por su ID antes de continuar. No hace falta desbloquear el almacén para consultar estado, configuración pública o logs.

También puede ejecutarse con `node utils/deploy-assistant/cli.mjs` o el script `cli` de `utils/deploy-assistant/package.json`. Usa la misma API del launcher (contrato de configuración 8), con Host/Origin/CSRF, revisiones y bloqueos compartidos. No lee archivos privados del checkout ni ejecuta procesos de despliegue por su cuenta.

## Sesión en caliente del almacén

El almacén unificado (`.local/local/secrets.enc.json`) se desbloquea exclusivamente en la memoria del servidor (`server.mjs`):

1. El humano abre `http://127.0.0.1:4317`, entra en **Secretos** e introduce la contraseña maestra una vez.
2. La sesión abierta dura **4 horas** (`expiresAt` visible en la web y en `vault status`) y **nunca se guarda en disco**. Recargar o reconectar desde el navegador conserva el gestor abierto sin pedir de nuevo la contraseña.
3. Mientras la sesión esté abierta en el servidor, el CLI ejecuta `profile apply`, `runtime prepare`, `runtime activate`, `start`, `plan`, `run`, `probe-mysql` y `secrets ...` **sin contraseñas ni tokens**.
4. Si la sesión está cerrada o ha caducado, las operaciones que necesitan secretos devuelven código de salida **3** con `error.code: "VAULT_LOCKED"`: el agente pide al usuario que desbloquee en `http://127.0.0.1:4317` y retoma la operación.
5. **Aislamiento de secretos:** el servidor solo permite revelar valores (`reveal`), exportar copias, cambiar la contraseña (`rekey`) o previsualizar valores resueltos desde la sesión web humana (cookie `HttpOnly; SameSite=Strict`). El CLI nunca puede leer valores de secretos ni la contraseña maestra.
6. Reiniciar el proceso `server.mjs` o pulsar **Bloquear** en la web borra inmediatamente las claves de la RAM.

## Comandos

Destino por defecto `local`; usa `--destination local|dinahosting|aws`.
Los [destinos deshabilitados](../../docs/configuracion.md#destinos-habilitados) rechazan operaciones nuevas con `DESTINATION_DISABLED`. `stop` sigue disponible para el proceso Local que inició el asistente.
`--url http://127.0.0.1:4317` selecciona puerto (solo HTTP loopback `127.0.0.1` con puerto explícito, sin ruta ni redirecciones). También se admite `DEPLOY_ASSISTANT_URL`. En Windows usa `npm.cmd` si PowerShell bloquea `npm.ps1`.

| Comando                                                                    | Función                                                                                                                                    |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `vault status`                                                             | Estado del almacén en memoria del servidor (`unlocked`, `dirty`, `expiresAt`, `count`, `names`), sin valores.                              |
| `status`                                                                   | Estado, pasos, requisitos, progreso y último trabajo de `local`, `dinahosting` o `aws`.                                                    |
| `jobs`, `job ID`                                                           | Historial y resultado de un ID concreto.                                                                                                   |
| `watch`, `watch --job ID`, `job ID --wait`                                 | Estado/logs hasta interrupción o final del trabajo (en AWS sigue el estado del despliegue de plataforma).                                  |
| `profile apply [--renew]`                                                  | Aplica el perfil guardado en el almacén caliente del servidor (y renueva SFTP con `--renew` en Dinahosting).                               |
| `profile set --input JSON\|- [--no-persist]`                               | Actualiza campos públicos del perfil (`config.privatefile`, `config.resourcesfile`, `credentials.profile`) y los persiste si está abierto. |
| `config load\|preview\|save\|connection\|secrets\|probe-sftp\|probe-mysql` | Lee, valida, guarda YAML y prueba SFTP o MySQL (resolviendo credenciales en el servidor).                                                  |
| `runtime prepare`, `runtime activate`                                      | Prepara generación en el servidor (Local/Dinahosting) o activa la generación local. `start` ya la activa.                                  |
| `process PROCESO`                                                          | Selecciona `install`, `update`, `test` o `uninstall` en Local/Dinahosting.                                                                 |
| `run PASO [--wait]`                                                        | Ejecuta un paso en `local`, `dinahosting` o `aws` (`--confirmation`, `--review`, `--plan`, `--execution`, `--retry`, `--skip-remote`).     |
| `skip PASO`                                                                | Omite un paso en Local/Dinahosting conservando las comprobaciones Git.                                                                     |
| `plan [PROCESO] [--wait]`                                                  | Encadena pasos pendientes en `local`, `dinahosting` o `aws` y pausa con código 3 ante intervenciones manuales/confirmaciones.              |
| `start [--force] [--wait]`, `stop [--wait]`                                | Controla exclusivamente el proceso Local del launcher.                                                                                     |
| `branch NOMBRE --confirmation confirmed`                                   | Cambia a una rama local existente con sus bloqueos.                                                                                        |
| `secrets list\|generate NOMBRE\|set NOMBRE --input -\|remove\|rename`      | Gestiona entradas sobre el almacén caliente sin mostrar valores; `set` recibe `{"value":"..."}` por stdin privado.                         |
| `routes`, `api METODO /api/RUTA`                                           | Catálogo y operaciones HTTP enumeradas (`GET` o `POST`; POST requiere `--input`).                                                          |

`run`, `start` y `stop` sin `--wait` devuelven `accepted` con el ID en Local/Dinahosting. Ajustes: `--poll-ms` 100–60000 (defecto 500), `--timeout-ms` hasta un día (defecto 30 minutos). **Ctrl+C** detiene el cliente/secuencia; no cancela ni repite operaciones enviadas.

## Salida y seguimiento para agentes

stdout es JSON por línea (`--json` también se acepta); `--help` devuelve texto. Tipos: `accepted`, `state`, `log`, `gap`, `result`, `error`.
Salidas: **0** correcto/aceptado, **1** fallo/rechazo, **2** uso no válido, **3** intervención humana (`VAULT_LOCKED`, `VAULT_DIRTY`, `MISSING_SECRETS`, confirmación manual/Git/plataforma/remove o resultado sin confirmar), **130** interrupción.

Guarda `session`/`after` para reanudar logs:

```sh
npm --silent run deploy -- watch --job TRABAJO --session SESION --after 42
npm --silent run deploy -- job TRABAJO --wait
```

## Flujos desde un agente

### Actualización Local

1. Comprueba `status`, `jobs` y `vault status`. Arranca `node utils/deploy-assistant/server.mjs` solo si no responde.
2. Si `vault status` devuelve `unlocked: false`, pide al usuario que abra `http://127.0.0.1:4317` y desbloquee el almacén (válido 4 horas).
3. Ejecuta la secuencia sin credenciales:

```sh
npm --silent run deploy -- stop --wait
npm --silent run deploy -- profile apply
npm --silent run deploy -- process update
npm --silent run deploy -- plan
# Al detenerse en start (código 3):
npm --silent run deploy -- start --wait
npm --silent run deploy -- run smoke --wait
```

Si Git tiene cambios (`code: 3` con `error.step.review`), confirma con el usuario y continúa:

```sh
npm --silent run deploy -- run git-clean --confirmation confirmed --review REVISION_REVISADA --wait
npm --silent run deploy -- plan
```

### Actualización Dinahosting

```sh
npm --silent run deploy -- status --destination dinahosting
npm --silent run deploy -- profile apply --destination dinahosting
npm --silent run deploy -- plan update --destination dinahosting
# Al pausar en Activar mantenimiento, confirma con el ID del plan revisado (autoriza subida SFTP y limpieza):
npm --silent run deploy -- run maintenance --destination dinahosting --confirmation confirmed --plan ID_COMPARACION --wait
# Reanuda el plan para subir por SFTP y configurar Passenger automáticamente:
npm --silent run deploy -- plan update --destination dinahosting
# Tras reiniciar Passenger en el panel:
npm --silent run deploy -- run smoke --destination dinahosting --wait
```

`run prune-runtime --destination dinahosting --wait` y `plan` limpian automáticamente las claves `launcher.runtime.*` obsoletas en el servidor.

### Despliegue y seguimiento AWS

```sh
npm --silent run deploy -- status --destination aws
npm --silent run deploy -- profile apply --destination aws
npm --silent run deploy -- plan update --destination aws
# Al detenerse para confirmar el ensamblado revisado de plataforma (código 3 con review.id):
npm --silent run deploy -- run platform --destination aws --confirmation confirmed --review REVIEW_ID --wait
# Seguimiento de CodePipeline y sincronización de secretos desde el almacén caliente:
npm --silent run deploy -- plan update --destination aws --wait
# Si Publish falló y requiere reintento explícito:
npm --silent run deploy -- run publish --destination aws --execution EXECUTION_ID --retry --wait
```

## Recuperación sin repetir operaciones

| Situación                                    | Siguiente acción                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| El launcher no responde                      | Comprueba URL/puerto e inicia el servidor solo si no está disponible.                                 |
| Código 3 con `VAULT_LOCKED`                  | Pide al usuario que desbloquee el almacén en `http://127.0.0.1:4317` (TTL 4h) y repite el paso.       |
| Código 3 con `VAULT_DIRTY`                   | Pide al usuario que guarde o descarte los cambios pendientes en **Secretos** antes de continuar.      |
| Código 3 con `MISSING_SECRETS`               | Informa de los nombres en `error.missing` para añadirlos desde la web o con `secrets generate/set`.   |
| Hay un trabajo activo o vence el seguimiento | `jobs` y `job ID --wait`; el plazo solo detiene la observación.                                       |
| Se perdió la respuesta de un POST            | Consulta `status`/`jobs` antes de decidir; no reenvíes automáticamente.                               |
| Código 3 con `error.step`                    | Revisa el paso, realiza la intervención necesaria y confirma solo con evidencia/autorización vigente. |
| Cambió contexto, versión o comparación       | Conserva borradores; recarga estado/configuración y revisa de nuevo.                                  |
| Evento `gap`                                 | Registra el hueco de retención o cambio de sesión; no interpretes la ausencia de logs como éxito.     |

## Verificación

Al desarrollar cambios genéricos del launcher en un fork, build/check requieren `WEB_TEMPLATE_CORE_DEVELOPMENT=1` hasta integrar la base revisada mediante el [procedimiento del núcleo](../../docs/forks.md#actualizar-web-template).

- `tests/deploy-vault-session.test.mjs`: sesión en memoria del servidor, reconexión web, TTL de 4 horas, aislamiento cookie web vs. CLI y bloqueo/cierre.
- `tests/deploy-cli.test.mjs`: flujo CLI sin contraseñas ni tokens para Local, Dinahosting y AWS.
- `tests/deploy-vault.test.mjs`: reconexión de la UI, gestión de entradas y explorador de sobres adicionales.
