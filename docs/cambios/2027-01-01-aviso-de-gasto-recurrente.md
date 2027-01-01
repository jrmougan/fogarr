# Aviso cuando fogarr apunta un gasto recurrente

- **Estado:** aplicado

## Por qué

Un gasto que se repite cambia el saldo cada mes sin que nadie lo apunte, y quien mira fogarr por Telegram no se entera.
El mantenedor pidió el aviso el 2027-01-01. Cambia lo que dejó fuera `2026-12-31-aviso-de-gasto-nuevo.md`.

## RF afectados

- `RF-GAS-60`: criterio CA6 nuevo; CA5 deja de excluir las series.

## Alcance

- **Quién lo recibe:** quien paga o tiene parte, también quien creó la serie.
- **Texto:** «Gasto recurrente apuntado» y «43,00 € en «Internet». Tu parte: 15,50 €». Si es todo de quien lo
  recibe, sin la parte.
- **Cuándo:** el trabajo crea el gasto de madrugada; el push, el correo y Telegram esperan a las 09:00 del hogar. `notify`
  gana `deliverAfter`.
- **Atrasados:** si una pasada crea varios de una serie, avisa solo el último.
- **Preferencias:** la fila «Gastos nuevos» que ya existe. Sin contrato ni migración.
- Borrar un gasto cancela también el push que no haya salido.

## Fuera de alcance

- Una fila propia en las preferencias para los recurrentes.

## Tareas

- [x] Requisito en `docs/spec/02-gastos.md`.
- [x] Núcleo: `deliverAfter`, con pruebas.
- [x] Gastos: aviso al crear la ocurrencia, con pruebas.

## Verificación

- Pruebas que citan `RF-GAS-60` y `RF-NUC-178`. `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
