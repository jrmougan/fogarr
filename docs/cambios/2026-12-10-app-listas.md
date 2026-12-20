# Listas en la aplicación (primer corte de la fase 4)

- **Estado:** aplicado (PR #38)

## Por qué

killbill no se apaga hasta que la aplicación tenga Listas y Gastos (`0008`, punto 6). Hoy
Listas en la aplicación es «Abrir en la web» y el supermercado sin cobertura
(`05-clientes-y-api.md`, apartado 6.5) no funciona.

## RF afectados

- `RF-LIS-01`, `RF-LIS-02`, `RF-LIS-03`, `RF-LIS-07`, `RF-LIS-09`, `RF-LIS-10`: llegan a la aplicación.
- `RF-LIS-14`, `RF-LIS-15`, `RF-LIS-32`: también, con las mismas reglas que la web.
- `RF-LIS-17` (v1): en parte. CA2 y CA3 sí; CA1 (réplica de todas las listas) se sustituye de momento por caché + precarga.
- `RF-LIS-18` (v1): en parte. Añadir, marcar, desmarcar, editar y borrar elementos sin conexión, con cambio optimista; reordenar no.
- `RF-LIS-30` (v1): widget «Listas» del panel nativo, sin «Asignado a mí».
- Ningún requisito cambia: `03-listas.md` solo precisa el estado real.

## Alcance

- **Contrato y servidor: nada.** Los procedimientos de elementos ya eran `offline: true` y `items.create` ya aceptaba el `id` del cliente. Sin subir `API_REVISION`.
- **Aplicación, núcleo:**
  - Caché de TanStack Query persistida en SQLite (tabla `query_cache`, 7 días, descartada si cambia `API_REVISION`), restaurada de forma síncrona al abrir la base. Se borra con la base al desvincular.
  - TanStack conectado a la red (`expo-network`) y al primer plano.
  - La cola gana `display` (texto de «Pendientes») y `onSent`, que entrega la respuesta antes de sacar la escritura. Los manifiestos declaran `outbox.onSent`.
- **Aplicación, Listas:**
  - Índice, detalle por pasillos con captura rápida, hoja de edición, borrado con «Deshacer», acciones de lista (con conexión), archivadas y widget.
  - Detalle y archivadas en la pila del hogar, fuera de las pestañas; la URL es la misma.
- **Cambio optimista sin copiar datos:** lo que se ve es la instantánea en caché + las escrituras `PENDING`/`SENDING` de la cola aplicadas en orden (`data/pending-writes.ts`, puro). Una escritura `FAILED` o descartada deja de aplicarse: esa es la reversión. Al confirmar, `onSent` aplica la respuesta del servidor a la caché para que no parpadee.
- **Todas las escrituras de elementos van por la cola, también con conexión.** Hay un solo camino, ordenado con lo que se hizo sin red.

### Lectura sin conexión: caché, no réplica

La réplica (`r_lists_*`, `GET …/sync`, `recordChange`, RF-NUC-161) exige un servicio del núcleo del servidor que no existe y toca todas las escrituras de Listas. Es un cambio grande en sí mismo y conviene revisarlo aparte. Este corte usa el nivel `cache`, más la precarga: el índice y el widget piden la instantánea de cada lista activa (máximo 30), así que se abren sin conexión aunque no se hubieran abierto. Lo que no cubre:

- una lista creada por otro mientras no había red;
- la desaparición inmediata de una lista que deja de ser visible (desaparece al refrescar el índice; su instantánea caduca a los 7 días);
- la sincronización incremental (se pide la instantánea entera cada 15 s con la lista abierta).

Cuando exista `/sync`, la capa `data/` cambia de fuente sin tocar las pantallas.

## Fuera de alcance

Gastos en la aplicación, tiempo real (SSE), réplica y `/sync`, reordenar, modo compra, sugerencias, gestos de deslizar, respuesta háptica y `flash-list` (módulos nativos nuevos que exigirían otra compilación de desarrollo), avatares, «editar» en «Pendientes», la lista predeterminada al crear un hogar, migración definitiva.

## Decisiones confirmadas (2026-12-20)

1. Caché + precarga en lugar de réplica en este corte. **Confirmada (2026-12-10)**: la réplica queda en v1.
2. Límite de precarga: 30 listas, la instantánea completa de cada una.
3. Escrituras de elementos siempre por la cola, también con conexión.
4. Sin gestos, háptica ni `flash-list` hasta la siguiente compilación nativa.
5. Sondeo de 15 s de la lista abierta (el de la web es de 10 s); el índice, 10 s como la web.
6. *Abierta.* El widget enseña las 5 primeras listas, como el de la web (la especificación dice 3 con pendientes y «Asignado a mí»).

## Tareas

- [x] Núcleo: `query_cache`, persistencia y restauración, red y primer plano, `display` y `onSent` en la cola.
- [x] Listas: `data/` (optimista, vista, *hooks*), componentes, pantallas, rutas, widget y manifiesto.
- [x] Textos `lists.app.*` y `lists.outbox.*` en `es`.
- [x] Pruebas unitarias y de integración.
- [x] `docs/spec/03-listas.md`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`.

## Verificación

- `jest-expo`: agrupación, permisos, optimista y reversión, RF-LIS-18 CA6 con la cola real, persistencia de la caché.
- `src/integration/lists.int.test.ts` contra el servidor compilado:
  - una lista privada no llega a otro miembro y su escritura encolada se descarta;
  - añadir y marcar sin red llega una sola vez aunque se pierda una respuesta (`Idempotent-Replayed`);
  - conflictos: marcado ajeno, campos distintos, borrado y lista archivada.
- `pnpm check`, `pnpm build`, `pnpm test:int`, `pnpm --filter @fogarr/mobile test:int` y `npx expo export --platform ios`.
- Manual en el simulador, cortando la red del Mac.
