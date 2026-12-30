# Clima Hogar (`home-climate`)

Aplicación web y servicio JSON centralizado basado en `web-template` que traslada al servidor toda la lógica climática de la aplicación `home_climate` de la pantalla Guition ESP32-S3 (`espwave`), compartiendo configuración y estado entre la web y el dispositivo.

## Arquitectura y endpoints

- **Web SPA:**
  - `/` — selector de perfil y accesos recientes.
  - `/user/[profile]` — panel completo (clima actual, ventanas, persianas, gráfica 24 h, previsión cada 2 h y ajustes en 4 pestañas).
- **Persistencia en servidor (sin base de datos ni login):**
  - `services.files.provider: local`, `services.database.provider: none`, `services.auth.provider: none`.
  - Cada perfil guarda dos ficheros atómicos en el almacén privado de ficheros:
    - `profiles/<profile>/config.json` (configuración fija).
    - `profiles/<profile>/state.json` (estado actual de la casa e histéresis).
  - Límite duro de **10 perfiles** (`profiles/_index.json`), rechazando la creación de nuevos perfiles adicionales con `403 PROFILE_LIMIT_REACHED`.
- **Zona horaria:**
  - Todos los timestamps internos y persistidos trabajan en **UTC** (segundos Unix).
  - Cada perfil parte con zona horaria **`UTC`** por defecto, editable a cualquier zona IANA válida (por ejemplo `Europe/Madrid` o `Atlantic/Canary`).
- **API bajo `/api/product`:**
  - `GET /profiles/{profile}/view` (`?refresh=1` opcional) — JSON completo de renderizado compartido entre la web y la Guition (`home_climate_web`).
  - `GET /profiles/{profile}/config` — lectura de `config.json`.
  - `PUT /profiles/{profile}/config` — creación/actualización de configuración fija.
  - `POST /profiles/{profile}/actions` — acciones (`toggle_windows`, `toggle_blinds`, `toggle_blinds_facade`, `sync_blinds`, `wake_early`, `clear_early_wake`, `reset_today_vent`, `reset_defaults`, `refresh_weather`).
  - `POST /profiles/{profile}/indoor` — telemetría interior desde dispositivo externo o entrada manual en la web (`tempC`, `humidityPct`, `co2Ppm` opcional, `source` opcional), usada en lazo cerrado mientras tenga ≤ 45 min de antigüedad.
  - `DELETE /profiles/{profile}/indoor` — borra la lectura interior guardada para volver inmediatamente al modo previsión (lazo abierto).
  - `GET /cities` — ciudades predefinidas y zonas horarias comunes.
  - `GET /geocode?q=...` — búsqueda de ciudades vía Open-Meteo Geocoding.

## Documentación adicional

- [Lógica de cálculo climático](logica-climatica.md) — funcionamiento detallado del motor de recomendaciones de ventanas y persianas (lazo abierto y lazo cerrado), sin código.
- [Plan de sensor interior ESP32](plan-sensor-esp32.md) — diseño por fases de un nodo ESP32 con temperatura, humedad y $\text{CO}_2$, con apartado específico para la placa Waveshare `ESP32-S3-ePaper-1.54`.

## Despliegue

Solo están habilitados **Local** y **Dinahosting** en la rama **`main`** (`destinations.aws.enable: false`).

1. **Verificación local:**
   ```pwsh
   npm run build
   npm run check:boundaries
   npm test
   npm run test:release
   ```
2. **Publicación (Local y Dinahosting):**
   Usa el Deploy Assistant (`node utils/deploy-assistant/server.mjs` en `http://127.0.0.1:4317`) sobre la rama `main`. En Dinahosting, sustituye los marcadores de `product/config/deployments/main/dinahosting.yaml` (URL pública, `app.homeDir` y acceso SFTP) antes de generar y subir el paquete.
