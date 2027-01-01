# Pagar un gasto concreto

- **Estado:** aplicado

## Por qué

En un hogar real una persona paga primero su parte del alquiler y más tarde el resto. Hoy puede registrar un pago por ese
importe, pero hay que teclearlo y el gasto no dice si está pagado. El mantenedor aprobó esta opción el 2027-01-01.

## RF afectados

- `RF-GAS-79`, nuevo. `RF-GAS-37` y `RF-GAS-43` CA1 lo citan.

## Alcance

- **Esquema:** `expenses_settlement.expenseId`, opcional; al borrar el gasto se queda en nulo.
- **Contrato (revisión 62):** `expenseId` al declarar un pago, `expense` en el pago y `payments` en el detalle del gasto.
- **Web:** estado y botón junto a la parte de cada uno; el gasto, en el historial y en el detalle del pago.
- **MCP:** `expenses_create_settlement` admite `expenseId` y `expenses_get_expense` trae `payments`.
- **Avisos:** dicen el gasto. **Exportación:** la columna nueva.

## Decisiones

- El saldo sigue siendo la única verdad: no se reparte un pago entre gastos ni se guarda un «pagado».
- Sin pagos enlazados no se dice «sin pagar»: el gasto puede estar saldado con un pago general.

- Los gastos cruzados se compensan solos en el saldo: no se liquida un gasto con otro.
- Una revisión previa (código, simulación de 20.000 secuencias y diseño) no encontró descuadres, pero sí textos engañosos: se
  quitó «Pagado X de Y», el importe propuesto se limita a la deuda total y «Saldos» avisa al pagar de más.

## Límites conocidos

- Un gasto saldado con un pago general o por compensación no dice «Pagado».
- Los tutores nombrados después del gasto no salen en él: pagan con un pago general.
- Si los dos registran el mismo pago a la vez quedan dos, como ya pasaba; se rechaza o se anula uno.

## Fuera de alcance

- Enlazar un pago ya registrado, pagar varios gastos a la vez y la aplicación.

## Tareas

- [x] Requisito, migración, contrato y servidor.
- [x] Web, MCP y avisos.

## Verificación

- Pruebas que citan `RF-GAS-79`. `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
