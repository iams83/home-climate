# Checklist: local

[Índice](README.md) · [Proveedores y secretos](../desarrollo-local.md)

Por defecto: destino **local**, entorno inferido de Git (**main → main; otras ramas → dev**), URL `http://localhost:3000`, Node, NeDB embebida, disco privado, sobre cifrado y Google directo. El saludo, health y Swagger arrancan sin credenciales; login y HMAC requieren completar Google y secretos.

Puedes realizar instalación, actualización y test desde el [asistente local](../../utils/deploy-assistant/README.md). Instala con `npm ci --prefix utils/deploy-assistant`, arranca `node utils/deploy-assistant/server.mjs` y abre `http://127.0.0.1:4317`. Desbloquea o crea `.local/deployment.enc.json`, selecciona el YAML privado y las rutas en Configuración y guarda/aplica. Omitir la contraseña usa configuración temporal/predeterminada, sin variables privadas heredadas. Secretos abre el sobre local sin selector, pide su contraseña una vez y la recuerda cifrada. La raíz predeterminada `.local/local/` es común entre ramas. La herramienta controla solo su propio Node; el smoke no sustituye la aceptación autenticada ni la persistencia tras reiniciar.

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

- [ ] Para la demo completa, preparar el YAML privado y el sobre mediante [Configurar servicios](../desarrollo-local.md#configurar-servicios) y [Gestionar el sobre cifrado](../desarrollo-local.md#gestionar-el-sobre-cifrado). Necesita cliente Google, retorno `http://localhost:3000/api/auth/callback` y entradas `google.clientSecret` y `demo.signingKey`.
- [ ] Seleccionar rutas/clave desde tu terminal privada; recompilar si cambian proyecto/entorno o montaje y arrancar desde esa misma terminal.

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
  npm.cmd run smoke -- http://localhost:3000 web-template-project $entorno $revision
  ```

  Sustituye proyecto si has personalizado el fork. El entorno se comprueba desde el build. El SHA debe coincidir con `git rev-parse HEAD`; `-dirty` indica cambios al construir, según el [contrato de revisión](README.md#revisión-que-se-publica).

- [ ] Iniciar sesión con Google, guardar/recuperar la nota, escribir/leer/borrar un fichero y comprobar HMAC.
- [ ] Detener con Ctrl+C, arrancar y confirmar persistencia de sesión, nota y fichero; comprobar logout/nuevo login. NeDB admite un único proceso por fichero.
- [ ] Registrar evidencia y conservar copias de datos/secretos; detener Node antes de una copia consistente de NeDB.

## Cada actualización y desarrollo

- [ ] Detener Node, ejecutar `npm.cmd run build`, arrancar y repetir smoke. La revisión cambia al recompilar, no al editar fuentes durante la ejecución.
- [ ] Para validar aplicación/proveedores: `npm.cmd test`. Para identidad/empaquetado, ejecutar `npm.cmd run check` en dev y main, conservando `APP_REVISION` durante cada ejecución.
- [ ] Opcional: `npm.cmd run dev` compila una vez y observa JavaScript; cambios TypeScript de backend requieren recompilar. `npm.cmd run dev:frontend` ofrece HMR en 5173 con proxy API. Completar OAuth desde la URL canónica del backend.
