# Gastos: dinero entre personas

- **Estado:** aplicado (PR #108)

## Por qué

Faltan tres operaciones de la v1 que mueven dinero entre personas: pasar un gasto personal a un hogar
compartido, proponer los pagos al saldar cuentas y que los tutores respondan de la parte de un menor.

## RF afectados

- RF-GAS-08 (nuevo): `expenses.share`, en una transacción que abarca los dos hogares.
- RF-GAS-42 (nuevo): al pasar a `SETTLING`, propuestas del plan completo.
- RF-GAS-19 (nuevo) y RF-GAS-18 CA4 (el aviso de «sin cuenta» no sale si hay tutores).
- RF-GAS-60 (el aviso «Toca saldar cuentas»); RF-NUC-25 y 78, que los mencionan como pendientes.

## Alcance

API revisión 51, migración `expenses/0014`, web y lectura por MCP. Decisiones confirmadas por el usuario (2026-12-24):

Pasar a compartido:

1. El gasto de destino es NUEVO (otro `id`) y no dice de dónde viene. El de origen se borra con las
   reglas de cualquier borrado: el coste de otro módulo queda sin gasto y una imputación se elimina.
2. Con documentos en el archivador no se pasa (409): no se borran ni se enseñan sin querer.
3. Hogares con otra moneda, el personal de otro o uno que salda cuentas no valen de destino.
4. Repetirlo responde 409 y dice dónde está el gasto: una respuesta perdida no lo duplica.
5. La serie se muda solo si el gasto es su primera ocurrencia y sigue activa: la de origen termina y nace
   otra en el destino desde su próxima fecha futura. Las ocurrencias ya creadas se quedan.
6. Quienes tenía asignadas las líneas del ticket no pasan: en el hogar personal solo hay una persona.

Tutores:

7. Solo tiene tutores un miembro activo sin cuenta; solo lo es un miembro activo con cuenta. Los cambian
   `OWNER` y `ADMIN`.
8. Lo cargado queda en cada gasto (`expenses_split_charge`). Editarlo conserva los tutores de entonces,
   salvo si se quita al menor del reparto: volver a ponerlo es una entrada nueva, con los de ese momento.
9. Lo que el menor ya debía lo asumen sus tutores al nombrarlos, a partes iguales, con su asiento. Ya es de
   ellos: cambiar o quitar tutores no lo mueve. Cada deuda recuerda el gasto o el pago del que sale: si ese gasto se
   abarata o se borra, se devuelve a quien la asumió, y deshacer la corrección deja los mismos saldos. Lo que
   se le debe a él sigue siendo suyo, y nunca se le debe más de lo que ha puesto.
10. Si un tutor sale, responden los demás; si no queda ninguno o el menor pasa a tener cuenta, los gastos
    nuevos vuelven a ser suyos.

Saldar cuentas:

11. fogarr propone pagos; nadie los da por hechos: los confirma quien cobra. Descuentan lo ya pendiente.
12. Volver a «Activo» no cancela las propuestas.
13. Registrar a mano un pago descuenta lo propuesto entre esas dos personas.
14. Pasar un gasto que arrastra su serie exige poder gestionar series en el destino.

Límites conocidos y aceptados (2026-12-24): con muchas deudas cruzadas, corregir un gasto y deshacerlo puede dejar una
diferencia entre el menor y sus tutores (unas 3 de cada 10 000 ediciones al azar); los libros cuadran siempre. Un tutor
que sale del hogar y vuelve con Gastos desactivado conserva la tutela: el núcleo no guarda que estuvo fuera, y se quita a mano.

## Fuera de alcance

La aplicación; correo y preferencias de avisos; repartir lo del menor a partes desiguales; herramientas MCP que
pasen gastos o cambien tutores; devolver un gasto al hogar personal. Reimportar de killbill
después de compartir: puede devolver el gasto al hogar personal, porque el importador no mira el rastro.

## Tareas

- [x] Dominio, contrato, migración y transacción entre dos hogares.
- [x] Servidor: tutores, compartir y cerrar para liquidar; `verify-ledger`.
- [x] Web y e2e.
- [x] Revisión independiente de la contabilidad.
- [x] `docs/spec`, `AGENTS.md`.

## Verificación

`pnpm check`, `build`, `test:int` y `test:e2e`; secuencias aleatorias con las operaciones nuevas y
`fogarr verify-ledger` después de cada una.
