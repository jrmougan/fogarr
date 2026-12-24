# Gastos: comodidad

- **Estado:** aplicado (PR #110)

## Por qué

Queda lo de la v1 que ahorra trabajo: gestionar una serie sin terminarla, saber quién gasta cada presupuesto,
enterarse a tiempo de que se acaba y de que la lectura de tickets falla, y elegir periodo y persona en la analítica.

## RF afectados

- RF-GAS-52 (nuevo): pausar, reanudar, fecha de fin y editar lo futuro; las próximas fechas, en la agenda.
- RF-GAS-50 (nuevo): consumo por miembro y avisos al 80 % y al 100 %.
- RF-GAS-55 CA2 (nuevo, solo web: la API ya lo admite).
- RF-GAS-30 CA2 (nuevo) y CA1b: el trabajo diario que borra las respuestas originales.
- RF-GAS-60: tipos `expenses.budget.thresholdReached` y `expenses.ocr.degraded`.

## Alcance

API revisión 52, migración `expenses/0015`, servidor, web y MCP. Decisiones conservadoras (confirmadas por el mantenedor el 2026-12-24):

Series:

1. Editar una serie cambia solo lo que aún no ha creado, también lo atrasado que no pudo crear.
2. Al cambiar cada cuánto se repite, la próxima fecha no se mueve y desde ella se cuenta la regla nueva.
3. En pausa no se crea nada y al reanudar no se recupera: sigue en su primera fecha de hoy en adelante.
4. La fecha de fin es la última en la que puede haber gasto. No puede ser anterior a la próxima: para eso, terminar.
5. Si la serie cambió mientras se editaba, 409: no se pisa lo de otra persona.
6. «Terminar y crear otra igual» se conserva: sirve para mover la próxima fecha.
7. En la agenda salen las fechas de hoy en adelante de las series activas, con su importe.

Presupuestos:

8. Avisa a todos los que ven los presupuestos, también a quien apunta el gasto, una vez por categoría, mes y porcentaje.
   Si un gasto salta del 50 % al 120 %, un solo aviso, el del 100 %.
9. Solo cuenta el mes en curso. Bajar el límite también puede avisar; borrar un gasto y volver a pasarse, no.

Lectura de tickets:

10. Cinco lecturas seguidas del hogar en las que falla el primer proveedor, aunque otro las salve, avisan una vez a
    `OWNER` y `ADMIN`. Si vuelve a funcionar y a fallar otras cinco, otro aviso.

Precisadas al construir:

11. Un repaso diario (09:00) avisa también de un presupuesto que se alcanza sin que nadie toque nada, como un gasto apuntado
    con fecha del mes siguiente.
12. «Terminar y crear otra igual» conserva la fecha de fin y, desde una pausada, propone la primera fecha de hoy en adelante.
13. Cambiar cada cuánto se repite no cambia cuál es el primer gasto de la serie (`firstDate`): solo ese la lleva consigo al
    pasarlo a un hogar compartido.
14. Una serie de «todos» conserva su reparto al editarla aunque el predeterminado del hogar haya cambiado.

Límites conocidos: con Gastos desactivado no se borran las respuestas originales de los tickets hasta reactivarlo; una racha
de fallos de más de 90 días vuelve a avisar; lo alcanzado en el último minuto del mes puede no avisar,
y tampoco lo pendiente de un hogar que se cierra para borrarlo y se recupera al mes siguiente.

## Fuera de alcance

La aplicación; mover la próxima fecha de una serie al editarla; una parte distinta por persona en un presupuesto.

## Tareas

- [x] Contrato, tipos, dominio y migración.
- [x] Series y agenda.
- [x] Presupuestos, lecturas y avisos.
- [x] Web y e2e.
- [x] Revisión independiente, `docs/spec` y `AGENTS.md`.

## Verificación

`pnpm check`, `build`, `test:int` y `test:e2e`; secuencias al azar con las operaciones nuevas y `fogarr verify-ledger`.
