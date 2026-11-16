# Checklist: local

[Índice](README.md) · [Proveedores y secretos](../desarrollo-local.md)

Para un agente, sigue el [flujo Local del CLI](../../utils/deploy-assistant/CLI.md#actualización-local-desde-un-agente). Usa este checklist para los requisitos del destino y la aceptación funcional; el CLI registra las mismas confirmaciones y permite monitorizar por ID.

Si has desactivado recursos con `provider: none`, omite sus pasos de configuración/prueba y acepta las funciones habilitadas del producto. Sin base de datos, desactiva también auth. [Recursos opcionales](../configuracion.md#recursos-opcionales).

Por defecto: destino **local**, entorno inferido de Git (**main → main; otras ramas → dev**), URL `http://localhost:3000`, Node, SQLite embebida, disco privado, sobre cifrado y Google directo. Prepara Google y los secretos antes de arrancar. El saludo, health y Swagger son rutas públicas de la aplicación encendida.

Puedes usar el [asistente local](../../utils/deploy-assistant/README.md#servidor-local): instalar/actualizar genera `runtime.yaml` y un subconjunto cifrado en `.local/<entorno>/local/deployments/<UUID>/`. El plan espera en **Arrancar el servidor manualmente**: encender **Servidor local** con el switch de la cabecera. Al confirmar el arranque, avanza a **Comprobar la publicación** y después pide **Aceptar el flujo funcional**. Cada arranque, incluido el forzado, exige esa generación y el almacén unificado desbloqueado. El checklist siguiente utiliza terminal. En ambos casos, smoke y aceptación se realizan con el servidor encendido.

Con el launcher: **Local → Configuración → Aplicar selección de ficheros** selecciona el YAML privado; **Guardar borradores** guarda las capas. Después, **Proceso → Primera instalación/Actualización → Ejecutar plan** genera el runtime y prepara el build. Encender **Servidor local** y completar las comprobaciones del proceso. No hace falta una generación separada desde Configuración; Test de Local también incluye su paso de generación.

El primer paso del asistente comprueba si Git está limpio: continúa automáticamente si lo está y, si hay cambios, solicita confirmar que se acepta desplegar una versión que podría no ser trazable. Cancelar conserva el plan sin avanzar. Antes de usar los comandos de terminal, revisa también `git status --short`.

Para ejecutar desde terminal una generación preparada por el launcher, selecciona `WEB_TEMPLATE_RUNTIME_CONFIG` con su ruta `runtime.yaml` y proporciona privadamente la contraseña de esa generación mediante la variable `keyEnv` indicada. La contraseña está en `launcher.runtime.local.<entorno>.<UUID>.password` del almacén unificado. No utilices la contraseña maestra para abrir el sobre del servidor. Conserva el entorno y la revisión del build.

## Primera instalación

- [ ] Comprobar versiones e instalar desde la raíz.

  ```powershell
  node --version
  npm.cmd --version
  npm.cmd ci
  ```

- [ ] Seleccionar el perfil y habilitar revisión Git automática. En una terminal de inicio limpia, sin configuración privada previa:

  ```powershell
  Remove-Item Env:WEB_TEMPLATE_ENVIRONMENT -ErrorAction SilentlyContinue
  $env:WEB_TEMPLATE_DESTINATION = 'local'
  Remove-Item Env:APP_REVISION -ErrorAction SilentlyContinue
  npm.cmd run build
  npm.cmd run config:check
  ```

  La rama main selecciona producción; cualquier otra rama selecciona desarrollo. Tras cambiar de rama, recompila. No hay carga automática de `.env`. Los valores base están en [config](../../config/base.yaml) y [destino local](../../config/destinations/local.yaml).

- [ ] Para la demo completa, preparar el YAML privado y el sobre mediante [Configurar servicios](../desarrollo-local.md#configurar-servicios) y [Gestionar el sobre cifrado](../desarrollo-local.md#gestionar-el-sobre-cifrado). Necesita cliente Google, retorno `http://localhost:3000/api/auth/callback` y entradas `local.google.clientSecret` y `global.demo.signingKey`.
- [ ] Seleccionar rutas/clave desde tu terminal privada; recompilar si cambia proyecto/entorno. El montaje se compone al arrancar y no participa en la compilación. Arrancar desde esa misma terminal.

  ```powershell
  npm.cmd start
  ```

## Comprobar

- [ ] Abrir web, health, Swagger y contrato:

  ```text
  http://localhost:3000/
  http://localhost:3000/api/health
  http://localhost:3000/api/docs
  http://localhost:3000/api/openapi.json
  ```

- [ ] Desde otra terminal, comparar frontend/backend y exigir la revisión guardada:

  ```powershell
  $revision = (Get-Content .generated/REVISION -Raw).Trim()
  $entorno = (Get-Content .generated/ENVIRONMENT -Raw).Trim()
  npm.cmd run smoke -- http://localhost:3000 mi-proyecto $entorno $revision
  ```

  Sustituye `mi-proyecto` por `project.name` de tu fork; la plantilla sin inicializar utiliza `web-template`. El entorno se comprueba desde el build. El SHA debe coincidir con `git rev-parse HEAD`; `-dirty` indica cambios al construir, según el [contrato de revisión](README.md#revisión-que-se-publica).

- [ ] Iniciar sesión con Google, guardar/recuperar la nota, escribir/leer/borrar un fichero y comprobar HMAC.
- [ ] En WebSocket, escribir «Hola», pulsar Enviar o Enter y comprobar el eco en «Respuesta del servidor». Probar reconexión y logout; la respuesta se limpia al salir. En HMR, Vite conserva el prefijo y adapta Origin solo para sus dos orígenes locales permitidos.
- [ ] Detener con Ctrl+C, arrancar y confirmar persistencia de sesión, nota y fichero; comprobar logout/nuevo login. Comprueba además las restricciones de procesos del producto.
- [ ] Registrar evidencia en `product/docs/` y conservar copias de datos/secretos; detener Node antes de una copia consistente de SQLite.

## Cada actualización y desarrollo

- [ ] Detener Node, ejecutar `npm.cmd run build`, arrancar y repetir smoke. La revisión cambia al recompilar, no al editar fuentes durante la ejecución.
- [ ] Para validar aplicación/proveedores: `npm.cmd test`. Para identidad/empaquetado, ejecutar `npm.cmd run check` en dev y main, conservando `APP_REVISION` durante cada ejecución.
- [ ] Opcional: `npm.cmd run dev` compila una vez y observa JavaScript; cambios TypeScript de backend requieren recompilar. `npm.cmd run dev:frontend` ofrece HMR en 5173 con proxy API. Completar OAuth desde la URL canónica del backend.
