# Gastos: alta, reparto, libro mayor, saldos, categorías y etiquetas (servidor y web)

- **Estado:** aplicado (PR #27)

## Por qué

Primer corte del módulo «Gastos», que hasta ahora era un esqueleto con una ruta de ejemplo.
Es la base de todo lo demás del módulo (ticket, liquidaciones, presupuestos) y lo que más
se usa de killbill: sin ella no hay nada que migrar ni que enseñar.

## RF afectados

- RF-GAS-01, 02, 03, 10 a 18 (sin CA3 del 18), 20, 34, 44, 45 y 47: se implementan.
- RF-GAS-04: sin CA5 (`expectedUpdatedAt` es v1); las ediciones simultáneas van en serie.
- RF-GAS-05: sin ticket ni liquidaciones que avisar. RF-GAS-06: sin ticket ni procedencia.
- RF-GAS-07: sin `originModule`, `hasReceipt` ni `include=settlements`.
- RF-GAS-09: los servicios cortan `SETTLING` y `ARCHIVED`; no hay liquidaciones que permitir.
- RF-GAS-35 y RF-GAS-36: sin pagos pendientes (valen 0): el plan sale del saldo real.
- RF-GAS-46: sin series ni presupuestos que reapuntar (no hay `BUDGET_CONFLICT`).
- RF-GAS-56: solo «Saldo» y «Últimos gastos». RF-NUC-164: resolutores de gasto y categoría.
- Se precisan en `docs/spec/02-gastos.md`: los borrados devuelven `{ id }`; `reassignTo` va
  en el cuerpo; `memberProfiles.list`; salida de `balances.get`; RF-GAS-01 CA6; RF-GAS-46 CA1.

## Decisiones conservadoras (confirmadas el 2026-12-18)

Se aplica el valor por defecto de la especificación; cada una vive en un solo sitio.

- Pregunta 2 (miembros sin cuenta fuera del reparto por defecto): `defaultIncludeInSplit`, en `domain/policy.ts`. **Confirmada (2026-12-09).**
- Pregunta 5 (`MEMBER` edita y borra gastos ajenos): tabla de permisos del descriptor. **Confirmada (2026-12-09)**, con la condición de que quede trazabilidad: la da el registro de actividad (quién y qué cambió).
- Pregunta 6 (categorías solo `ADMIN`; etiquetas, `MEMBER`): tabla de permisos del descriptor.
- Pregunta 7 (un ex miembro con saldo sigue visible): `showsInBalances`, en `domain/policy.ts`. **Confirmada (2026-12-09).**
- Paleta de 20 colores e iconos admitidos (`domain/categories.ts`): elegidos aquí, sin killbill delante.
- La pregunta 3 (diferencia entre líneas e importe) no aplica todavía: es del ticket. **Confirmada (2026-12-09): en proporción.**

## Alcance

- **Dominio**: reparto, libro mayor, plan de pagos, categorías, borrador del reparto y políticas, con vectores de referencia.
- **Contrato** (revisión 12): gastos, saldos, categorías, etiquetas, perfiles y ajustes; `expenses.create` es `offline: true`.
- **Esquema**: `expenses/0003_ledger_tags_profiles` (etiquetas, perfiles, libro mayor, búsqueda), con sus políticas RLS.
- **Servidor**: servicios con permisos, estado del hogar, eventos con actividad y asiento en la misma transacción.
- **Núcleo** (mínimo): `getModuleSettings` y `setModuleSettings`; el texto de un error de módulo sale de `<módulo>.errors.<CODE>`; `@date-fns/tz` (del catálogo) pasa a `dependencies` del servidor.
- **Web**: inicio con filtros en la URL, alta, detalle, edición, saldos, categorías, etiquetas, ajustes y dos widgets; las entradas secundarias de Gastos aparecen en la navegación.
- **CI**: el trabajo de extremo a extremo ejecuta `pnpm db:seed`.

## Fuera de alcance

- Ticket y OCR (`ITEMIZED` no se admite como entrada), liquidaciones, presupuestos, recurrentes, importación, exportación y analítica: cambios siguientes.
- Herramientas MCP, proveedor de costes y tutores (v1); la aplicación; `fogarr import-killbill`.
- Adjuntos del gasto: ningún requisito de este corte los exige; al borrar un gasto se desenlazan los que tenga.

## Tareas

- [x] Dominio puro con pruebas de tabla y de propiedad (Σ partes = importe).
- [x] Esquemas y contrato; `API_REVISION` 12; `openapi.json`.
- [x] Migración, tipos y clasificación de tablas.
- [x] Servicios, rutas y pruebas de integración (aislamiento, permisos, invariantes, concurrencia).
- [x] *Hooks* compartidos y pantallas web; pruebas de extremo a extremo en escritorio y móvil.
- [x] `docs/spec`, `AGENTS.md`, `CHANGELOG.md`, `packages/api/CHANGES.md` y `README.md` del módulo.

## Verificación

- `apps/server/src/expenses.int.test.ts` y la batería genérica de `households.int.test.ts` (todas las rutas de Gastos con datos reales).
- `packages/modules/expenses/src/domain/*.test.ts`; `apps/web/e2e/expenses/expenses.spec.ts`.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm db:types:check`, `pnpm test:int` y `pnpm test:e2e`.
