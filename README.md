# Home Climate (`home-climate`)

Asistente doméstico de confort climático que centraliza en un backend Node/TypeScript la lógica de **ventilación (ventanas)**, **protección térmica/solar (persianas)**, **gráfica diaria 24 h** y **previsión cada 2 horas**, compartiendo un único JSON de renderizado entre la **web multiperfil** (`/user/[profile]`) y una **pantalla táctil ESP32-S3 Guition** (`home_climate_web`).

Construido como fork de producto sobre [`web-template`](docs/forks.md) con despliegue en **Local** y **Dinahosting** (rama `main`, sin base de datos, sin login y sin AWS).

## Características principales

- **Un solo cerebro en el servidor:** el backend consulta Open-Meteo (meteorología y calidad del aire/polen), calcula las recomendaciones y devuelve la vista lista para pintar tanto en el navegador como en el cliente ligero de la Guition.
- **Perfiles por URL (`/user/[profile]`):** cada usuario accede directamente a su perfil y lo configura desde la web. Se aplica un **límite máximo de 10 perfiles** (`403 PROFILE_LIMIT_REACHED`) para evitar creación masiva no deseada.
- **Almacenamiento en dos ficheros por perfil:** persistencia atómica en disco privado (`services.files.provider: local`):
  - `profiles/<profile>/config.json`: ubicación, fachadas/orientaciones, zona horaria, horarios de sueño/vigilia y umbrales térmicos.
  - `profiles/<profile>/state.json`: estado actual de ventanas y persianas, progreso de ventilación diaria, histéresis y despertar temprano.
- **UTC por defecto y zona horaria editable:** todos los timestamps internos se guardan en UTC; cada perfil empieza en `UTC` y admite cualquier zona IANA válida (por ejemplo `Europe/Madrid` o `Atlantic/Canary`).
- **Recomendaciones inteligentes:**
  - **Ventanas:** duración de ventilación adaptada a la temperatura del día (desde **8 minutos** en días fríos de invierno hasta 30 minutos en días templados), evitando ventanas con mala calidad del aire o lluvia/calor extremo.
  - **Persianas:** cierre por calor/radiación según las fachadas configuradas o por frío nocturno, con aviso visual (verde cuando coincide con el estado deseado, naranja cuando requiere acción).
  - **Gráfica 24 h (`00h`–`24h`):** escala ajustada a mínima–máxima del día, franja rayada hasta la hora actual y bandas de ventilación y cierre de persianas por calor o frío.

## Interfaz web

- `/` — selector de perfil y accesos recientes.
- `/user/[profile]` — panel principal:
  - Cabecera con ciudad, fecha/hora, estado de sincronización y accesos rápidos (**Servidor**, **Ajustes** y **Actualizar**).
  - Panel de meteorología actual y gráfica 24 h (hacer clic en cualquiera de los dos abre la **Previsión** cada 2 h).
  - Tarjetas de **Ventanas** y **Persianas** con acción directa (`Abrir`/`Cerrar ventanas`, `Abrir`/`Cerrar persianas`).
  - Ajustes en 4 pestañas: **Lugar**, **Casa**, **Clima** y **Horarios**.

## API del producto (`/api/product`)

Todos los endpoints del producto están documentados en OpenAPI/Swagger (`/api/docs`):

| Método y ruta | Descripción |
| --- | --- |
| `GET /api/product/profiles/{profile}/view` | JSON completo de renderizado compartido entre la web y la Guition (`?refresh=1` fuerza refresco meteorológico). |
| `GET /api/product/profiles/{profile}/config` | Obtiene la configuración fija (`config.json`) del perfil o los valores por defecto si aún no existe. |
| `PUT /api/product/profiles/{profile}/config` | Crea (respetando el límite de 10 perfiles) o actualiza `config.json` y devuelve la vista actualizada. |
| `POST /api/product/profiles/{profile}/actions` | Ejecuta una acción sobre `state.json` (`toggle_windows`, `toggle_blinds`, `wake_early`, `clear_early_wake`, `reset_today_vent`, `reset_defaults`, `refresh_weather`). |
| `GET /api/product/cities` | Lista de ciudades predefinidas y zonas horarias comunes. |
| `GET /api/product/geocode?q=...` | Búsqueda de localidades mediante Open-Meteo Geocoding. |

## Desarrollo local y pruebas

Requisitos: **Node.js >= 22.16**.

```sh
npm ci
npm run build
npm run check:boundaries
npm test
npm run test:release
```

Para arrancar y gestionar los despliegues en **Local** (incluido acceso LAN para móvil/Guition) o **Dinahosting**, utiliza el **Deploy Assistant** incluido:

```sh
npm ci --prefix utils/deploy-assistant
node utils/deploy-assistant/server.mjs
```

Abre `http://127.0.0.1:4317`, desbloquea el almacén de secretos (solo en RAM, TTL 4 h) y ejecuta el plan sobre la rama `main`.

## Arquitectura y documentación

- [Documentación del producto](product/docs/README.md)
- [Arquitectura de la plantilla](docs/arquitectura.md)
- [Desarrollo local y acceso LAN](docs/desarrollo-local.md)
- [Despliegue en Dinahosting](docs/dinahosting.md)
- [Guía de Deploy Assistant CLI](utils/deploy-assistant/CLI.md)

## Licencia

Distribuido bajo licencia **Apache 2.0**. Consulta el archivo [LICENSE](LICENSE) para más detalles.
