# Importador de killbill: control previo, simulación, núcleo, Gastos y Listas

- **Estado:** aplicado (PR #33)

## Por qué

killbill no se puede apagar sin migrar sus datos, y la fase 2 se cierra con una migración
de ensayo en verde (`07` §9.1). Hasta ahora `fogarr import-killbill` solo tenía opciones,
fases vacías e informe. Además, había cuatro puntos en los que fogarr no coincidía con
killbill donde la especificación lo exige.

## RF afectados

- `RF-GAS-59`: se implementa (CA1 a CA3).
- `RF-LIS-33`: se implementa, sin el historial de artículos (la tabla es v1).
- `RF-GAS-16`: CA1 se cumple en datos migrados (`A-JOINEDAT-TIE` y V-5).
- `RF-GAS-39`: CA3 se cumple (el creador es el deudor).
- `RF-GAS-53`: CA4 se corrige: la huella no colapsa los espacios internos. Se precisa en
  `02-gastos.md`.
- `RF-GAS-45`: CA1 cambia: la paleta es la de killbill y los iconos incluyen los suyos.
- `RF-LIS-14`: palabras clave copiadas de killbill. CA3 se precisa en `03-listas.md`.

## Alcance

- **Herramienta** (`apps/server/scripts/import-killbill/`):
  - Lectura con `mysql2` en una instantánea de solo lectura.
  - Control previo con 18 bloqueantes.
  - Plan puro de `07` §4.1 a §4.13, con identificadores deterministas y el libro mayor
    calculado con el dominio de Gastos.
  - Carga idempotente en una transacción, con verificación V-1 a V-5 y V-7 antes del
    `COMMIT`, estado y sellado.
  - Análisis de los ficheros de tickets.
  - Informe `0600` y consola sin datos sensibles.
- **Correcciones contrastadas con killbill:** huella de CSV, palabras clave de pasillos,
  paleta e iconos de categoría.
- **Datos:** clave i18n `core.activity.household.importedFromKillbill`.
- **CI:** servicio `mysql:8.0.46` en el trabajo de migraciones.
- **Documentación:** `07` (§8.7, códigos nuevos y precisiones), `01` §8.4, `02`, `03`,
  `AGENTS.md`, `CHANGELOG.md` y la guía `docs/ensayo-migracion-killbill.md`. Decisiones y
  contradicciones en `docs/decisiones/0013-importador-killbill.md`.

## Fuera de alcance

- Copia de los tickets a adjuntos (fase 6, pasos 4 a 6) y V-6. Con `--uploads` y ficheros
  encontrados, la importación real terminaba con el código 4. Hecho después en
  `2026-12-11-importador-tickets.md`.
- Avatares con imagen (`A-AVATAR-IMAGE`).
- `lists_item_history` y la lectura por la API de la descarga del adjunto y de `/sync`.
  Esos servicios no existían todavía. La descarga del adjunto llegó con
  `2026-12-11-importador-tickets.md`.
- La imagen `importer` publicada (supuesto 6 de `07`).

## Tareas

- [x] Valores, avisos, control previo y plan puros, con pruebas unitarias que citan
  RF-GAS-59, RF-GAS-16, RF-GAS-39 y RF-LIS-33.
- [x] Origen MySQL, destino PostgreSQL, sumas de control, ficheros, informe y orden de la
  CLI.
- [x] Prueba de extremo a extremo con MySQL y PostgreSQL temporales. Cubre:
  - simulación sin escrituras;
  - importación y reimportación sin cambios;
  - saldos y suma cero;
  - inicio de sesión con la contraseña original;
  - pasillos;
  - lectura por la API validada contra los esquemas;
  - avisos;
  - ausencia de secretos;
  - sellado.
- [x] RF-GAS-53 CA4 en el dominio y en el servidor, con su prueba.
- [x] Palabras clave de pasillos, paleta e iconos de killbill, con sus pruebas.
- [x] MySQL en CI, validado con `actionlint`.
- [x] Especificación, `AGENTS.md`, `CHANGELOG.md`, guía del ensayo y registro de decisión.

## Verificación

- `pnpm check` y `pnpm build` en verde.
- Con bases de datos temporales, en verde: `pnpm db:migrate`, `pnpm db:seed`,
  `pnpm db:types:check`, `pnpm test:int` (la prueba del importador, con
  `FOGARR_TEST_KILLBILL_MYSQL_URL`) y `pnpm test:e2e`.
- Ensayo manual de la CLI contra un MySQL temporal con datos inventados: simulación con
  código 0, todas las verificaciones superadas y el informe revisado.
