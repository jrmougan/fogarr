---
name: implement-requirement
description: Implementa o modifica un requisito de fogarr (RF-<MOD>-nn o RNF-<MOD>-nn de docs/spec). Úsala cuando te pidan implementar, completar o cambiar un requisito, una funcionalidad de un módulo o del núcleo, o corregir un comportamiento descrito en docs/spec. Explica cuándo hace falta una propuesta en docs/cambios, cómo citar el RF en las pruebas y cómo cerrar el cambio.
---

# Implementar un requisito

`docs/spec` es la única especificación. El estado «implementado» de un requisito no se
anota en ningún sitio: se deduce de las pruebas que lo citan en su título. Las reglas del
repositorio están en `AGENTS.md`; aquí solo va el procedimiento.

## 1. Lee antes de tocar nada

1. Localiza el requisito en `docs/spec/<documento>.md` y lee sus criterios de aceptación y
   los requisitos que cita. Si te han dado una descripción y no un identificador, búscalo;
   si no existe, estás ante un requisito nuevo (paso 2, condición 3).
2. Lee el apartado de API, de modelo de datos y de pantallas de esa especificación para lo
   que toques, y el `README.md` del módulo (`packages/modules/<id>/README.md`).
3. Mira `docs/cambios/`: si hay una propuesta en estado `propuesto` que cubre este
   requisito, trabaja sobre ella.

## 2. Decide si hace falta una propuesta

Hace falta un fichero en `docs/cambios/` si el cambio cumple **alguna** de estas:

1. Toca el contrato de la API (`packages/**/contract`) o el esquema de la base de datos
   (migración nueva).
2. Afecta a más de un cliente (web y aplicación móvil).
3. Modifica requisitos: añade, cambia o retira algo en `docs/spec`.

No clasifiques a la baja: en caso de duda, lleva propuesta.

- **Si hace falta**: copia `docs/cambios/PLANTILLA.md` a
  `docs/cambios/<AAAA-MM-DD>-<slug>.md`, rellénala (una página; cita los RF, no copies su
  texto) y **para**: la revisa el mantenedor antes de implementar. No empieces con
  preguntas bloqueantes sin marcar. Forma y estados: `docs/cambios/README.md`.
- **Si no hace falta**: planifica con tu modo de planificación y no crees ningún fichero.

Antes de editar un documento de `docs/spec`, comprueba que ninguna otra propuesta en curso
modifica requisitos del mismo documento (dos worktrees sobre el mismo documento chocan).

## 3. Implementa en este orden

1. **Especificación**: si el comportamiento cambia, edita primero la fila o el bloque del
   requisito en `docs/spec`. No renumeres ni reutilices identificadores; formatos
   admitidos en `docs/arquitectura/04-convenciones.md`, apartado 10.
2. **Pruebas primero**, con el identificador en el título (formato abajo). Deben fallar
   antes de escribir el código.
3. **Código**, en el orden del repositorio: `domain/` → esquemas y contrato (skill
   `change-api-contract`) → migración, servicios y API → *hooks* de `client/` → páginas web
   → pantallas de la aplicación → herramientas MCP.
4. Toda escritura de un servicio empieza por `requirePermission`; todo acceso a datos, por
   `ctx.db`. Textos visibles, solo en los ficheros `i18n`.

## 4. Cita el requisito en las pruebas

El título del `it`/`test`, o el de un `describe` que lo contiene, lleva el identificador
completo seguido de dos puntos:

```ts
describe("RF-GAS-16: céntimo sobrante determinista", () => {
  it("lo asigna por orden ascendente de memberId", () => { /* … */ });
});

it("RF-GAS-11, RF-GAS-16: reparte 10,00 € entre tres", () => { /* … */ });
```

- Identificador completo siempre (`RF-GAS-16, RF-GAS-17`, nunca `RF-GAS-16, 17`). Un
  criterio concreto se nombra aparte: `"RF-VEH-08 (a): tolera 2 céntimos"`.
- Cita un requisito solo si la prueba comprueba un criterio de aceptación suyo. Una
  prueba de una utilidad que el requisito usa de pasada no lo cita.
- `it.skip`, `it.todo` y `test.fixme` no cuentan; un comentario tampoco.
- Vale para Vitest, Jest (aplicación) y Playwright (`apps/web/e2e`).
- Un identificador inexistente o retirado hace fallar `pnpm spec:check`.

## 5. Verifica y cierra

1. `pnpm check` (incluye `pnpm spec:check`; con `pnpm spec:check --detalle` ves qué pruebas
   cubren cada requisito) y `pnpm build`. Si tocaste servicios o migraciones,
   `pnpm test:int`; si tocaste pantallas web, `pnpm test:e2e`.
2. En el **mismo PR**: `docs/spec` al día; si había propuesta, todas las casillas marcadas
   y `- **Estado:** aplicado (PR #n)`; `AGENTS.md` («Pendiente importante») y
   `CHANGELOG.md` si lo que cambió aparece allí; un registro en `docs/decisiones` si
   tomaste una decisión de arquitectura.
3. Rellena la plantilla del PR: RF afectados, enlace a la propuesta, casilla de
   `docs/spec` y cómo se verificó. Commit convencional con el módulo como ámbito y
   descripción en español.

No des por hecho lo que no has ejecutado: di qué órdenes pasaron y cuáles no pudiste lanzar.
