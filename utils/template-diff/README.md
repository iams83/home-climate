# Comparador de infraestructura (`template-diff`)

Utilidad sin dependencias externas (`node >= 22.16`) para comparar el núcleo y la infraestructura entre dos carpetas que compartan el sistema `web-template` (por ejemplo, `web-template` y un fork, o dos forks entre sí).

Está pensada para que agentes y desarrolladores comprueben rápidamente si la infraestructura está sincronizada antes o después de llevar mejoras al núcleo o actualizar un fork.

## Uso rápido para agentes

Desde la raíz del repositorio:

```sh
# Comparar la carpeta actual (A) con otra instalación (B) en JSON:
npm --silent run template:diff -- /ruta/a/otro-proyecto --json

# Comparar dos carpetas explícitas (A y B):
npm --silent run template:diff -- /ruta/a/web-template /ruta/a/mi-fork --json

# Mostrar resumen legible + diff unificado de los ficheros modificados:
npm --silent run template:diff -- /ruta/a/web-template /ruta/a/mi-fork --patch

# Limitar la comparación a áreas concretas:
npm --silent run template:diff -- /ruta/a/web-template /ruta/a/mi-fork --only utils,tests,apps --json
```

También puede ejecutarse directamente con `node utils/template-diff/compare.mjs ...`.

## Qué compara y qué excluye

| Ámbito | Comportamiento |
| --- | --- |
| **Áreas de núcleo por defecto** | `apps/`, `packages/`, `modules/`, `infra/`, `scripts/`, `docker/`, `utils/`, `tests/`, `scaffolds/`, `docs/` y los ficheros raíz `AGENTS.md`, `package.json`, `start.cjs`, `.prettierignore`, `.gitignore` (`README.md` y `LICENSE` quedan excluidos para que cada fork describa su propio proyecto). |
| **`config/`** | Excluida por defecto porque los forks pueden ajustar montajes y destinos; inclúyela explícitamente con `--include-config` o `--only config`. |
| **Negocio del fork** | Excluido: `product/` y carpetas de datos del producto nunca se comparan. |
| **Artefactos generados** | Excluidos: `node_modules/`, `dist/`, `.generated/`, `release/`, `cdk.out/`, `coverage/`, `*.tsbuildinfo`, `.git/`. |
| **Secretos y enlaces** | Nunca lee ni recorre `.local/`, `.env`, `.env.*`, `*.enc.json`, `credentials.php`, `*.pem`, `*.key`, `*.p12`, `*.pfx` ni enlaces simbólicos. |

## Opciones

| Flag | Efecto |
| --- | --- |
| `--json` | Imprime un único objeto JSON en `stdout` con `left`, `right`, `equal`, `summary`, `areas` y `differences`. Recomendado para agentes. |
| `--patch`, `--diff` | Añade el diff unificado (`git diff --no-index`) de cada fichero `modified`. En `--json` se añade en el campo `patch` de cada entrada modificada. |
| `--only <lista>` | Restringe la comparación a las áreas indicadas separadas por coma (`apps`, `packages`, `modules`, `infra`, `scripts`, `docker`, `utils`, `tests`, `scaffolds`, `docs`, `config`, `root`). |
| `--include-config` | Añade `config/` al conjunto por defecto. |
| `--strict-eol` | Trata CRLF frente a LF como diferencia real. Por defecto normaliza `\r\n` → `\n` en archivos de texto para evitar falsos positivos entre Windows y Linux. |
| `-h`, `--help` | Muestra la ayuda y sale con código `0`. |

## Códigos de salida y contrato JSON

| Código | Significado |
| ---: | --- |
| `0` | Infraestructura idéntica en todas las áreas seleccionadas (`equal: true`). |
| `1` | Existen diferencias (`equal: false`); consultar `differences`. |
| `2` | Uso inválido, carpeta inexistente o carpeta que no corresponde a `web-template`. |

Forma del resultado con `--json`:

```json
{
  "left": "/ruta/a/web-template",
  "right": "/ruta/a/mi-fork",
  "leftName": "web-template",
  "rightName": "mi-fork",
  "strictEol": false,
  "includeConfig": false,
  "equal": false,
  "summary": {
    "totalFiles": 257,
    "onlyLeft": 0,
    "onlyRight": 0,
    "modified": 1,
    "differences": 1
  },
  "areas": [
    { "area": "utils", "total": 60, "onlyLeft": 0, "onlyRight": 0, "modified": 0, "equal": true }
  ],
  "differences": [
    { "area": "root", "path": ".gitignore", "status": "modified" }
  ]
}
```

## Flujo recomendado para agentes al sincronizar `web-template`

1. Ejecuta `npm --silent run template:diff -- <ruta-web-template> <ruta-fork> --json` para obtener el inventario exacto de diferencias de núcleo sin tocar secretos ni `product/`.
2. Si hay ficheros modificados, inspecciona solo las áreas relevantes con `--only <area> --patch` para distinguir mejoras genéricas reutilizables de cambios propios del fork (como `.gitignore` o ejemplos específicos).
3. Tras copiar las mejoras a `web-template` (o actualizar el fork), vuelve a ejecutar `template:diff` y confirma que solo permanecen las diferencias intencionadas (o salida `0` en las áreas de código).
