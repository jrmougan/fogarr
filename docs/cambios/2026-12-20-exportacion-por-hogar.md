# Exportación de un hogar a un ZIP

- **Estado:** aplicado (PR #76)

## Por qué

Nadie puede llevarse hoy los datos de su hogar. Es una de las condiciones para apagar killbill: el
usuario debe poder sacar de fogarr un hogar entero, con sus ficheros, sin ayuda de quien administra.

## RF afectados

- `RF-NUC-134`: se implementa en el servidor y en la web.
- `RF-GAS-61`: se implementa la parte de exportación; el borrado sigue pendiente.
- `RF-LIS-34`: se implementa la parte de exportación, sin las listas privadas de otros.
- `RNF-NUC-05`: se aplica a un módulo que falla al exportar.

## Alcance

- **Esquema:** `core/0013_household_export`: tabla `core_household_export`, con un índice único
  para la que se prepara y otro para la que está lista.
- **Contrato (revisión 30):** `core.exports.create`, `.getCurrent` y `.download`.
- **Servidor:** `@/core/export`: escritor de ZIP en flujo sin dependencias (el catálogo no trae
  ninguna), trabajo `core.export.run`, limpieza de caducadas, límite de 5 por hogar y hora, y
  `providers.export` obligatorio en los cinco módulos.
- **Web:** pestaña «Exportación» en los ajustes del hogar; el aviso llega a la bandeja.
- **Formato:** [`docs/formato-exportacion.md`](../formato-exportacion.md).

## Cómo funciona

- Los JSON se leen en una transacción `REPEATABLE READ` de solo lectura; los ficheros se copian
  después, trozo a trozo. Antes se comprueba el espacio libre.
- Cada columna de cada tabla se declara exportada u omitida con su motivo. Una columna nueva sin
  decidir no compila; una tabla nueva sin decidir no pasa las pruebas.
- Un adjunto, un recordatorio o un coste solo sale si cuelga de una entidad exportada.
- El fichero vive en `${FOGARR_DATA_DIR}/exports`, fuera de los adjuntos y de las copias.

## Decisiones

Aceptadas por el mantenedor el 2026-12-20.

- [x] Solo descarga el ZIP **quien lo pidió**, mientras siga siendo `OWNER`: lleva sus listas
  privadas. Otro `OWNER` ve que existe y puede pedir la suya.
- [x] Pedir otra sustituye a la lista **en el momento de pedirla**. Si la nueva falla, no queda ninguna.
- [x] La actividad sigue la misma regla que la API (`whereActivityVisible`): no sale lo anotado de
  una lista que pasó a privada ni de una borrada siendo privada, tampoco para quien era su dueño.
  Lo de una borrada a la vista de todos se conserva.
- [x] Un módulo que falla tres veces se deja fuera; el manifiesto, el aviso y la web lo dicen.
- [x] También se avisa si la exportación falla.
- [x] Una clave de API o un dispositivo de un `OWNER` pueden exportar: ya leen lo mismo por la API.
- [x] Las peticiones terminadas se olvidan a los 90 días.

## Fuera de alcance

- Importar el ZIP (`RF-NUC-136`), el CSV por módulo (`RF-NUC-135`) y borrar un hogar (`RF-NUC-28`).
- La aplicación: no tiene pantalla; su aviso abre la web.
- Contactos, documentos, turnos y propuestas a listas: aún no existen sus tablas.

## Tareas

- [x] Migración, tipos y contrato
- [x] Escritor de ZIP, servicio, trabajo y limpieza
- [x] `providers.export` de los cinco módulos
- [x] Hooks, textos y pantalla
- [x] Texto de `docs/spec` (lo incorpora el PR #71)

## Verificación

- `export.test.ts` (ZIP, JSON, disco y tablas decididas), `export.int.test.ts` (extremo a extremo por
  HTTP), `export-modules.int.test.ts` (cada módulo) y `e2e/core/export.spec.ts`.
- Descarga real por HTTP de un ZIP de más de 4 GiB: llega entero, con su tamaño.
- ZIP de 70 000 entradas y de 6 GB escritos con el mismo código y abiertos con `zipfile` de
  Python, en 151 MiB de memoria.
