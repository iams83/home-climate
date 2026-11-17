# Checklists de despliegue

Ejecuta los comandos desde la raíz del repositorio. Los ejemplos usan PowerShell y `npm.cmd`; en Linux/macOS usa `npm` y la sintaxis de variables de tu shell. Node mínimo: **22.16**. Producción se llama **main**.

Los pasos de aprovisionamiento y aceptación de base de datos, ficheros y login se aplican solo si están habilitados. Puedes elegir `provider: none` según [recursos opcionales](../configuracion.md#recursos-opcionales); sin base de datos también debes desactivar auth. Verifica las funciones del producto y la persistencia de sus recursos habilitados.

| Destino     | Checklist                     | Configuración predeterminada                                              |
| ----------- | ----------------------------- | ------------------------------------------------------------------------- |
| Local       | [local](local.md)             | main → main; otras → dev, Node, SQLite, disco, secretos cifrados y Google |
| Dinahosting | [Dinahosting](dinahosting.md) | Node/Passenger, MySQL/MariaDB, disco, secretos cifrados y Google          |
| AWS         | [AWS](aws.md)                 | Ramas dev/main, Lambda Docker, DynamoDB, S3, Secrets Manager y Cognito    |

Los checklists describen instalación, actualización y aceptación. Los contratos y detalles de proveedores permanecen en [configuración](../configuracion.md), [desarrollo local](../desarrollo-local.md), [Dinahosting](../dinahosting.md) y [AWS](../aws.md). [Estado](../estado.md) recoge las publicaciones de AWS y las comprobaciones de aceptación pendientes por destino.

Para excluir un destino de los próximos arranques y publicaciones, usa `destinations.<destino>.enable: false` en la base versionada. Una instalación ya publicada se retira por separado con su checklist. En AWS, suspende o retira el pipeline existente si también quieres detener sus ejecuciones automáticas. [Destinos habilitados](../configuracion.md#destinos-habilitados).

## Revisión que se publica

En el launcher, instalación y actualización de Local/Dinahosting comienzan comprobando Git. Un checkout con cambios preparados, sin preparar o archivos no versionados no ignorados exige confirmar que la versión podría no ser trazable. Cancelar detiene el avance y una edición posterior invalida la confirmación. Saltar el paso conserva la comprobación local y su aviso.

En AWS, **Comprobar Git y rama remota** valida `origin` y contrasta `HEAD` con la rama remota del entorno. El consentimiento para cambios locales se liga al estado revisado y permite continuar con la plataforma desde el launcher. CodePipeline publica el commit remoto. Saltar el paso conserva la comprobación local y deja pendiente acreditar la rama remota. El launcher implementa las comprobaciones previas, la revisión y el despliegue de plataforma. [Operación AWS](../aws.md#diseño-del-proceso-aws-del-launcher).

`npm run build` (también desde `release`, `test` y `check`) ejecuta [scripts/build.mjs](../../scripts/build.mjs). Sin `APP_REVISION`, captura el SHA completo de `HEAD` y añade `-dirty` si hay cambios staged, unstaged o archivos no versionados que Git no ignore. El cálculo de esa revisión consulta solo metadatos Git. Los datos privados y las salidas ignoradas no afectan al marcador.

La revisión describe el código **en el momento de construir**. Guarda la revisión local en `.generated/REVISION`, la incorpora al HTML y copia el mismo valor en `release/node/REVISION` y `release/aws/REVISION`. El entorno se infiere de Git (main → main; otras ramas con nombre → dev) y se guarda en `.generated/ENVIRONMENT` y `ENVIRONMENT` de ambos paquetes. El backend lee la identidad guardada al arrancar; no necesita Git en el servidor ni cambia si editas el repositorio después. Recompila y reinicia para publicar cambios. Dos builds distintos sin commit pueden tener el mismo `SHA-dirty`; para una publicación reproducible, guarda primero los cambios en un commit.

El launcher distingue además las ediciones sucesivas mediante una huella de fuentes públicas y entradas de build/pruebas. Se guarda en `.generated/SOURCE_FINGERPRINT`, se comprueba antes y después de construir y se contrasta al validar Local/Dinahosting. Un build fallido retira esa huella; los builds anteriores a este contrato requieren reconstruir. Una edición posterior invalida preparación, paquete y contexto aunque el SHA y el estado dirty no cambien. No recorre datos privados, secretos, montajes, documentación ni salidas generadas; las capas de runtime conservan su validación independiente. La huella es local y no cambia la revisión pública ni se publica en los paquetes.

El smoke exige 200 en `<basePath>/api/health`, la misma revisión que `/api/hello` y los recursos habilitados en `OK`; los desactivados responden `DISABLED`. Health comprueba secretos, ficheros, base de datos e identidad sin iniciar sesión; un fallo devuelve 503 con estados por recurso. El [contrato de health](../arquitectura.md#hello-world-y-contrato-http) define alcance y límites; no acredita escrituras ni el flujo privado.

`APP_REVISION` es una entrada explícita para CI/archivos sin `.git` y pruebas. CodeBuild la fija al SHA de origen. Para obtener el Git local automáticamente, elimina una variable heredada antes del build:

```powershell
Remove-Item Env:APP_REVISION -ErrorAction SilentlyContinue
Remove-Item Env:WEB_TEMPLATE_ENVIRONMENT -ErrorAction SilentlyContinue
```

El runtime rechaza variables que contradigan revisión/entorno del paquete. En local y Passenger puedes omitirlas. Sin Git/commits o con HEAD separado, CI debe aportar revisión/entorno explícitos. Un uso programático sin artefacto ni revisión declara `unknown`. Cambiar de rama local requiere recompilar; el arranque forzado del asistente conserva la identidad del build disponible sin acreditar su preparación.

## Preparación común

- [ ] Personalizar el fork antes de publicar recursos: `npm ci` y `npm run fork:init -- mi-proyecto`; revisar `product/`, ejecutar `npm install` y probar la demo antes de sustituirla. Nombre de hasta 27 caracteres.
- [ ] Compilar desde la rama elegida: local/Dinahosting usan main para la rama `main` y dev para las demás; AWS conserva dev/main en Source. La variable explícita queda para CI/pruebas.
- [ ] Mantener cada proyecto/entorno con datos y directorios privados propios. Los secretos se gestionan desde una terminal privada siguiendo la guía del proveedor; no se pegan en chats ni se incluyen en el paquete.
- [ ] No editar fuentes ni cambiar la identidad durante una construcción/publicación. Guardar el artefacto completo de la revisión anterior antes de actualizar.
- [ ] Dar por terminado el despliegue tras smoke y flujo privado con proveedores reales; registrar la aceptación del fork en `product/docs/`. El [estado de la plantilla](../estado.md) solo acredita web-template.
