# Dinahosting

El destino utiliza **MySQL/MariaDB** con `provider: mysql` por defecto y una base propia por proyecto/entorno. Configura el nombre real de la base en el YAML privado y su URI en el sobre cifrado. El perfil conserva disco privado, secretos cifrados y Google directo, sin cuenta AWS. Cognito y proveedores AWS pueden seleccionarse cuando se quiera usar esos servicios. El contrato está en [configuración](configuracion.md) y los pendientes reales en [estado](estado.md).

## Requisitos

El artefacto requiere Node **22.16 o superior**. Comprueba la versión disponible en la cuenta concreta y el acceso a una base propia por entorno antes de desplegar. Si Node no es compatible, habrá que ajustar dependencias/runtime o solicitar una versión compatible.

Para la base MariaDB del panel utiliza `mysql`, verifica InnoDB y los permisos indicados en [desarrollo local](desarrollo-local.md#mysql-y-mariadb-desde-local), y confirma conectividad/TLS desde el hosting y tu equipo. Consulta la [lista oficial de tecnologías de Dinahosting](https://dinahosting.com/ayuda/tecnologias-dinahosting/) y la versión disponible en tu cuenta. La evidencia de integración desde local está en [estado](estado.md); la publicación Node/Passenger en el hosting sigue pendiente.

## Crear y publicar el paquete

El flujo operativo con compilación local, subida SFTP desde el asistente y reinicio desde el panel está en el [checklist de despliegue](deployment/dinahosting.md).

```sh
npm ci
npm run release
```

Construye `release` desde Git (`main` → main; cualquier otra rama → dev), sin definir `WEB_TEMPLATE_ENVIRONMENT` ni `APP_REVISION`. El build guarda el entorno en `ENVIRONMENT` y el SHA Git con `-dirty` cuando hay cambios en `REVISION`, además del HTML. Passenger lee ambos archivos sin Git ni selección manual. Una variable incompatible con el paquete impide el arranque.

Copia el **contenido de `release/node/`** al directorio de aplicación Node seleccionado en el panel. Usa `start.cjs` como archivo de arranque. El paquete incluye backend y dependencias JavaScript empaquetadas, frontend compilado, Swagger y YAML versionado. No requiere ejecutar `npm install` en el hosting. La verificación de artefacto arranca ese bundle con Passenger simulado desde otro directorio de trabajo y prueba raíz/subcarpeta.

En **Dinahosting → Configuración**, revisa YAML y acceso SFTP; añade y guarda las referencias pendientes desde **Secretos**. Instalar/actualizar exige una generación vigente antes de subir; Test verifica la publicación existente sin generar, subir ni reiniciar. El plan se puede explorar sin conexión, con ejecución deshabilitada. El [launcher](../utils/deploy-assistant/README.md#secretos-del-runtime) detalla la creación del snapshot, subconjunto cifrado y clave independiente, que Passenger recibe privadamente.

Configura en el proceso de Passenger las rutas de esa instalación. Este ejemplo de directorio privado corresponde a un paquete dev; para main utiliza su directorio propio:

```text
WEB_TEMPLATE_DESTINATION=dinahosting
WEB_TEMPLATE_PRIVATE_DIR=/ruta/privada/web-template-project/dev/dinahosting
WEB_TEMPLATE_RUNTIME_CONFIG=/RUTA_APP/.local/dev/dinahosting/deployments/GENERACION/runtime.yaml
WEB_TEMPLATE_SECRETS_KEY=<entregada de forma privada>
```

No hay puerto público de aplicación fijo para Passenger: el servidor escucha en el socket especial `passenger`. Sin Passenger, usa `runtime.host`/`runtime.port` para poder verificar el mismo paquete mediante Node.

El paso de subida publica `runtime.yaml` y `secrets.enc.json` en una carpeta nueva `.local/<entorno>/dinahosting/deployments/<generación>/` de la aplicación, con permisos 0600 y verificación. Configura la ruta y su clave en Passenger antes de reiniciar. Apache debe impedir cualquier acceso HTTP a esa carpeta. Los datos persistentes siguen en su raíz privada y no se reemplazan al publicar. Conserva generaciones anteriores para recuperar conjuntamente paquete, snapshot y contraseña. La configuración efectiva sustituye las capas del paquete, que ya no contiene montajes.

Ejemplo de montaje:

```yaml
app:
  publicUrl: https://web-template-project.example.com/demo
  basePath: /demo
services:
  database:
    provider: mysql
    connectionSecret: ${secret.mysql.connection}
    database: BASE_ASIGNADA_DEV
    connectionLimit: 5
  auth:
    provider: google
    clientId: CLIENTE_GOOGLE_PUBLICO
    clientSecret: ${secret.google.clientSecret}
```

Registra `https://web-template-project.example.com/demo/api/auth/callback` en Google. URL y `basePath` deben coincidir. La API será `/demo/api`, Swagger `/demo/api/docs`. El frontend compilado con base relativa sirve en raíz o subcarpeta; si construyes con un `basePath` explícito en Vite, conserva ese montaje al publicar.

El servidor adapta la etiqueta base del HTML al montaje, incluyendo rutas anidadas como `/demo/ruta/subruta`. No copies un index.html antiguo sin sus assets ni mezcles revisiones.

El explorador global permite abrir sobres antiguos como ficheros adicionales y copiar sus entradas al almacén unificado revisando conflictos. Esos ficheros no se convierten en fuentes del sistema. No hay una pestaña Secretos por destino. La exportación del launcher admite `provider: file`; la publicación a Secrets Manager sigue pendiente.

Los montajes preparados para esta instalación utilizan `https://lavandadev.com/web-template-dev` en dev y `https://lavandadev.com/web-template` en main, con carpetas SFTP `/home/lavandadev/www/web-template-dev` y `/home/lavandadev/www/web-template`. Confirma esas rutas al preparar las dos aplicaciones Passenger. Conservan el cliente Google público del destino; registra ambos retornos OAuth con sus prefijos.

Añade privadamente al almacén unificado las siguientes entradas, sustituyendo `<entorno>` por `dev` y por `main`:

| Nombre                                      | Contenido                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dinahosting.<entorno>.google.clientSecret` | Secreto del cliente Google configurado.                                                                                                                                      |
| `dinahosting.<entorno>.mysql.connection`    | URI MySQL/MariaDB del entorno, con sus credenciales codificadas como componentes URL. Si incluye una base, debe coincidir con la siguiente entrada.                          |
| `dinahosting.<entorno>.mysql.database`      | Nombre exacto de la base asignada por el hosting; debe ser distinta entre dev y main. No es una contraseña, pero se referencia desde el almacén para completar la plantilla. |
| `dinahosting.<entorno>.demo.signingKey`     | Valor aleatorio independiente para la firma HMAC; puedes generarlo en el gestor.                                                                                             |
| `dinahosting.<entorno>.sftp.user`           | Usuario SFTP, codificado como componente URL si contiene caracteres especiales.                                                                                              |
| `dinahosting.<entorno>.sftp.password`       | Contraseña SFTP; el launcher la codifica antes de conectar.                                                                                                                  |

Ambos montajes también referencian `dinahosting.sftp.fingerprint`: introduce la huella SSH verificada de `lavandadev.com` con formato `SHA256:…`. Es una clave pública de verificación, no una contraseña. Son trece entradas en total; estas referencias no crean valores ni ficheros de secretos. No se ha consultado el almacén real para comprobar si esos nombres ya existen.

Cada exportación de runtime contiene solo sus cuatro entradas Google/SQL/firma. Las entradas SFTP y la huella se utilizan para publicar y quedan fuera del sobre del servidor. Guarda el almacén, recarga las capas del launcher y aplica la selección antes de generar el runtime de cada entorno. El entorno sigue derivándose de la rama Git.

Dev/main necesitan dos aplicaciones Passenger, paquetes compilados desde sus respectivas ramas, bases y directorios privados distintos. Copiar el mismo paquete a otra ruta conserva su entorno. Las rutas relativas de ficheros parten de la raíz de cada aplicación; una ruta absoluta idéntica compartiría datos. Consulta [rutas](configuracion.md#variables-de-proceso) y [operación SQL](desarrollo-local.md#mysql-y-mariadb-desde-local) para caducidad, copias y restauración.

Las decisiones comunes están en `config/destinations/dinahosting.yaml`. Las URL/montajes y el bloque `deployment` pertenecen a `config/deployments/{dev,main}/dinahosting.yaml` u otra capa de despliegue; la compilación no lee estos montajes. Completa particulares con YAML privado y referencias al almacén central. El snapshot excluye el bloque SFTP y los secretos exclusivos de publicación. El formulario `deployment.dinahosting.<entorno>.sftp.uri` antiguo se conserva para migración.

## Actualización y comprobación real

Sigue el [checklist](deployment/dinahosting.md#primera-publicación-y-cada-actualización): mantenimiento, copia SFTP verificada, selección de snapshot/clave y reinicio Passenger. La copia no es atómica ni borra archivos remotos; conserva variables y datos. Para recuperar, restaura juntos paquete, snapshot y clave anteriores.

Ejecuta `npm run smoke -- URL proyecto entorno revisión` y comprueba Google, nota, fichero y HMAC. Reinicia y verifica persistencia, logout/nuevo login y aislamiento dev/main. Health/smoke no acreditan SQL, Google ni secretos.

Registra el resultado en [estado](estado.md). El test de Passenger es una simulación, no una prueba del hosting real.
