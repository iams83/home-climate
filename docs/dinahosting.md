# Dinahosting

Destino Node/Passenger con Google directo, MySQL/MariaDB, disco y secretos cifrados; no necesita cuenta AWS. Para ejecutarlo, sigue el [checklist](deployment/dinahosting.md). El contrato común está en [configuración](configuracion.md) y la evidencia/pendientes en [estado](estado.md).

## Requisitos

Node **>= 22.16**, HTTPS, SFTP con huella SSH verificada y una base InnoDB propia por entorno. La cuenta utilizada tiene Node 22.23 según el usuario. Confirma permisos SQL y conectividad/TLS siguiendo [operación MySQL/MariaDB](desarrollo-local.md#mysql-y-mariadb-desde-local).

Dev/main necesitan aplicaciones Passenger, bases y directorios de datos distintos. El entorno se guarda al compilar: rama `main` → main; cualquier otra rama con nombre → dev. Copiar el paquete a otra carpeta no cambia su entorno.

## Configuración de la instalación

Las decisiones comunes viven en [el destino](../config/destinations/dinahosting.yaml). URL, acceso SFTP y particularidades del servidor pertenecen a `config/deployments/<entorno>/dinahosting.yaml` o al YAML privado explícito. El build no lee esas capas.

- `app.publicUrl`: URL canónica, incluida la subcarpeta. Google debe autorizar su retorno `<publicUrl>/api/auth/callback`.
- `app.homeDir`: directorio absoluto visto por Passenger, equivalente a la carpeta de `deployment.url` vista por SFTP. Pueden diferir por chroot. Solo se declara en Montaje/YAML privado.
- Las rutas relativas de disco, NeDB y secretos parten de `app.homeDir`; las capas YAML siguen partiendo del proyecto. Disco utiliza `.local/files` inicialmente.
- `app.basePath`, `app.origin`, `app.apiBase` y `services.secrets.file` son calculados y de solo lectura. Declararlos en una capa editable falla.
- Cada generación asigna `deployment.id` y calcula `services.secrets.file` como `.local/runtime/<UUID>/secrets.enc.json`. No admite rutas absolutas ni salidas de `app.homeDir`.

Ejemplo de montaje:

```yaml
app:
  publicUrl: https://example.com/demo
  homeDir: /home/USUARIO/www/aplicacion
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

La API será `/demo/api`, Swagger `/demo/api/docs`. El servidor adapta la base de assets del frontend al montaje, incluidas rutas SPA anidadas. Los snapshots antiguos sin `app.homeDir` deben regenerarse.

### Montajes preparados

| Entorno | URL pública                             | Carpeta SFTP y homeDir previstos        |
| ------- | --------------------------------------- | --------------------------------------- |
| dev     | https://lavandadev.com/web-template-dev | `/home/lavandadev/www/web-template-dev` |
| main    | https://lavandadev.com/web-template     | `/home/lavandadev/www/web-template`     |

Confirma las rutas con las aplicaciones del panel y registra ambos retornos Google. Las referencias preparadas utilizan estos nombres, con `<entorno>` sustituido por dev/main:

| Nombre                                      | Contenido                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `dinahosting.<entorno>.google.clientSecret` | Secreto del cliente Google configurado.                                   |
| `dinahosting.<entorno>.mysql.connection`    | URI MySQL/MariaDB con credenciales codificadas como componentes URL.      |
| `dinahosting.<entorno>.mysql.database`      | Base asignada al entorno; debe coincidir con la URI si esta incluye base. |
| `dinahosting.<entorno>.demo.signingKey`     | Valor aleatorio para HMAC.                                                |
| `dinahosting.<entorno>.sftp.user`           | Usuario SFTP, codificado como componente URL si es necesario.             |
| `dinahosting.<entorno>.sftp.password`       | Contraseña SFTP.                                                          |

Ambos montajes referencian además `dinahosting.sftp.fingerprint`: huella SSH verificada de lavandadev.com con formato `SHA256:…`. Son trece nombres, sin valores creados automáticamente. El almacén real no se ha consultado. Cada sobre del servidor incluye solo las cuatro entradas de Google/SQL/HMAC de su entorno; el acceso SFTP queda fuera.

## Crear y publicar el paquete

El launcher construye y prueba `release/node/`, compara hashes, publica su contenido y la generación preparada, y configura Passenger. El bundle incluye dependencias JavaScript, frontend, Swagger y capas públicas; no requiere `npm install` en el hosting. Usa `start.cjs` como entrada. `ENVIRONMENT` y `REVISION` conservan la identidad compilada; no fijes variables que la contradigan.

`runtime.yaml` contiene el resultado efectivo con referencias a secretos, sin infraestructura ni acceso de publicación. `secrets.enc.json` contiene únicamente sus dependencias cifradas. Cada generación tiene una contraseña independiente guardada cifrada en el almacén unificado. El [launcher](../utils/deploy-assistant/README.md#secretos-del-runtime) describe preparación e invalidación.

Después de **Subir el paquete por SFTP**, **Configurar Passenger automáticamente** verifica snapshot/sobre remotos y actualiza un bloque gestionado del `.htaccess` de la aplicación. Configura:

```text
WEB_TEMPLATE_DESTINATION=dinahosting
WEB_TEMPLATE_RUNTIME_CONFIG=/RUTA_APP/.local/runtime/UUID/runtime.yaml
WEB_TEMPLATE_SECRETS_KEY_FILE=/RUTA_APP/.local/runtime/UUID/passenger-key.json
```

Las rutas son las vistas por Passenger bajo `app.homeDir`. El navegador entrega transitoriamente al launcher solo la contraseña de esa generación; la contraseña maestra permanece en el navegador. El launcher escribe `passenger-key.json` con `{keyEnv,password}` y permisos **0600**, sin descifrar el sobre ni conservar la clave en estado, logs o archivos locales. `start.cjs` la entrega en memoria al mismo proveedor file usado al arrancar y durante Google/SQL/HMAC; no la añade a `process.env`.

Los `.htaccess` tienen **0644** para que Apache los lea y no contienen contraseñas. `.local/.htaccess` utiliza `Require all denied`. Snapshot, sobre y clave conservan **0600**; Node debe poder leerlos. El paso preserva directivas existentes, rechaza enlaces/conflictos, reemplaza atómicamente y verifica contenido/permisos. Un fallo bloquea el reinicio. La cuenta debe admitir [SetEnv](https://httpd.apache.org/docs/2.4/mod/mod_env.html#setenv) y la protección de `.local`; si los rechaza, consultar soporte. No se genera `PassengerFriendlyErrorPages` porque el hosting lo rechaza en `.htaccess`.

**Reiniciar Passenger** es manual desde **Servidor → Otras aplicaciones**. La primera instalación también requiere configurar raíz, Node y entrada en el panel. Tras reiniciar, comprobar que Apache transmite las variables y no expone archivos privados. Passenger utiliza su socket especial `passenger`; host/puerto solo se usan al ejecutar el bundle con Node ordinario. No hay carga automática de `.env`.

La copia del paquete no es atómica y no borra archivos remotos adicionales: mantener el sitio detenido o en mantenimiento durante la publicación. Las generaciones y los datos anteriores se conservan. **Test** verifica la publicación existente, sin generar runtime, subir, configurar ni reiniciar.

## Diagnóstico

Si falla el arranque, `start.cjs` informa una categoría fija de configuración, clave, secretos o escucha y termina con código 1 bajo Passenger. No imprime mensajes originales ni valores privados. El aviso `padLevels` no identifica por sí solo la causa.

### Login antes de llegar a Google

`PROVIDER_UNAVAILABLE` puede ocurrir al preparar OIDC o al guardar el estado OAuth en SQL. La API mantiene ese error genérico; Passenger registra una línea privada `[auth/login]`:

| Fase                             | Comprobación                                                               |
| -------------------------------- | -------------------------------------------------------------------------- |
| `AUTH_CLIENT_NOT_CONFIGURED`     | Completar clientId público.                                                |
| `AUTH_SECRET_UNAVAILABLE`        | Referencia Google, subconjunto cifrado, clave y permisos de la generación. |
| `AUTH_DISCOVERY_UNAVAILABLE`     | HTTPS saliente a accounts.google.com; revisar DNS, conexión y certificado. |
| `AUTH_AUTHORIZATION_UNAVAILABLE` | Construcción de la URL de autorización.                                    |
| `AUTH_STATE_STORAGE_UNAVAILABLE` | Acceso SQL y permisos de creación/escritura de records.                    |

Solo se añaden códigos de una lista cerrada, como `ENOTFOUND`, `ECONNREFUSED` o `ER_ACCESS_DENIED_ERROR`. Comparte únicamente esa línea, nunca el log completo ni secretos. Un secreto Google incorrecto suele fallar después del retorno; no explica por sí solo un fallo previo a la redirección. Tras cambiar configuración o secretos, generar y publicar otro runtime antes de reiniciar.

## Actualización y comprobación real

Seguir el [checklist de publicación](deployment/dinahosting.md#primera-publicación-y-cada-actualización). Smoke valida identidad/assets y el launcher comprueba que fuentes, snapshot, sobre y clave responden 403/404 sin leer sus cuerpos. Esto no acredita Google, SQL ni operaciones privadas.

Completar login, nota, fichero y HMAC, reiniciar y comprobar persistencia, logout/nuevo login y aislamiento dev/main. Registrar evidencia en [estado](estado.md).

Para recuperar, restaurar juntos paquete, snapshot y clave de la generación anterior y ejecutar smoke con su revisión. El launcher publica desde el checkout actual; restaurar una copia anterior requiere un cliente SFTP externo. No hay limpieza automática de generaciones ni migración de datos entre proveedores.
