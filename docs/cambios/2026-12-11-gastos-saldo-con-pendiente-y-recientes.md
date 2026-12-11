# «Tu saldo» con lo pendiente al lado y «Recientes» igual en web y aplicación

- **Estado:** aplicado

## Por qué

El widget «Saldo» de la web, el de la aplicación y el inicio de Gastos de la aplicación
enseñaban el saldo real (`balanceCents`) y, debajo, las filas de `myDebts`, que salen del plan
calculado sobre los saldos PROYECTADOS. Con una deuda de 40 € y un pago de 40 € declarado y sin
confirmar, decían «Debes 40,00 €» con la lista vacía: ni avisaban de lo pendiente (RF-GAS-35
CA4) ni casaban las dos cifras. Faltaba además la lista de saldos con más de dos miembros
(RF-GAS-56). «Recientes» enseñaba 10 gastos en la web y 5 en la aplicación, y la especificación
decía que incluía las liquidaciones pendientes, que ya tienen su widget. Es el hallazgo B8 y la
decisión D17 del análisis de Gastos, ACEPTADA por el usuario.

## RF afectados

- `RF-GAS-35`: CA4 se cumple también en los widgets y en el inicio de la aplicación (antes,
  solo en las pantallas de saldos). Sin cambio de texto.
- `RF-GAS-56`: cambia la descripción de «Recientes» (10 últimos gastos en los dos clientes, sin
  liquidaciones pendientes) y se añade CA5 («Tu saldo»: saldo real con lo pendiente, sin
  mezclarlo con el plan, y lista de saldos con más de dos miembros); editado en
  `docs/spec/02-gastos.md`.

## Alcance

- **Paquete del módulo**: `domain/balance-summary.ts`, puro. `balanceSentence(member,
  "self" | "other")` devuelve la frase de un saldo en trozos (clave i18n + importe en céntimos):
  saldo y, si los hay, lo pendiente que ha declarado y lo que le han declarado.
  `balanceSummary(balances, me)` da lo de quien mira y, con 3 miembros o más en los saldos, la
  fila de cada uno. No recalcula ninguna cifra ni usa `plan`/`myDebts`. Textos nuevos en
  `expenses.widgets` (`youOweAmount`, `owedToYouAmount`, `youPendingOut`, `youPendingIn`,
  `everyone`, `you`); se retiran `owedToYou`, `youOwe` y `youPay`, que ya nadie usa.
- **Web**: el widget «Saldo» usa `balanceSummary`; la pantalla de saldos arma su frase con
  `balanceSentence` (mismo texto que antes). `components/balance-text.ts` solo traduce los trozos.
- **Aplicación**: `components/balance-summary-view.tsx` (cifra, frase y lista) en el widget y en
  el inicio de Gastos; la pantalla de saldos usa `balanceSentence`. «Recientes» pasa de 5 a 10.
  Se retira `myBalanceCents` de `data/view.ts`.
- **Sin cambios** de contrato, esquema ni servidor: `balances.get` ya devolvía
  `pendingOutCents` y `pendingInCents`.

## Fuera de alcance

- Quitar `myDebts` del contrato (dentro de `/api/v1` solo hay cambios aditivos; lo siguen usando
  las pantallas de saldos).
- Personalizar el número de elementos de «Recientes».

## Decisiones tomadas con la opción conservadora (PENDIENTES DE CONFIRMAR)

1. **El widget ya no dice «Pagas X a Y».** Esas filas eran del plan proyectado; el plan completo
   sigue en «Ver saldos». Alternativa: volver a enseñar las filas de `myDebts` bajo un rótulo
   «Para quedar en paz», separadas del saldo.
2. **«Más de dos miembros» cuenta las filas de `balances.get`**, es decir, los miembros activos
   y los ex miembros con saldo (RF-GAS-35 CA2): un hogar de dos con un ex miembro que aún debe
   ve la lista, porque sin ella la suma visible no es cero.
3. **La lista incluye a quien mira**, rotulado «Tú», con la frase en tercera persona («Debe…»),
   la misma que en la pantalla de saldos.

## Tareas

- [x] Dominio: `balance-summary.ts` con sus pruebas (`RF-GAS-35 CA4`, `RF-GAS-56`).
- [x] Web: widget «Saldo» y pantalla de saldos; pruebas del widget «Saldo» y de «Recientes».
- [x] Aplicación: `BalanceSummaryView` en widget e inicio, «Recientes» a 10; pruebas `jest-expo`.
- [x] `docs/spec/02-gastos.md` (RF-GAS-56) y `AGENTS.md`.

## Verificación

- `packages/modules/expenses/src/domain/balance-summary.test.ts`,
  `apps/web/src/modules/expenses/widgets/balance-widget.test.tsx`,
  `apps/web/src/modules/expenses/widgets/recent-widget.test.tsx` y
  `apps/mobile/src/modules/expenses/widgets/expenses-widgets.test.tsx` citan RF-GAS-35 y
  RF-GAS-56 en sus títulos.
- `pnpm check` y `pnpm build` en verde; e2e de Gastos de la web (el widget «Saldo» sigue
  enseñando la cifra con `widget-balance`).
