# Lógica de cálculo climático de Clima Hogar (`home-climate`)

Este documento explica de forma detallada cómo toma decisiones **Clima Hogar** sobre cuándo **abrir o cerrar ventanas y persianas** para maximizar el confort y la eficiencia energética de la vivienda, sin entrar en detalles de código.

---

## 1. Visión general: dos modos de funcionamiento

La aplicación funciona como un motor de decisión basado en física de la edificación, meteorología local y preferencias del usuario. Opera en dos regímenes según disponga o no de un sensor interior activo:

1. **Modo en lazo abierto (solo previsión meteorológica):** cuando no existe sensor interior o su última lectura tiene más de **45 minutos** de antigüedad. El sistema estima el estado térmico de la vivienda combinando la temperatura de confort elegida, el historial térmico de los últimos 7 días y la previsión cada 15 minutos.
2. **Modo en lazo cerrado (con sensor interior reciente ≤ 45 min):** cuando un dispositivo externo envía temperatura interior, humedad relativa interior y, opcionalmente, concentración de $\text{CO}_2$. El motor sustituye las estimaciones por las mediciones reales para comparar directamente interior frente a exterior (temperatura, entalpía, humedad absoluta y calidad del aire).

---

## 2. Datos de entrada

El cálculo combina cuatro bloques de información:

### 2.1. Previsión y calidad del aire (Open-Meteo)
- **Condiciones actuales y serie cada 15 minutos:** temperatura exterior, sensación térmica, humedad relativa, viento, precipitación, código meteorológico y radiación solar descompuesta en **global horizontal (GHI)**, **directa normal (DNI)** y **difusa (DHI)**.
- **Resumen diario e historial de 7 días previos:** mínimas, máximas, amanecer y atardecer. Los 7 días pasados permiten calcular la **inercia térmica** acumulada de la vivienda.
- **Calidad del aire y polen (si están activados):** índice europeo de calidad del aire (AQI), partículas PM2.5 y niveles de polen (gramíneas, olivo y abedul).

### 2.2. Características físicas de la vivienda
- **Ubicación y zona horaria:** latitud, longitud y zona IANA para calcular la posición exacta del sol en cada instante.
- **Fachadas (hasta 3 orientaciones), número de ventanas y nivel de sombra/voladizo:** permite ponderar la importancia de cada orientación (por ejemplo, 4 ventanas al NE y 1 al Sur) y distinguir si cada fachada está **despejada** (cristal a ras), tiene **retranqueo normal** (~20 cm de muro/dintel) o está **sombreada** (balcón profundo o edificio próximo).
- **Aislamiento del acristalamiento:** sencillo, doble estándar o altas prestaciones (vidrio bajo emisivo / control solar).
- **Prioridad de luz natural:** alta (prioriza iluminación natural), media o ahorro térmico (cierra antes para minimizar ganancias o pérdidas de calor).
- **Climatización en verano:** vivienda **sin A/C (confort adaptativo)** o **con aire acondicionado**.

### 2.3. Horarios, consignas y estado actual
- **Franjas de ventilación:** horario permitido de lunes a viernes y de fin de semana, objetivo diario base (5–60 min), opción de **dividir en 2 pulsos** y botón «Desperté» para adelantar puntualmente el inicio matinal.
- **Consignas:** confort invierno (18–24 °C), confort verano (20–28 °C), umbral máximo de refresco nocturno/matinal y umbrales de persianas por calor diurno, frío nocturno y frío extremo diurno.
- **Estado real registrado:** si ventanas y persianas (por fachada) están abiertas o cerradas, tiempo ventilado hoy, número de sesiones completadas y hora del último cierre.

### 2.4. Telemetría interior (opcional)
- Temperatura interior, humedad relativa interior y, opcionalmente, $\text{CO}_2$ en ppm, junto con su antigüedad.

---

## 3. Modelos físicos base

Antes de decidir sobre ventanas o persianas, el sistema calcula cuatro magnitudes físicas fundamentales:

### 3.1. Memoria térmica e inercia de la vivienda
Los edificios no se calientan ni se enfrían de forma instantánea. Con las medias diarias de los últimos **7 días**, el sistema calcula una **temperatura media exterior móvil exponencial** (siguiendo la norma **EN 16798-1**, dando mayor peso a ayer y peso decreciente a los días anteriores).

A partir de la máxima prevista hoy, la máxima de ayer y esa media móvil de 7 días, obtiene un indicador de **calor efectivo acumulado**. Gracias a ello, tras varios días de ola de calor la aplicación sabe que los muros siguen cargados de calor incluso si el día siguiente amanece más suave o justo después de medianoche.

### 3.2. Temperatura de confort estacional y adaptativa
En lugar de usar una única consigna rígida todo el año, la temperatura de confort interior de referencia transiciona suavemente entre la consigna de **invierno** y la de **verano** según la media móvil de los últimos días:
- **Con aire acondicionado:** en verano se toma como referencia la consigna estival configurada (por defecto 24 °C).
- **Sin aire acondicionado (modo pasivo):** en temporada cálida aplica la curva de **confort térmico adaptativo de EN 16798-1** (las personas toleran temperaturas algo mayores cuando llevan días aclimatadas al calor exterior), evitando avisos falsos de «hace calor» en mañanas templadas de verano y aprovechando mejor el refresco natural.

### 3.3. Psicrometría (humedad real del aire)
La humedad relativa por sí sola engaña porque depende de la temperatura (un 95 % a 5 °C contiene muy poca agua y al calentarse a 21 °C seca la casa al 33 %). Por eso el sistema convierte siempre temperatura y humedad relativa en tres magnitudes físicas reales:
- **Punto de rocío (°C):** indica a partir de qué temperatura el aire resulta bochornoso o condensa sobre superficies frías.
- **Razón de humedad (g de agua / kg de aire seco):** mide cuánta agua real contiene el aire para saber si el aire exterior seca o humedece el interior.
- **Entalpía (kJ/kg):** energía térmica total del aire (calor sensible + calor latente de la humedad). Es el criterio riguroso para saber si ventilar realmente descarga calor o mete carga latente.

### 3.4. Radiación solar sobre cada fachada vertical
Para cada instante y cada orientación configurada, el sistema calcula:
1. **Posición exacta del sol** (elevación y acimut) a partir de la hora UTC y las coordenadas.
2. **Proyección del haz directo sobre el plano vertical de la fachada**, corrigiendo dos fenómenos físicos clave:
   - **Reflexión angular del vidrio:** a ángulos muy oblicuos (como el sol casi vertical de mediodía en verano sobre una fachada Sur), el cristal refleja gran parte de la luz en lugar de transmitirla.
   - **Sombra geométrica por retranqueo o voladizo:** según el ángulo de perfil solar y el nivel de sombra configurado (`Despejada`, `Normal` o `Sombreada`), calcula qué proporción real del cristal recibe sol directo. Así, el sol alto de verano queda bloqueado por el muro o balcón mientras que el sol bajo de invierno o atardecer entra sin obstáculo.
3. **Radiación difusa del cielo y reflejada del suelo**, ajustadas según la porción de cielo visible por cada fachada.

---

## 4. Lógica de decisión de PERSIANAS

Las persianas se evalúan **de forma independiente por cada fachada** y se coordinan con el estado de las ventanas. Además incorporan **histéresis** (1 °C de margen térmico y 35 W/m² de margen solar) y un **filtro temporal de 30 minutos** en el próximo cambio previsto para evitar órdenes repetitivas cuando pasa una nube.

### 4.1. Durante la noche
1. **Calor extremo nocturno:** si la temperatura exterior alcanza el umbral de calor diurno (y no se demuestra por sensor interior que la casa esté aún más caliente por dentro), se recomienda cerrar para frenar la entrada de calor.
2. **Refresco nocturno:** si el día ha sido cálido, ayer fue caluroso o el sensor interior confirma sobrecalentamiento con el exterior más fresco que el interior, se recomienda dejar **persianas abiertas** (salvo que baje por debajo de 12 °C) para favorecer el enfriamiento radiativo y conductivo a través del vidrio y permitir el paso de aire si se abren ventanas.
3. **Conservación de calor (noches frías):** fuera de episodios cálidos, si la temperatura exterior baja del umbral nocturno de frío (ajustado por el tipo de acristalamiento) o el sensor interior indica que la casa está fría, se recomienda **cerrar todas las persianas** para añadir una capa aislante exterior y cortar la pérdida de calor hacia el cielo nocturno.

### 4.2. Durante el día
1. **Calor ambiental extremo:** si la temperatura exterior supera el umbral de calor diurno (ajustado por aislamiento y prioridad de luz), se cierran todas las persianas.
2. **Bloqueo de sol directo por fachada:** si una fachada recibe radiación directa significativa y supera el flujo solar transmitido de disparo (ajustado según el factor solar del vidrio para que vidrios sencillos cierren antes y vidrios de control solar más tarde) y la temperatura exterior supera la rampa mínima del día (que baja progresivamente cuanto más calor se espera, y baja aún más si el sensor interior detecta sobrecalentamiento real), se cierra **solo esa fachada**.
3. **Calor difuso en modo ahorro térmico:** en días muy calurosos con prioridad *Ahorro térmico*, si incluso una fachada en sombra recibe mucha radiación difusa y reflejada, también se recomienda cerrarla.
4. **Aprovechamiento solar pasivo:** únicamente en **días que no son cálidos** y cuando la casa no está sobrecalentada, si una fachada recibe radiación suficiente como para superar holgadamente las pérdidas térmicas del vidrio, se recomienda mantenerla abierta (*«Aprovechar sol»*).
5. **Balance energético en frío extremo diurno:** cuando hace mucho frío exterior (por debajo del umbral diurno de frío), el sistema calcula para cada fachada la **irradiancia de equilibrio**: el nivel mínimo de luz solar a partir del cual el calor solar que entra a través del cristal (descontando el área opaca del marco y la menor transmisión de luz difusa) compensa el calor que se escapa por conducción y radiación hacia el cielo frío.
   - Si la radiación en esa fachada es **menor** que el equilibrio → recomienda **cerrar esa fachada por frío extremo**.
   - Si es **mayor** → recomienda mantenerla **abierta por ganancia solar**.
6. **Coordinación con ventilación activa en frío:** si las ventanas están abiertas ventilando y las persianas solo estaban cerradas para retener calor (frío), la recomendación pasa temporalmente a **abiertas (*«Ventilando»*)** para que la persiana bajada no estrangule la renovación de aire.

---

## 5. Lógica de decisión de VENTANAS

La lógica de ventanas combina planificación del mejor tramo del día, ventilación de choque, división en pulsos, refresco natural y reglas en lazo cerrado con el sensor interior.

### 5.1. Duración óptima y estrategia en 2 pulsos
- **Ventilación de choque (*Stoßlüften*):** en días fríos o tramos fríos la diferencia térmica impulsa un intercambio de aire mucho más rápido; la duración por pulso se reduce progresivamente hasta **8 minutos** para renovar el aire sin enfriar paredes ni mobiliario. En olas de calor donde incluso el mejor tramo es muy caliente se reduce a **10 minutos**. Si además sopla viento moderado (≥ 15 km/h) con gran diferencia térmica, se recorta ligeramente (hasta 6–8 min) porque el viento acelera la renovación.
- **División en 2 pulsos (mañana + tarde):** salvo en olas de calor extremas o si el usuario lo desactiva, la ventilación diaria se reparte en **dos sesiones separadas al menos 4 horas** (por ejemplo, `2 × 15 min` en clima templado o `2 × 8 min` en invierno frío). Esto mejora notablemente la calidad del aire y evita la acumulación prolongada de humedad y $\text{CO}_2$ con menor pérdida térmica por sesión.

### 5.2. Selección del mejor tramo del día
El motor evalúa todos los bloques posibles dentro del horario configurado y les asigna una puntuación de penalización combinando:
- **Coste térmico:** en días templados o fríos busca acercarse a la temperatura de confort; en días calurosos baja la temperatura objetivo para buscar el tramo más fresco disponible y aplica una **preferencia matinal** (antes de las 11:30) para purgar el aire nocturno y preenfriar la masa térmica antes del pico solar.
- **Lluvia y viento:** penaliza suavemente llovizna o viento moderado y penaliza fuertemente tormenta, lluvia intensa o rachas urgentes según la sensibilidad elegida.
- **Bochorno (psicrometría):** penaliza tramos con punto de rocío elevado (> 17,5 °C, y especialmente ≥ 20 °C), sin castigar aire frío con humedad relativa alta (niebla invernal seca al calentarse).
- **Salud (AQI y polen):** aplica penalizaciones fuertes ante aire malo/muy malo (AQI ≥ 60 / ≥ 80) o polen alto (≥ 50 / ≥ 100).
- **Coordinación con persianas:** penaliza ventilar en horas en las que las persianas deben estar cerradas por sol directo.

### 5.3. Refresco natural (*free-cooling*) nocturno y matinal
Cuando la vivienda acumula calor (día cálido o inercia de días previos calurosos) y el refresco está activado:
- **Sin sensor interior:** se activa de noche y **se mantiene activo tras el amanecer hasta las 10:00** (cuando suele darse la mínima diaria), siempre que la temperatura exterior esté entre 16 °C y el techo configurado (más estricto en modo A/C, más flexible en modo pasivo durante olas de calor), el aire no sea bochornoso (control por punto de rocío y entalpía) y no haya lluvia, viento fuerte, mal aire ni polen alto.
- **Con sensor interior reciente:** verifica que la casa realmente necesite enfriarse ($T_{\text{in}}$ por encima del umbral y no ya fresca), que el exterior esté al menos **1,5 °C más frío que el interior** (1,0 °C si ya están abiertas) y que la **entalpía exterior no empeore el calor latente interior**. Si la casa está muy sobrecalentada incluso de día y fuera está claramente más fresco y seco, permite refrescar de inmediato.
- Durante las horas de sueño nocturno configuradas, nunca despierta ni lanza alerta de abrir si las ventanas están cerradas; si ya se dejaron abiertas, las mantiene como *«Refresco»* mientras sea beneficioso.

### 5.4. Seguridad y prevención de bucles abrir/cerrar
- **Cierre inmediato con ventanas abiertas:** salta ante lluvia intensa, viento fuerte, calidad del aire muy mala (AQI ≥ 80 tras 8 min), finalización del pulso actual (si el exterior no es confortable) o choque térmico extremo (≤ 4 °C o ≥ umbral de calor diurno).
- **Sin bucles (*ping-pong*):** una vez completada una ventilación corta de choque en frío extremo, ola de calor o día completo con AQI ≥ 80 sin tramos limpios posteriores, el sistema marca el día como suficiente en lugar de volver a pedir abrir inmediatamente.

### 5.5. Reglas adicionales en lazo cerrado (con sensor interior ≤ 45 min)
Cuando hay lecturas interiores frescas, el motor añade cuatro decisiones prioritarias sobre las ventanas:
1. **Demanda urgente por $\text{CO}_2$ (si hay sensor de $\text{CO}_2$):**
   - Si el $\text{CO}_2 \ge 1200\text{ ppm}$ (fuera de horario de sueño y con tiempo seguro), recomienda **abrir de inmediato** aunque el objetivo horario ya se haya cumplido.
   - Con ventanas abiertas, si el $\text{CO}_2$ sigue $\ge 1000\text{ ppm}$, mantiene la recomendación de seguir ventilando (con un límite máximo de seguridad de 15 min si hace frío o calor extremos).
2. **Cierre temprano por $\text{CO}_2$ limpio:** con ventanas abiertas y clima exterior no confortable, si ya han pasado al menos 5 minutos, la humedad interior está controlada (< 65 %) y el $\text{CO}_2$ ha bajado a $\le 700\text{ ppm}$, ordena **cerrar antes de agotar el temporizador**, ahorrando energía de calefacción o refrigeración.
3. **Omisión cuando la casa ya está limpia:** si el $\text{CO}_2 < 650\text{ ppm}$ y la humedad interior < 60 % pero fuera hace frío o calor, evita insistir en abrir ventanas innecesariamente (*«Aire OK»*).
4. **Control de humedad interior:**
   - Si la humedad interior alcanza $\ge 68\%$ y el aire exterior tiene menos agua absoluta ($\ge 1{,}2\text{ g/kg}$ menos), recomienda **abrir para secar** y prevenir condensación y moho.
   - Si la humedad interior ya es alta ($\ge 62\%$) y el aire exterior contiene más agua absoluta que el interior, evita recomendar dejar las ventanas abiertas tras terminar la ventilación.
