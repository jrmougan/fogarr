# Sincronización por revisión y réplica de Listas (servidor)

- **Estado:** aplicado (PR #78)

## Por qué

Sin `GET …/sync` la aplicación solo enseña sin conexión las listas que precargó. La réplica
completa de Listas es condición para apagar killbill. Este cambio entrega el servidor, el
contrato y la lógica pura del cliente; la base SQLite y las pantallas van aparte.

## RF afectados

- `RF-NUC-161`: se implementa en el servidor.
- `RF-NUC-55`: lo que aporta `providers.sync` queda definido y comprobado.
- `RF-LIS-16`: CA1, la parte de `recordChange`.
- `RF-LIS-17` y `RF-LIS-18`: lógica pura de la réplica; falta la aplicación.

## Alcance

- **Esquema**: `core/0014_sync` (suelo del registro en `core_household.syncFloorRevision`,
  destinatarios en `core_sync_change.audience`, índices) y `lists/0003_sync_snapshot_index`.
- **Contrato** (aditivo): `core.sync.pull`, `GET …/sync?scope=&since=&cursor=&limit=`.
- **`@/core/sync`**: `recordChange(s)`, lectura incremental e instantánea, `resetSyncLog` y el
  trabajo diario `core.sync.prune`.
- **Listas**: `listsSyncProvider` y todas sus escrituras anotadas (servicios, herramientas MCP,
  lista predeterminada y baja de un miembro).
- **Cliente, puro**: `@fogarr/core/lib/replica` (aplicar páginas) y
  `@fogarr/module-lists/domain/replica` (proyección con la cola de escrituras encima).
- **Restaurar una copia** invalida los cursores de todos los dispositivos.

## Cómo funciona

- **Orden.** La revisión se reserva con un `UPDATE` de la fila del hogar, bloqueada hasta
  confirmar: las revisiones se confirman en su orden, y ninguna aparece por debajo de un cursor
  entregado.
- **Contención.** Ese bloqueo pone en fila las escrituras sincronizables del mismo hogar. Se toma
  al final de la transacción, una vez y con todos los cambios: dura poco y no hay interbloqueos.
- **Contenido.** El registro solo dice qué cambió. Los datos se cargan al servir, con la
  visibilidad de ese momento; lo que el miembro no ve llega como `DELETE` sin datos.
- **Privacidad.** Cada cambio lleva sus destinatarios: quienes veían la entidad antes o la ven
  después. De una lista privada ajena no llega ni el identificador. A quien se une no se le entrega nada
  anotado antes de entrar (`core_member.syncFloorRevision`).
- **Instantánea.** Por páginas sin transacción larga; todas devuelven la revisión inicial, y lo
  que cambie entretanto llega en la primera incremental.
- **Purga.** A los 90 días se borran los cambios y sube el suelo: un cursor anterior recibe
  `reset: true`. Compactar respeta los destinatarios.
- **No olvidar ninguna escritura.** En las pruebas de integración, unos disparadores rechazan al
  confirmar toda fila replicada que cambie sin su `recordChange`; otra prueba recorre el código.

## Decisiones conservadoras

Aceptadas por el usuario el 2026-12-20.


1. El número de revisión es del hogar entero: un miembro puede notar que sube sin recibir nada
   (una escritura en una privada ajena). No dice qué, de quién ni dónde.
2. Cada escritura de un elemento anota también su lista, porque cambia la `revision` de ésta.
3. Una lista replicada no lleva recuentos: se calculan en local.
4. Los disparadores que vigilan el registro existen solo en las pruebas: en producción, un olvido
   daría una réplica atrasada, no una escritura rechazada.
5. Páginas de hasta 1000 cambios.

## Fuera de alcance

- La aplicación: tablas `r_lists_*`, `sync_state`, cuándo sincroniza y las pantallas.
- Tiempo real (SSE), secciones, pasillos propios e historial.
- Los demás módulos, que son `queue`.

## Tareas

- [x] Migraciones, tipos y contrato.
- [x] `@/core/sync`, purga y restauración.
- [x] Listas: proveedor y anotación de todas las escrituras.
- [x] Lógica pura del cliente.
- [x] Pruebas de concurrencia, visibilidad, aislamiento y cobertura de escrituras.
- [x] Textos de `docs/spec` (RF-NUC-161, `03-listas.md` §6.6 y `07` §8.3), tras el PR #71.

## Verificación

- `core/sync/sync.int.test.ts`: orden con transacciones cruzadas, cursores, purga y restauración.
- `lists-sync.int.test.ts`: la réplica reconstruida coincide con la lectura directa de cada
  miembro tras operaciones concurrentes; visibilidad, bajas y aislamiento.
- `modules/sync-coverage.test.ts`: ningún fichero escribe una tabla replicada sin anotarlo.
- `replica.test.ts` en `packages/core` y en `packages/modules/lists`.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de Listas.
