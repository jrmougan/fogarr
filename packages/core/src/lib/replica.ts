// Réplica local de un ámbito sincronizado (RF-NUC-161; 05-clientes-y-api.md, apartado 6.3): la
// lógica del cliente, sin base de datos ni red. La aplicación guarda las filas en SQLite; aquí se
// decide qué pedir, qué escribir con cada página y cuándo la réplica está completa.
//
// CÓMO SE USA. Un solo ciclo a la vez por hogar y ámbito:
//
//   let state = syncStateFor(guardado, memberId);
//   for (;;) {
//     const page = await pull({ scope, ...nextSyncRequest(state) });
//     const plan = planSyncPage(state, page, tipos);
//     // En UNA transacción: upserts, deletes, el barrido si `sweep` y `plan.state`.
//     state = plan.state;
//     if (plan.done || plan.incoherent) break;
//   }
//
// La página se aplica sobre el MISMO estado con el que se pidió. Interrumpir el ciclo entre dos
// páginas es inocuo: el estado guardado dice por dónde seguir.
//
// MARCA Y BARRIDO. Cada fila lleva la generación con la que se escribió. Una instantánea usa una
// generación nueva y, SOLO al llegar su última página, se borran las filas de otra generación.
// Hasta entonces la réplica anterior sigue visible: una descarga cortada nunca la deja vacía.
//
// La cola de escrituras no es parte de la réplica: nada de lo que hay aquí la vacía.

/** Una página de `sync.pull`, en lo que hace falta (`SyncPage` del contrato es asignable). */
export interface ReplicaPage {
  revision: number;
  changes: readonly { entityType: string; id: string; op: "UPSERT" | "DELETE"; data?: unknown }[];
  hasMore: boolean;
  reset: boolean;
  nextCursor: string | null;
}

/** Por dónde va la réplica de un hogar y un ámbito. Se guarda como JSON, junto a sus filas. */
export interface SyncState {
  /** Miembro para el que se construyó: otro miembro ve otras entidades. */
  memberId: string;
  /** Última revisión aplicada (`since`); `null` si no hay réplica completa o se está rehaciendo. */
  revision: number | null;
  /** Generación con la que se escriben las filas. */
  generation: number;
  /** Instantánea a medias: por dónde sigue. */
  snapshot: { cursor: string } | null;
}

export const initialSyncState = (memberId: string): SyncState => ({ memberId, revision: null, generation: 0, snapshot: null });

/**
 * El estado con el que seguir. Si el guardado es de otro miembro (p. ej. quien salió del hogar y
 * volvió a entrar) se empieza de cero, conservando la generación para que el barrido retire las
 * filas anteriores. Pero esas filas podían ser privadas: en ese caso la aplicación las borra ya,
 * en la misma transacción en la que guarda este estado, sin esperar al barrido.
 */
export function syncStateFor(saved: SyncState | null | undefined, memberId: string): SyncState {
  if (!saved) return initialSyncState(memberId);
  return saved.memberId === memberId ? saved : { ...initialSyncState(memberId), generation: saved.generation };
}

/** Parámetros de la petición siguiente: seguir una instantánea, cambios desde una revisión, o empezar. */
export function nextSyncRequest(state: SyncState): { since?: number; cursor?: string } {
  if (state.snapshot) return { cursor: state.snapshot.cursor };
  return state.revision === null ? {} : { since: state.revision };
}

/**
 * Descarta la descarga a medias y obliga a pedir una instantánea nueva: para un 400 o 422 al
 * enviar un cursor, y cuando la aplicación empieza a guardar un tipo de entidad que antes
 * ignoraba o cambia el esquema local. Las filas no se tocan.
 */
export const restartSnapshot = (state: SyncState): SyncState => ({ ...state, revision: null, snapshot: null });

/**
 * ¿Ha dejado de existir el ámbito para este miembro? 404 (ya no es del hogar, o el módulo no está
 * activo) y 403 (su rol ya no puede leerlo): se borran las filas y el estado del ámbito.
 *
 * Se exige también el `code` de la API: el 404 de un proxy mal configurado no dice nada del hogar y
 * no puede borrar la copia. Un servidor anterior a `sync.pull` se descarta antes, por su revisión.
 *
 * Un 401 `DEVICE_REVOKED` no pasa por aquí: borra TODO lo local (réplicas, cola y ficheros), como
 * al desvincular. Cualquier otro error (sin red, 5xx, 429, 401 por renovar) conserva la réplica.
 */
export const isScopeGone = (error: { status: number; code?: string | undefined }): boolean =>
  (error.status === 404 && error.code === "NOT_FOUND") || (error.status === 403 && error.code === "FORBIDDEN");

/** Lo que hay que escribir, en una transacción y en este orden: `upserts`, `deletes`, barrido y `state`. */
export interface SyncPlan {
  upserts: { entityType: string; id: string; data: unknown }[];
  deletes: { entityType: string; id: string }[];
  /** Generación con la que se escriben los `upserts`. */
  generation: number;
  /** Borrar del ámbito las filas de una generación distinta de `generation`. */
  sweep: boolean;
  state: SyncState;
  /**
   * No quedan páginas. Tras una instantánea de varias, conviene otro ciclo: lo que cambió
   * mientras se descargaba tiene una revisión posterior y llega entonces.
   */
  done: boolean;
  /**
   * La respuesta no casa con lo que se pidió. No se escribe ninguna fila y el estado queda para
   * pedir una instantánea nueva, pero en OTRO ciclo: repetir ahora podría no acabar nunca.
   */
  incoherent: boolean;
}

/** Una página que no hace avanzar, o que no responde a la petición, no es de fiar. */
function isIncoherent(state: SyncState, page: ReplicaPage): boolean {
  // Dice que hay más, pero no por dónde seguir (barrer perdería lo que falta), o no avanza.
  if (page.reset) return (page.hasMore && page.nextCursor === null) || (state.snapshot !== null && page.nextCursor === state.snapshot.cursor);
  // Cambios sueltos en medio de una instantánea, o sin réplica sobre la que aplicarlos.
  if (state.snapshot !== null || state.revision === null) return true;
  return page.revision < state.revision || (page.hasMore && page.revision === state.revision);
}

const keyOf = (entityType: string, id: string) => `${entityType}\u0000${id}`;

/**
 * Qué escribir con una página. De varias entradas de una entidad vale la última; las de un tipo
 * que la aplicación no conoce se ignoran, igual que un `UPSERT` sin datos.
 */
export function planSyncPage(state: SyncState, page: ReplicaPage, knownEntityTypes: Iterable<string>): SyncPlan {
  if (isIncoherent(state, page)) {
    return { upserts: [], deletes: [], generation: state.generation, sweep: false, state: restartSnapshot(state), done: false, incoherent: true };
  }
  const known = new Set(knownEntityTypes);
  const latest = new Map<string, ReplicaPage["changes"][number]>();
  for (const change of page.changes) {
    if (known.has(change.entityType)) latest.set(keyOf(change.entityType, change.id), change);
  }
  const upserts: SyncPlan["upserts"] = [];
  const deletes: SyncPlan["deletes"] = [];
  for (const { entityType, id, op, data } of latest.values()) {
    if (op === "DELETE") deletes.push({ entityType, id });
    else if (data !== undefined) upserts.push({ entityType, id, data });
  }

  if (!page.reset) {
    return { upserts, deletes, generation: state.generation, sweep: false, state: { ...state, revision: page.revision }, done: !page.hasMore, incoherent: false };
  }
  const generation = state.snapshot ? state.generation : state.generation + 1;
  const complete = page.nextCursor === null;
  return {
    upserts,
    deletes,
    generation,
    sweep: complete,
    // Hasta la última página no hay revisión válida: con la réplica a medio reescribir, ni la
    // anterior ni la de la instantánea describen lo que hay guardado.
    state: {
      memberId: state.memberId,
      generation,
      revision: complete ? page.revision : null,
      snapshot: page.nextCursor === null ? null : { cursor: page.nextCursor },
    },
    done: complete,
    incoherent: false,
  };
}

// ---------------------------------------------------------------------------------------
// Implementación de referencia, en memoria: la usan las pruebas (también las del servidor) y
// dice qué tiene que hacer la de SQLite.

export interface ReplicaRow {
  entityType: string;
  id: string;
  data: unknown;
  generation: number;
}

/** Las filas de UN hogar y UN ámbito. */
export type ReplicaRows = Map<string, ReplicaRow>;

/** Ejecuta un plan sobre las filas (las modifica). El estado nuevo, `plan.state`, lo guarda quien llama. */
export function applyPlan(rows: ReplicaRows, plan: SyncPlan): void {
  for (const { entityType, id, data } of plan.upserts) rows.set(keyOf(entityType, id), { entityType, id, data, generation: plan.generation });
  for (const { entityType, id } of plan.deletes) rows.delete(keyOf(entityType, id));
  if (!plan.sweep) return;
  for (const [key, row] of rows) if (row.generation !== plan.generation) rows.delete(key);
}

/** Entidades de un tipo, por identificador. */
export function entitiesOf(rows: ReplicaRows, entityType: string): Map<string, unknown> {
  const entities = new Map<string, unknown>();
  for (const row of rows.values()) if (row.entityType === entityType) entities.set(row.id, row.data);
  return entities;
}
