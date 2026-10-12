# Asistente de despliegue

Web Node local en `utils/deploy-assistant`. **Desarrollo incompleto**: Local y Dinahosting ejecutan pasos reales; AWS permite configurar, pero su proceso y secretos remotos siguen simulados. La evidencia y el siguiente trabajo están en [estado](../../docs/estado.md).

## Arranque

Desde la raíz del repositorio, con Node 22.16 o superior y dependencias de la aplicación instaladas:

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abre <http://127.0.0.1:4317>. Reinicia el servidor del asistente y recarga la web después de actualizar sus fuentes; el editor avisa si el servidor conserva un protocolo anterior. `--public-only` desactiva los secretos del runtime local, no el gestor general, el fichero de despliegue ni SFTP. La aplicación utiliza otro puerto, por defecto 3000.

## Rama y entorno

`main` selecciona main; cualquier otra rama con nombre selecciona dev y comparte sus destinos. HEAD separado bloquea el despliegue. El botón de rama ofrece ramas locales existentes, pide confirmación y muestra cambios staged/unstaged/no versionados. Usa `git switch`, sin forzar, descartar ni hacer stash; Git rechaza conflictos. Detén el proceso propio y termina operaciones/ediciones pendientes antes de cambiar.

Un cambio de rama invalida progreso, paquete, comparación y sesiones de secretos. Los colores son azul dev, rojo main y violeta para ramas auxiliares. Las tres vistas usan el entorno de Git; el pipeline AWS conserva sus ramas homónimas. El [contrato del build](../../docs/deployment/README.md#revisión-que-se-publica) define la identidad publicada.

## Servidor local

1. En **Configuración**, valida/aplica el YAML y las referencias de acceso; prepara el sobre en **Secretos** si usarás login/HMAC.
2. Ejecuta **Primera instalación** o **Actualización** en orden. Terminan con **Sistema armado para lanzar el servidor**, todavía apagado. Antes de instalar, compilar o probar, apaga desde la cabecera.
3. Enciende con **Servidor local**. Después ejecuta **Smoke** y confirma la aceptación funcional; son comprobaciones separadas de la preparación. **Test** también espera el encendido desde la cabecera antes del smoke.

La cabecera de todas las pestañas muestra **Apagado / Arrancando / Encendido / Apagando** o **Sin conexión**. Consulta el proceso real, también durante la edición, sin reemplazar borradores. Recargar o cerrar la pestaña no altera el proceso; detener el asistente lo apaga. Solo controla su propio Node, sin adoptar ni detener procesos de otra terminal.

**Forzar arranque** intenta ejecutar el build disponible aunque la preparación esté pendiente, haya fallado o no se pueda verificar. Conserva su identidad compilada y el perfil de ese entorno; no instala, compila ni marca el sistema como armado. Mantiene Node en loopback y evita arranques simultáneos. Si faltan archivos, la configuración falla o el puerto está ocupado, muestra el error y queda apagado.

Apagar conserva la preparación y elimina la acreditación de smoke/aceptación. Un cambio de checkout, build o configuración invalida la preparación.

## Configuración cifrada de despliegue

Al abrir, desbloquea o crea `.local/deployment.enc.json`. Puedes continuar con configuración temporal/predeterminada. La herramienta no hereda claves ni rutas privadas de la terminal. La contraseña maestra y el descifrado permanecen en el navegador; el servidor almacena/transfiere sobres cifrados. Solo el proceso local propio recibe la clave de runtime seleccionada; build/pruebas no la reciben.

Los valores son texto bajo `deployment.<destino>.<entorno>.<variable>`. **Acceso y despliegue** muestra sus nombres y la ruta del fichero. Los valores de runtime pertenecen al [YAML](../../docs/configuracion.md), sin duplicados en este sobre.

| Variable                    | Destinos          | Finalidad                                                                |
| --------------------------- | ----------------- | ------------------------------------------------------------------------ |
| `config.privatefile`        | Todos             | YAML privado seleccionado; ruta SFTP en Dinahosting, local en los demás. |
| `config.resourcesfile`      | Todos             | Catálogo seleccionado; mismo criterio de rutas.                          |
| `secrets.password`          | Local/Dinahosting | Clave recordada después de abrir correctamente el sobre del runtime.     |
| `secrets.passwordreference` | Local/Dinahosting | Referencia interna que vincula esa clave al fichero.                     |
| `sftp.uri`                  | Dinahosting       | Usuario, contraseña, host, puerto opcional y carpeta del paquete.        |
| `sftp.fingerprint`          | Dinahosting       | Huella SSH verificada por un canal de confianza.                         |
| `credentials.profile`       | AWS               | Perfil CLI/SSO; tentativo, todavía sin uso.                              |
| `credentials.rolearn`       | AWS               | Rol opcional; tentativo.                                                 |
| `credentials.sessionname`   | AWS               | Sesión de rol; tentativa.                                                |

**Guardar y aplicar** valida/aplica el perfil y, con el sobre desbloqueado, lo guarda cifrado. Sin contraseña solo permanece durante la sesión. El nombre del destino se genera automáticamente.

## Configuración YAML

Configuración es la vista inicial. Enumera base → entorno → destino → montaje → YAML privado, según [precedencia y responsabilidades](../../docs/configuracion.md#selección-y-precedencia). El catálogo opcional aparece aparte. Las capas versionadas se cargan sin credenciales; en Dinahosting solo las seleccionadas del hosting requieren SFTP.

El editor conserva borradores de varias capas, valida al escribir y muestra mezcla/origen en solo lectura. **Guardar borradores** exige resultado válido, contexto vigente, runtime local detenido y versiones sin cambios externos. Reemplaza por fichero; no es una transacción entre capas. Ante un fallo parcial conserva los borradores restantes. Puedes descargarlos o descartarlos al recargar. Rechaza enlaces, sobres, ficheros de credenciales y archivos arbitrarios; límite 128 KiB por YAML.

Dinahosting distingue LOCAL/SFTP. La validación en vivo reutiliza el texto descargado sin reconectar por pulsación. Passenger debe seleccionar el YAML/catálogo y la clave del runtime en su panel y reiniciarse. El proceso queda bloqueado hasta validar todas las capas seleccionadas.

AWS utiliza ficheros locales. Sin catálogo, muestra recursos `tentative-*` solo en memoria y marca **VÁLIDO · TENTATIVO**; no escribe estos identificadores al guardar ni acredita recursos reales. Un catálogo seleccionado inválido falla. Cuenta/región, DNS, repositorio y herramientas se configuran en YAML.

AWS valida las [restricciones compartidas con CDK](../../docs/configuracion.md#selección-y-precedencia). El YAML privado local sirve para la mezcla seleccionada; Lambda solo recibe capas públicas y catálogo de CloudFormation. Los ajustes públicos deben estar versionados antes del build; los valores secretos van a Secrets Manager.

## SFTP por URI

Formato de `deployment.dinahosting.<entorno>.sftp.uri`:

```text
sftp://usuario:contraseña@host[:puerto]/carpeta
```

Puerto predeterminado 22; IPv6 entre corchetes. Codifica los caracteres especiales de usuario/contraseña con percent-encoding (`@` → `%40`). La carpeta es absoluta y específica de la aplicación; se rechazan raíz genérica, segmentos relativos, consulta y fragmento. El campo está oculto y ofrece **Mostrar/Ocultar URI**.

**Consultar huella SSH** obtiene la clave sin autenticar; contrástala con el hosting y guárdala aparte. La conexión exige esa huella y rechaza cambios de clave. Las credenciales de sesión del servidor caducan a los 30 minutos; **Olvidar credenciales de sesión** las descarta. Reaplicar el perfil desbloqueado las recupera. Credenciales y URI no aparecen en comandos, logs ni snapshots.

## Procesos y consola

**Ir al siguiente paso** selecciona sin ejecutar; **Repetir paso** vuelve a ejecutarlo. El historial dura hasta reiniciar el asistente y la aceptación se registra como confirmación manual. La consola conserva ANSI/TTY y se puede redimensionar.

Dinahosting construye `release/node` con pruebas de release, compara SHA-256, guía mantenimiento y copias, sube con verificación y escribe REVISION al final. Conserva archivos remotos adicionales; rechaza enlaces/privados y limita a 10 000 archivos y 64 MiB por archivo. La copia completa no es atómica. Test compara y comprueba una publicación existente sin subir/reiniciar. El asistente no ejecuta comandos SSH ni modifica el panel. Sigue el [checklist](../../docs/deployment/dinahosting.md) para Passenger, aceptación y recuperación.

## Secretos del runtime

**Local → Secretos** abre automáticamente el fichero de las capas seleccionadas, por defecto `.local/local/secrets.enc.json`. Pide su contraseña la primera vez y la recuerda tras validarla, cifrada en el fichero de despliegue o temporal si no está desbloqueado. Dev/main sincronizan la referencia cuando comparten el mismo fichero. Una clave desactualizada permite introducir la actual.

**Dinahosting → Secretos** descarga/sube solo el sobre seleccionado; por defecto `<carpeta SFTP>/.local/<entorno>/dinahosting/secrets.enc.json`. Cada entorno mantiene una sesión independiente. Comprueba ruta/destino, tamaño, versión y contenido; rechaza enlaces y reemplaza con temporal 0600 y `posix-rename@openssh.com`. Si falta esa extensión, falla conservando el original. Tras una pérdida de conexión, recarga para resolver un resultado desconocido. Guardar invalida reinicio/smoke/aceptación previos.

Cambiar la contraseña exige actualizar la clave del proceso y reiniciar. El editor remoto no entrega la clave a Passenger; se configura en el panel.

## Gestor de secretos independiente

El icono permite abrir/arrastrar o crear un fichero cifrado, desbloquear, buscar, mostrar bajo petición, crear/editar/renombrar/borrar entradas, generar valores, renovar contraseña y guardar/descargar. No modifica automáticamente el fichero de despliegue. Las sesiones del gestor y de los destinos están separadas.

Formato v1 AES-256-GCM/scrypt compatible con [CLI](../../scripts/secrets.mjs). Contraseña de 16–1024 bytes, diccionario de hasta 64 KiB/1000 entradas y nombres de hasta 256 caracteres. No admite texto sin cifrar. Usa el selector de guardado disponible; al descargar, pide confirmar el guardado. Bloquea tras diez minutos de inactividad sin cambios pendientes y avisa al cerrar con cambios.

## Compatibilidad de perfiles anteriores

Al desbloquear en el navegador, los cinco campos SFTP antiguos se convierten a URI y se retiran al guardar cifrado, conservando huella y referencias. Los perfiles incompletos se conservan hasta completar la URI. Las claves `label` obsoletas se eliminan.

Los antiguos ajustes de runtime se trasladan con **Preparar traslado al YAML privado**, como borrador revisable; se retiran del sobre después de guardar ese YAML. La serialización puede perder comentarios. Local propone `.local/local/private.yaml`; Dinahosting exige una ruta remota seleccionada. Las referencias antiguas `deploy.dinahosting.<id>` del gestor no se migran: introduce el perfil en el formulario.

## Protección y pruebas

Servidor en loopback con Host/Origin/CSRF, incluidos accesos a sobres. Assets y acciones enumerados; sin CORS ni shell/comandos/PIDs arbitrarios. Ejecuta scripts del checkout, que debe ser de confianza. La salida de procesos privados se suprime. Las capas del editor pueden contener información privada: revísalas únicamente desde tu sesión local.

Las pruebas `tests/deploy-*.test.mjs` se incluyen en `npm test`; `npm test --prefix utils/deploy-assistant` selecciona las de la herramienta. Usan datos ficticios, SFTP en loopback y fallos simulados. Smoke comprueba identidad y assets públicos; no sustituye login, persistencia ni un despliegue real.

`npm run typecheck:assistant` comprueba TypeScript sin generar archivos, con las dependencias de la raíz. Forma parte de `npm run check`.
