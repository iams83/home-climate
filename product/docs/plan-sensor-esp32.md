# Plan de implementación: sensor interior ESP32 (`T`, `HR` y `CO₂`) para Clima Hogar

Este documento define la arquitectura y el plan por fases para implementar un dispositivo sensor basado en **ESP32** capaz de medir **temperatura, humedad relativa y $\text{CO}_2$** y alimentar en lazo cerrado a **Clima Hogar (`home-climate`)**, incluyendo un apartado específico para la placa **Waveshare ESP32-S3-ePaper-1.54**.

---

## 1. Contrato de integración con el servidor

El servidor de **Clima Hogar** ya expone el endpoint de telemetría interior:

- **Método y ruta:** `POST /api/product/profiles/{profile}/indoor`
- **Cabeceras obligatorias:**
  - `Accept: application/json` *(imprescindible en Dinahosting para evitar rechazo `406 Not Acceptable` del WAF/Apache)*
  - `Content-Type: application/json`
- **Cuerpo JSON:**
  - `tempC` *(obligatorio, número en °C, rango -20 a 60)*
  - `humidityPct` *(obligatorio, número en %, rango 0 a 100)*
  - `co2Ppm` *(opcional, número en ppm, rango 300 a 10000; omitir o enviar `null` si el dispositivo no tiene sensor de $\text{CO}_2$)*
  - `source` *(opcional, etiqueta corta de estancia de hasta 32 caracteres, p. ej. `"salon"`)*
- **Respuesta:** devuelve el JSON completo de vista (`RenderView`), lo que permite a un sensor con pantalla mostrar el estado actualizado de ventanas, persianas y exterior **en una sola conexión HTTPS**, sin una segunda petición.
- **Ventana de validez:** el servidor considera la lectura **fresca durante 45 minutos** para los cálculos físicos. Por tanto, el periodo de envío recomendado es de **5 a 15 minutos** (ofreciendo margen para 2–3 fallos puntuales de Wi-Fi sin perder el lazo cerrado).

---

## 2. Arquitectura general para un ESP32 con `T + HR + CO₂`

### 2.1. Selección de sensores recomendados (bus I²C)
Para maximizar precisión y fiabilidad en climatización doméstica:

| Sensor | Magnitudes | Precisión típica | Consumo y notas clave |
| :--- | :--- | :--- | :--- |
| **Sensirion SCD41** *(recomendado)* | $\text{CO}_2$ (fotoacústico NDIR real) + `T` + `HR` | $\pm 40\text{ ppm} + 5\%$, $\pm 0{,}8\text{ °C}$ | Soporta modo **single-shot** (ideal para *deep sleep* a batería) y calibración automática ASC (requiere ver aire fresco ~400 ppm una vez por semana). |
| **Sensirion SHT40 / SHT45** o **SHTC3** | `T` + `HR` | $\pm 0{,}1\text{–}0{,}2\text{ °C}$, $\pm 1\text{–}2\%\text{ HR}$ | Muy bajo consumo (~µA en *sleep*), respuesta rápida y mínima deriva. Si convive con un SCD41, usar el SHT4x/SHTC3 para `T/HR` (más preciso y menos afectado por el pulso térmico del emisor de $\text{CO}_2$) y el SCD41 para $\text{CO}_2$. |

> **Nota importante sobre sensores de «$\text{CO}_2$ equivalente» (eCO₂ / VOC):** evitar sensores tipo CCS811, SGP30 o ENS160 para esta aplicación; estiman $\text{CO}_2$ a partir de compuestos volátiles (perfumes, cocina, alcohol) y dispararían falsas alertas de ventilación. Usar siempre un sensor de $\text{CO}_2$ real (fotoacústico como **SCD40/SCD41** o NDIR como **MH-Z19C / Senseair S8**).

### 2.2. Mitigación del autocalentamiento (*self-heating*)
El mayor error práctico en nodos ESP32 de clima no está en el sensor, sino en el calor generado por el propio microcontrolador, el regulador de tensión, la radio Wi-Fi y la carga de la batería:
- **Diseño mecánico:** alejar el sensor de `T/HR` del ESP32 y del regulador (idealmente en una esquina ventilada de la carcasa o con ranuras térmicas en la PCB, evitando cajas cerradas estancas).
- **Secuencia de lectura en batería (*deep sleep*):** leer `T/HR` **nada más despertar y antes de encender el Wi-Fi**, cuando la placa lleva minutos fría a temperatura ambiente.
- **Compensación en alimentación USB continua:** si el dispositivo está siempre conectado a corriente, incorporar un parámetro `tempOffsetC` configurable (obtenido comparando 24 h con un termómetro de referencia) y recalcular la humedad relativa corregida manteniendo constante la presión parcial de vapor de agua (no basta con restar grados a `T` sin corregir `HR`).
- **Compensación de presión atmosférica para $\text{CO}_2$:** en ciudades de altitud media (p. ej. Madrid/Coslada a ~650 m, ~940 hPa), informar la presión aproximada o altitud al SCD41 evita una subestimación sistemática de ~6–8 % en la lectura de $\text{CO}_2$.

### 2.3. Ciclo operativo y bajo consumo
1. **Despertar** cada **10 minutos** (por temporizador interno o interrupción de botón para lectura forzada).
2. **Adquisición con radio apagada:**
   - Leer `T` y `HR` inmediatamente.
   - Si hay **SCD41** en batería: disparar medición *single-shot* (~5 s de espera en *light sleep* o bajo consumo, descartando la primera lectura tras arranque en frío) y volver el sensor a reposo. En alimentación USB, lectura periódica cada 5 s promediando el último minuto.
   - Leer voltaje de batería por ADC (si aplica).
3. **Conexión rápida Wi-Fi + envío HTTPS:**
   - Guardar en memoria RTC (`RTC_DATA_ATTR`) el canal Wi-Fi y BSSID del punto de acceso para reconectar en < 1 segundo en lugar de escanear todos los canales.
   - Enviar `POST /profiles/{profile}/indoor` con TLS verificado mediante el *root CA bundle* de ESP-IDF y las cabeceras `Accept: application/json` y `Content-Type: application/json`.
   - Reintento acotado (máximo 1 reintento rápido ante error transitorio; si falla la Wi-Fi o el servidor, volver a dormir para no drenar la batería en bucle).
4. **Actualización local (si tiene pantalla o LED)** usando la respuesta del mismo `POST`.
5. **Dormir** apagando periféricos conmutados, Wi-Fi y sensores en modo *sleep*.

### 2.4. Configuración y mantenimiento sin recompilar
- **Portal cautivo bajo demanda** (al mantener pulsado el botón `BOOT` al encender o si no hay credenciales guardadas): permite configurar desde el móvil en memoria no volátil (`NVS`):
  - Red Wi-Fi (SSID y contraseña).
  - URL base de la API y nombre de perfil (`profile`).
  - Etiqueta de estancia (`source`, p. ej. `salon`, `dormitorio`).
  - Intervalo de envío (5, 10 o 15 min).
  - Offset de calibración térmica (`tempOffsetC`) y altitud/presión (si lleva $\text{CO}_2$).
- **Gestión de sensores múltiples (futuro):** el backend actual guarda la última lectura por perfil; si se instalan dos sensores, el último en reportar prevalece (con su etiqueta `source`). Si en el futuro se desean varias habitaciones simultáneas con promedio o peor caso, bastará con extender `state.indoor` a un mapa por `source` sin cambiar el formato del `POST`.

### 2.5. Validación y calibración
- **Validación de precisión:** 24 horas en paralelo con un termohigrómetro fiable (y, si aplica, exposición de 15 min a aire exterior para confirmar referencia de $\text{CO}_2$ en ~410–430 ppm).
- **Validación energética:** medir consumo en reposo y duración real de un ciclo activo; verificar autonomía prevista.
- **Validación de integración:** comprobar que en la web aparece la tarjeta **Interior** con `Activo en cálculos` y antigüedad `≤ 15 min`, y que la **Guition** alterna Exterior ↔ Interior cada 6 s.

---

## 3. Apartado específico: Waveshare `ESP32-S3-ePaper-1.54`

Esta placa (ESP32-S3 con pantalla de tinta electrónica de 1,54" 200×200, orientada a Xiaozhi AI) es especialmente adecuada como **nodo sensor interior + mini-pantalla de sobremesa/mesilla**, con particularidades propias que conviene contemplar desde el diseño inicial.

### 3.1. Qué hardware aporta y qué se desactiva
- **Incluido y aprovechado:**
  - **SHTC3** integrado en el bus I²C compartido → mide `tempC` y `humidityPct` con buena precisión ($\pm 0{,}2\text{ °C}$ / $\pm 2\%\text{ HR}$).
  - **Pantalla e-Paper 1,54" (200×200 px)** por SPI → consumo nulo en imagen fija, excelente legibilidad sin retroiluminación nocturna.
  - **RTC PCF85063** en I²C → reloj preciso y opción de despertador por alarma de bajo consumo.
  - **Gestión de batería LiPo** con divisor de tensión en ADC (`BAT_ADC`) y control de encendido (`PWR_HOLD`).
  - **Botón físico `BOOT`** → lectura inmediata manual o acceso al portal de configuración.
- **Incluido que debe mantenerse APAGADO:**
  - **Codec de audio ES8311, micrófono y altavoz (`AUDIO_PWR`):** mantener desenergizados para ahorrar energía y evitar calentamiento innecesario de la PCB.
  - **Ranura MicroSD y BLE:** inactivos durante la operación normal.

### 3.2. Impacto concreto de NO tener sensor de $\text{CO}_2$
Al enviar únicamente `tempC` y `humidityPct` (sin `co2Ppm`), la placa desbloquea aproximadamente el **80–85 % del beneficio energético y de confort** del lazo cerrado:
- **Activa al 100 %:** refresco nocturno/matinal por $T_{\text{in}}$ y entalpía reales, secado por humedad interior $\ge 68\%$, protección frente a humedecimiento exterior, balance invernal $I_{\text{eq}}$ con $T_{\text{in}}$ real y sombreado anticipado cuando la estancia se sobrecalienta.
- **Se mantiene en modo programado (no por demanda):** la renovación de aire sigue gobernada por la estrategia en **2 pulsos** (sin disparo urgente por $\ge 1200\text{ ppm}$, sin cierre temprano a los 5 min por $\le 700\text{ ppm}$ y sin omisión automática cuando la casa está vacía).
- **Ampliación futura sencilla:** si más adelante se desea añadir $\text{CO}_2$, basta con conectar un módulo **Sensirion SCD41** al mismo bus I²C y añadir `co2Ppm` al JSON; el servidor, la web y la Guition ya lo procesan y muestran automáticamente.

### 3.3. Particularidades críticas de alimentación y pantalla en esta placa
1. **Control de pines de potencia antes de dormir:**
   - **Alimentación de e-Paper (`EPD_PWR`, activo en nivel bajo):** encender únicamente cuando realmente haya que redibujar; poner el controlador e-Paper en hibernación y cortar `EPD_PWR` antes del *deep sleep*.
   - **Retención de alimentación principal (`PWR_HOLD`):** en alimentación con batería, verificar en la revisión concreta de la placa (V1 `ESP32-S3FH4R2` vs V2 `ESP32-S3-PICO-1-N8R8`) cómo mantener el rail activo durante el *deep sleep* (retención de GPIO o despertar mediante el RTC PCF85063) para que la placa no se apague por completo al dormir.
   - **Reposo del bus I²C:** poner el SHTC3 en modo *sleep* tras cada lectura para evitar fugas de corriente.
2. **Estrategia de refresco de la e-Paper (200×200):**
   - **Refresco condicional:** tras recibir la respuesta del `POST`, solo encender y redibujar la pantalla si cambió algún valor visible ($|\Delta T_{\text{in}}| \ge 0{,}2\text{ °C}$, $|\Delta \text{HR}| \ge 2\%$, cambió la acción/titular de ventanas o persianas, o ha pasado 1 hora).
   - **Refresco parcial vs completo:** usar refresco parcial en actualizaciones normales (rápido y sin parpadeo) y un refresco completo cada 6–8 ciclos para eliminar *ghosting* y preservar el panel.
   - **Variante de panel:** verificar físicamente si la unidad comprada es **monocromo B/N** (controlador tipo SSD1681 / GDEY0154D67, refresco rápido ~0,5–2 s) o **4 colores `1.54G`** (refresco completo más lento ~12–15 s, donde conviene espaciar refrescos a cada 15 min y solo ante cambios relevantes).
3. **Aprovechamiento del display 200×200:**
   - **Franja superior:** hora del servidor, nombre de la estancia (`source`) y porcentaje de batería.
   - **Zona central:** temperatura interior en tipografía grande, humedad relativa interior y temperatura/humedad exterior compactas (obtenidas de la respuesta del propio `POST`).
   - **Zona inferior (dos bloques):** resumen de **Ventanas** y **Persianas**, invirtiendo a fondo negro con texto blanco cuando el servidor devuelva tono de aviso (`warn` / `alert`) para llamar la atención a simple vista.

### 3.4. Fases de ejecución dentro de `espwave`
1. **Fase 0 — Inspección física inicial:** confirmar revisión de placa (V1/V2), variante de panel (B/N vs 4 colores `1.54G`), pinout exacto de I²C/SPI/`PWR_HOLD`/`EPD_PWR` en el esquemático del fabricante y modo de alimentación definitivo (batería vs USB).
2. **Fase 1 — Alta de hardware y prueba mínima:** crear la carpeta de dispositivo `waveshare_esp32s3_epaper_154` con su manifiesto `hardware.yaml` compartido en `espwave` y un programa de diagnóstico que verifique escaneo I²C (SHTC3 y PCF85063), lectura de batería y dibujo básico en la e-Paper.
3. **Fase 2 — Firmware `home_climate_sensor`:** implementar lectura SHTC3 previa al Wi-Fi, cliente HTTPS `POST /indoor` con `Accept: application/json`, render 200×200 desde la respuesta del `POST`, portal cautivo bajo botón `BOOT` y ciclo de *deep sleep* con caché BSSID.
4. **Fase 3 — Ajuste fino en campo:** verificar consumo en *deep sleep*, calibrar `tempOffsetC` durante 24 h (especialmente si va conectado por USB) y confirmar la visualización sincronizada en la web, la Guition y la propia pantalla e-Paper.
