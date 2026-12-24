# Repetir la importación de killbill respeta las series cambiadas en fogarr

- **Estado:** aplicado (PR #114)

## Por qué

Desde la revisión 52, una serie se puede editar y pausar en fogarr (RF-GAS-52), pero repetir `fogarr import-killbill`
la devolvía a como está en killbill y reactivaba una pausada. El mantenedor decidió el 2026-12-24 «conservar lo de
fogarr», como en miembros, listas, hogar y categorías. Además, si fogarr y killbill creaban el mismo gasto de una serie, la
importación acababa con un error de PostgreSQL y sin informe.

## RF afectados

- `RF-GAS-59`: cambia CA2. Qué manda en cada dato: tabla de `docs/spec/07-migracion-desde-killbill.md`, 8.3.
- `RF-GAS-51` y `RF-GAS-52`: no cambian; la importación los respeta.

## Alcance

Solo el importador (`apps/server/scripts/import-killbill/`). Sin migraciones ni cambios en el contrato de la API.

- **Campo a campo**, con las huellas que ya existen: nombre, notas, categoría, quién paga y etiquetas, cada uno por su
  lado; importe, forma de repartir y partes, juntos; cada cuánto, primera fecha, próxima y fecha de fin, juntos; y el estado.
- **La próxima fecha** la adelanta también el trabajo que crea los gastos: eso no cuenta como un cambio, y nunca retrocede.
- **El mismo gasto creado por los dos** queda una vez.
- **V-1 no cambia.** V-5 comprueba además que las partes de cada serie suman su importe.

## Decisiones conservadoras (confirmadas por el mantenedor el 2026-12-24)

1. **El mismo gasto en los dos sitios: queda el de killbill.** Ejemplo: el 1 de enero fogarr y killbill crean «Alquiler, 800 €».
   Al repetir la importación hay uno solo, y el informe lo dice (`A-OCCURRENCE-REPLACED`).
2. **Si no son iguales, la importación se detiene antes de escribir y dice cuál es** (`B-OCCURRENCE`). Ejemplo: Ana sube
   «Alquiler» a 850 € solo en fogarr; el 1 de enero fogarr crea 850 € y killbill, 800 €. Hay que borrar el de fogarr
   para que llegue el de 800 €. Lo mismo si alguien tocó el de fogarr, por ejemplo para ponerle la foto.
3. **Terminar la serie en killbill la termina en fogarr si allí nadie tocó su estado**, aunque se haya cambiado el importe.
   Ejemplo: Ana sube «Alquiler» a 850 € en fogarr y después alguien la termina en killbill: en fogarr queda terminada.

## Límites conocidos

Desde `2026-12-24-importador-solo-killbill-crea.md` fogarr ya no crea los gastos de estas series: lo que sigue solo vale para los que creó antes.

- Un gasto que solo ha creado fogarr en un hogar compartido detiene la importación (V-1), como cualquier gasto hecho allí. Pasa
  si se importa después de que fogarr cree el del mes y antes de que lo haga killbill. El informe lo nombra
  (`A-OCCURRENCE-EXTRA`). En un hogar personal no se detiene.
- Dos gastos de la misma serie con fecha distinta no se emparejan: en un hogar personal quedan los dos, y el informe
  nombra el de fogarr.
- Una serie pausada en fogarr sigue recibiendo los gastos que killbill cree.

## Fuera de alcance

- Los presupuestos y los gastos ya creados: los sigue mandando killbill.

## Tareas

- [x] Huellas, reparto y próxima fecha de las series.
- [x] Gastos creados por los dos.
- [x] Informe, especificación, decisión `0013`, guía del ensayo y registro de cambios.

## Verificación

- `series.test.ts`: las reglas, sin bases de datos.
- `import-killbill.int.test.ts` (MySQL 8.0 y PostgreSQL reales): cada caso con doble importación, por la API y con el trabajo que
  crea los gastos.
