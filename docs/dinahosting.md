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

En el asistente, **Dinahosting → Configuración** muestra el entorno inferido de Git, las cuatro capas YAML del checkout y el YAML privado seleccionado del hosting. Permite editar, validar la mezcla en tiempo real y guardar el YAML privado/catálogo por SFTP; la URL y ruta del sobre de secretos proceden de esa mezcla. El apartado posterior **Acceso y despliegue** guarda host/puerto, carpeta, usuario, contraseña y huella en el fichero cifrado de despliegue. Las ramas auxiliares comparten dev. **Secretos** descarga y guarda el sobre cifrado por SFTP. Su contraseña validada se recuerda en `deployment.dinahosting.<entorno>.secrets.password` y se reutiliza en el navegador. Esa contraseña no se entrega a Passenger: configúrala en el panel, junto a las referencias de YAML/catálogo, y reinicia el proceso para aplicar los cambios.

Configura en el proceso de Passenger las rutas de esa instalación. Este ejemplo de directorio privado corresponde a un paquete dev; para main utiliza su directorio propio:

```text
WEB_TEMPLATE_DESTINATION=dinahosting
WEB_TEMPLATE_PRIVATE_DIR=/ruta/privada/web-template-project/dev/dinahosting
WEB_TEMPLATE_PRIVATE_CONFIG=/ruta/privada/web-template-project/dev/dinahosting/private.yaml
WEB_TEMPLATE_SECRETS_KEY=<entregada de forma privada>
```

No hay puerto público de aplicación fijo para Passenger: el servidor escucha en el socket especial `passenger`. Sin Passenger, usa `runtime.host`/`runtime.port` para poder verificar el mismo paquete mediante Node.

Ubica el directorio privado fuera de la carpeta pública y del paquete que reemplazarás. Su YAML selecciona URL pública, base asignada por el hosting, cliente OAuth y cualquier ruta particular. Guarda la conexión `mysql.connection`, secreto Google y secreto de demostración en el sobre cifrado. Ver [configuración local](desarrollo-local.md) para crearlo y renovarlo.

Ejemplo de montaje:

```yaml
app:
  publicUrl: https://web-template-project.example.com/demo
  basePath: /demo
services:
  database:
    provider: mysql
    connectionSecret: mysql.connection
    database: BASE_ASIGNADA_DEV
    connectionLimit: 5
  auth:
    provider: google
    clientId: CLIENTE_GOOGLE_PUBLICO
    clientSecret: google.clientSecret
```

Registra `https://web-template-project.example.com/demo/api/auth/callback` en Google. URL y `basePath` deben coincidir. La API será `/demo/api`, Swagger `/demo/api/docs`. El frontend compilado con base relativa sirve en raíz o subcarpeta; si construyes con un `basePath` explícito en Vite, conserva ese montaje al publicar.

El servidor adapta la etiqueta base del HTML al montaje, incluyendo rutas anidadas como `/demo/ruta/subruta`. No copies un index.html antiguo sin sus assets ni mezcles revisiones.

Para main utiliza otra base, raíz privada y URL/retorno. Utiliza el nombre real de cada base; no basta con cambiar el entorno si ambos perfiles privados siguen apuntando a la misma. La integración optativa está en [desarrollo local](desarrollo-local.md). Programa la limpieza física de caducados, copias de seguridad y una restauración de prueba antes de producción.

Para mantener dos instalaciones crea dos aplicaciones Passenger con rutas/montajes propios y copia el paquete de dev a una, el de main a otra. Cada una necesita YAML/directorio privado, base SQL y URL/retorno propios. Copiar el mismo paquete a otra ruta crea otra instalación del mismo entorno. `services.files.directory` admite `../private/${environment}/files` relativo a la raíz de cada aplicación o una ruta absoluta, según [configuración](configuracion.md); una ruta absoluta idéntica compartiría datos.

Las decisiones comunes del hosting están en `config/destinations/dinahosting.yaml` (Passenger, MySQL/MariaDB, disco, sobre y Google). Las URL/montajes de cada entorno están en `config/deployments/{dev,main}/dinahosting.yaml`; los ejemplos dev y main usan dominios distintos. Completa los valores particulares con el YAML privado. El asistente guarda exclusivamente el acceso SFTP en `deployment.dinahosting.<entorno>.sftp.uri`, con formato `sftp://usuario:contraseña@host[:puerto]/carpeta`, y la huella SSH verificada aparte; estos datos no llegan al runtime.

## Actualización y comprobación real

Actualiza el contenido de la aplicación y reinicia desde el panel de Dinahosting. Conserva el directorio privado, archivos, base de datos y variables. Publica el bundle y su frontend juntos para conservar las referencias a assets.

Utiliza la conexión SFTP del [asistente](deployment/dinahosting.md#asistente-sftp--configurar-la-instalación), que compara por SHA-256 y copia `release/node/` hacia el servidor sin borrar archivos remotos. Detén el sitio o activa mantenimiento durante la copia y reinicia solo después de completarla; el paquete incluye también `REVISION`, `ENVIRONMENT`, YAML y Swagger. El asistente verifica la copia y ejecuta smoke sobre la URL y revisión seleccionadas; Passenger, variables privadas y aceptación funcional siguen siendo tareas del usuario.

Ejecuta `npm run smoke -- https://dominio[/subcarpeta]` desde tu equipo. Después comprueba en navegador login, dato, fichero y secreto; reinicia la aplicación y verifica que el dato/fichero siguen presentes, que el logout invalida la sesión y que dev/main mantienen sus usuarios/datos separados.

El smoke compara la identidad/revisión del HTML y backend, y descarga los scripts/hojas de estilo. Para exigir una publicación concreta, añade `proyecto entorno revisión` al comando.

Registra el resultado en [estado](estado.md). El test de Passenger es una simulación, no una prueba del hosting real.
