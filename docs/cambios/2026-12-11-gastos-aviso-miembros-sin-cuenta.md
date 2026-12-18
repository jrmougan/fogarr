# Aviso en el reparto cuando participa un miembro sin cuenta (niños sin tutores)

- **Estado:** aplicado

## Por qué

Un miembro sin cuenta (un niño) puede participar en un gasto como un adulto (RF-GAS-18 CA2).
Sin tutores económicos (RF-GAS-19, v1), su parte queda en el libro mayor como deuda suya:
aparece en los saldos y en el plan de pagos y nadie la salda de forma natural. Es el hallazgo
calc-5 y la decisión D8 del análisis de Gastos, ACEPTADA por el usuario: que la interfaz
desaconseje incluirlo y proponga `SHARES` entre los adultos; los tutores siguen en v1.

## RF afectados

- `RF-GAS-18`: se añade CA4 (aviso que no bloquea, con «Repartir por pesos entre los adultos» y
  «Quitar a …»); §6.1, punto 4, lo menciona. Editado en `docs/spec/02-gastos.md`.

## Alcance

- **Paquete del módulo**: en `domain/split-draft.ts`, puras, `accountlessHint(participantes,
  miembros, partes)` (quién avisa, entre qué adultos repartir y si se puede quitar),
  `sharesAmong(borrador, ids, perfiles)` y `withoutParticipants(borrador, ids)`. A quién se
  avisa lo decide `warnsAsSplitParticipant` en `domain/policy.ts` (hoy, `!hasAccount`).
  `useSplitEditor` gana `shareAmong` y `exclude`, que pasan por el mismo camino que el resto de
  cambios: quien sale del reparto sale también de las líneas del ticket (RF-GAS-26 CA4).
  Textos `expenses.form.accountlessHint`, `accountlessShares` y `accountlessExclude`.
- **Web**: el editor de reparto de `expense-form.tsx` pinta el aviso con los dos botones.
- **Aplicación**: `SplitEditor` acepta `accountless` y lo pinta; `expense-form.tsx` lo calcula.
- **Sin cambios** de contrato, esquema ni servidor: `members.list` ya devuelve `hasAccount`.
  `API_REVISION` no cambia.

## Fuera de alcance

- Tutores económicos y su atribución en el libro mayor (RF-GAS-19, v1).
- Un dato «menor de edad» en el miembro: hoy fogarr no lo tiene (ver la decisión 1).
- Avisar en la importación CSV, en los recurrentes con participantes «todos» o en gastos de
  otros módulos: usan el reparto predeterminado, que ya deja fuera a los miembros sin cuenta
  (RF-GAS-18 CA1, RF-GAS-20).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **Quién recibe el aviso.** fogarr no distingue a un niño de una persona mayor sin cuenta
   (RF-GAS-18 los trata igual). Se avisa por CUALQUIER miembro sin cuenta con parte mayor que
   cero; el texto dice «Si es un niño…». Alternativa: añadir un dato del miembro (cambio de
   esquema y de contrato del núcleo). Vive solo en `warnsAsSplitParticipant`.
2. **Entre qué adultos repartir.** Los miembros con cuenta que ya participan; si no participa
   ninguno (favor solo para el niño), todos los activos con cuenta. Pesos: lo tecleado en
   «Pesos» o el del perfil de reparto (o 1).
3. **Se avisa también al reabrir un gasto guardado** que ya incluye a un miembro sin cuenta,
   aunque no se toque el reparto; el aviso no obliga a nada.

## Tareas

- [x] Dominio con pruebas (`domain/accountless-hint.test.ts`).
- [x] `useSplitEditor`: `shareAmong` y `exclude`, con prueba en la web (`split-editor.test.tsx`).
- [x] Web: aviso en el formulario, con pruebas (`expense-form.test.tsx`).
- [x] Aplicación: aviso en `SplitEditor`, con prueba (`expense-form.test.tsx`).
- [x] `docs/spec/02-gastos.md`: RF-GAS-18 CA4 y §6.1.

## Verificación

- Pruebas que citan `RF-GAS-18 CA4` en el dominio, el *hook* y los dos formularios.
- `pnpm check` y `pnpm build` en verde.
