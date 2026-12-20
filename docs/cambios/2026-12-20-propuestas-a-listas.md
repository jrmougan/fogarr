# Propuestas a listas: servicio del núcleo y puerto `listTarget`

- **Estado:** aplicado (PR #83)

## Por qué

Mascotas, Vehículos y Mantenimiento querrán dejar en la lista de la compra lo que se acaba (el
pienso, la sal, un filtro) sin conocer Listas y sin que nada entre solo en una lista (`0014`, L-8).
Hace falta la pieza común antes del primer módulo nuevo (fase 6a). Criterio de salida: «una
propuesta confirmada añade un solo elemento a la lista».

## RF afectados

- `RF-NUC-170`: se implementa en el servidor (proponer, con o sin aceptar a la vez, retirar).
  La franja en la ficha de origen queda para cada módulo (no hay ninguno).
- `RF-NUC-171`: se implementa en el servidor y la web; en la aplicación, solo los *hooks*.
- `RF-LIS-36`: se implementa en el servidor y la web (CA1 a CA8); CA9 por diseño.
- `RF-NUC-134` y `RF-NUC-161`: se amplían (las propuestas se exportan y se replican).

## Alcance

- **Esquema**: `core/0019_list_proposals` (`core_list_proposal`, una sola pendiente por
  `dedupeKey`).
- **Contrato** (revisión 34): `listProposals.list`, `.accept` y `.dismiss`; tipo `listProposal`
  en el ámbito `lists` de `/sync`.
- **Servidor**: `@/core/list-proposals` (`propose`, `proposeFrom`, `withdraw` y las tres rutas);
  `providers.listTarget` de Listas, que añade el elemento con las reglas de cualquier alta;
  eventos `core.listProposal.*` sin auditar; `listProposals` en `core.json`.
- **Web**: franja «N propuestas» en el índice y el detalle de Listas y diálogo de confirmación.
- **Pruebas**: una fuente de mentira (`@/core/testing/list-proposer`) hace de módulo de origen.

## Fuera de alcance

- La aplicación (pantallas y franja): la hace el mantenedor; los *hooks* ya existen.
- Herramientas MCP: ningún requisito las pide.
- Cerrar el ciclo al marcar el elemento (futuro, RF-NUC-171 g).

## Decisiones conservadoras (confirmadas el 2026-12-21)

1. **Reintento tras perder la respuesta.** Confirmar no va por la cola (CA9) ni guarda
   `Idempotency-Key`. Un segundo `accept` responde 409 `PROPOSAL_ALREADY_DECIDED` con
   `data: { status, decidedByYou }`: los clientes tratan `decidedByYou` como éxito. Nunca se
   añade un segundo elemento.
2. **Sin permiso de lectura** de Listas, `list` responde vacío (no 403); decidir sin
   `lists.item.create`, 403. Descartar exige el mismo permiso que confirmar.
3. **Lista no destino** (no existe, privada ajena, archivada, no de compra) y «sin ninguna
   lista»: 404 `LIST_NOT_FOUND`, como CA4.
4. **Réplica**: se replican solo las pendientes, para todo el hogar que lee Listas; decidida o
   retirada, llega como retirada. `item` y `source` se calculan por quien lee.
5. **Exportación**: sin `dedupeKey`; si el elemento creado no se exporta (lista privada de otro),
   la propuesta sale sin él.
6. **Filtro por origen** en `list` (`sourceModule`, `sourceType`, `sourceId`): ampliación para la
   ficha de origen.
7. **`propose` con `accept`**: con la `proposalId` que la persona veía, si otro la decidió, 409 y
   nada más; sin pendiente, crea otra (es otra intención) y el reintento lo cubre la
   `Idempotency-Key` de la ruta del módulo, que debe ser `offline: true`.
8. **`dedupeKey` por módulo de origen**: la misma clave en dos módulos son dos propuestas.
9. **Cantidad libre** («2 sacos»): Listas la separa en cantidad y unidad; si no puede, la pone
   delante de la nota del elemento, para no perderla (`splitProposedQuantity`).

## Tareas

- [x] Migración, contrato, puerto y eventos.
- [x] Servicio del núcleo, rutas, réplica y exportación, con pruebas de integración.
- [x] Proveedor `listTarget` de Listas y su réplica, con pruebas.
- [x] *Hooks* y web (franja y diálogo), con e2e.
- [x] `docs/spec`, `docs/arquitectura` y `AGENTS.md` al día.

## Verificación

- Pruebas que citan `RF-NUC-170`, `RF-NUC-171` y `RF-LIS-36`: dos confirmaciones a la vez
  añaden un elemento; reintento propio, 409 con `decidedByYou`; privadas, archivadas, permisos,
  otro hogar, Listas desactivado, réplica y exportación.
- `pnpm check`, `pnpm build`, `pnpm test:int` y el e2e de propuestas en verde.
