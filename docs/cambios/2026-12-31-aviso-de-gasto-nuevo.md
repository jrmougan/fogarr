# Aviso cuando otra persona apunta un gasto que me afecta

- **Estado:** aplicado (PR #135)

## Por qué

Cada persona apunta los gastos en su chat y la otra no se entera hasta que abre fogarr. Un grupo con los dos bots
lo resolvería mal, porque cada bot actúa con la cuenta de su dueño. El mantenedor pidió el aviso el 2026-12-31.

## RF afectados

- `RF-GAS-60`: gana el tipo `expenses.expense.created` y el criterio CA5.
- `RF-NUC-94`: la matriz admite una fila propia para un tipo de aviso concreto; la primera, «Gastos nuevos».

## Alcance

- **Quién lo recibe:** quien paga o tiene parte en el gasto, o la asume como tutor, salvo quien lo apunta.
- **Cuándo:** al apuntarlo en la web, por MCP, desde otro módulo (el coste de una visita) o al pasarlo a compartido.
- **Texto:** quién, cuánto y la descripción. Sin comercio, notas ni líneas.
- **Canales:** los de siempre. Fila «Gastos nuevos» en `/account/notifications`: se apaga sin perder los avisos de
  pagos. Quien no la haya tocado hereda lo que tenga elegido para Gastos.
- Borrar el gasto cancela el envío pendiente.
- **Contrato:** `notificationPreferences.set` admite el ámbito `expenses.expense.created`. Revisión 61. Sin migración.

## Fuera de alcance

- Avisar al editar o borrar un gasto, al importar un CSV y en cada gasto de una serie: serían avisos repetidos.
- Decir en el aviso cuánto le toca a cada uno.
- La aplicación, congelada.

## Tareas

- [x] Requisitos en `docs/spec/01-nucleo.md` y `docs/spec/02-gastos.md`.
- [x] Contrato, `API_REVISION` y `openapi.json`.
- [x] Núcleo: ámbito propio en las preferencias, con pruebas.
- [x] Gastos: aviso en el alta y cancelación al borrar, con pruebas.
- [x] Textos.

## Verificación

- Pruebas que citan `RF-GAS-60` y `RF-NUC-94`: a quién llega y a quién no, sin duplicar al repetir el alta, herencia de
  la fila de Gastos, apagarlo sin perder los pagos y cancelar al borrar.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
