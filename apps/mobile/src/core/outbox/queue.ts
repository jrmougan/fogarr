// Cola de escrituras de la aplicación (RF-NUC-162; 05-clientes-y-api.md, apartado 6.4). Puro:
// la tabla `outbox` (SQLite), los ficheros pendientes, el envío, el reloj y la aleatoriedad
// entran por parámetro, así que se prueba en Node contra un SQLite real y contra el servidor.
//
// - Una sola cola; solo procedimientos `offline: true` del contrato.
// - Cada escritura lleva su `Idempotency-Key` (aleatoria, generada al encolar y guardada con
//   ella): un reenvío tras una respuesta perdida no duplica nada.
// - Se vacía EN ORDEN y de una en una. Un fallo pasajero de un hogar para su cola (lo que va
//   detrás espera, para no adelantar escrituras) pero no la de los demás hogares. Una
//   escritura `FAILED` no frena a las siguientes (pendiente de confirmar).
// - Pasajeros (sin red, 5xx, 408, 425, 429, 401 tras renovar, 409 «en curso»): reintento con
//   espera creciente (5 s, 10 s, 20 s… hasta 15 min) o la que pida el servidor. Vaciar «a la
//   fuerza» (al recuperar la red o volver a primer plano) no espera.
// - 404: se descarta sin molestar. Otros 4xx (validación, permiso, 409 «clave reutilizada»):
//   `FAILED` con su motivo, sin reintento automático; «Reintentar» o «Descartar» a mano.
// - `DEVICE_REVOKED`: se vacía la cola entera y sus ficheros (RF-NUC-157).
// - Nada de la cola lleva credenciales, y la cola no registra nada.
// - Lo que aún está en la cola (pendiente o enviándose) es lo que la interfaz pinta como cambio
//   optimista (`entries`); una escritura `FAILED` o descartada deja de pintarse y la lectura
//   siguiente del servidor corrige lo que se vea.
import type { OutboxCounts, OutboxDisplay, OutboxEntry, OutboxTable } from "@/core/db";
import { isOfflineProcedure } from "@fogarr/api/client";
import { classifyFailure, retryDelayMs } from "./classify";
import { newEntryId, newIdempotencyKey, type RandomBytes } from "./keys";

/** El procedimiento de la subida de adjuntos: el único que hoy lleva fichero. */
export const UPLOAD_PROCEDURE = "core.attachments.upload";

/** Lo que la cola necesita de los ficheros pendientes (`PendingFileStore` de `@/core/db`). */
export interface OutboxFiles {
  adopt(sourceUri: string, name: string): Promise<string>;
  remove(uri: string): Promise<void>;
  prune(keep: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

/** Envía UNA escritura y devuelve la respuesta del servidor. Lanza el error de la API (o de la red) si no sale bien. */
export type OutboxDispatch = (entry: OutboxEntry, progress: (fraction: number) => void) => Promise<unknown>;

export interface EnqueueInput {
  householdId: string;
  /** Procedimiento `offline: true` del contrato («core.attachments.upload»). */
  procedure: string;
  /** Entrada del procedimiento, sin el fichero. */
  input: Record<string, unknown>;
  /** Fichero que se sube (solo con `core.attachments.upload`); la cola guarda una copia. */
  attachment?: { uri: string; mimeType: string; name: string; extension: string };
  /** Qué hacer cuando el servidor confirme (`OutboxDispatch` lo resuelve). */
  purpose?: string;
  /** Qué es, para «Pendientes» («Añadir «Leche»»). No viaja al servidor. */
  display?: OutboxDisplay;
}

export interface FlushResult {
  sent: number;
  failed: number;
  discarded: number;
  /** Pendientes que esperan su turno (espera creciente o un fallo anterior del mismo hogar). */
  waiting: number;
  revoked: boolean;
}

export interface OutboxSnapshot {
  entries: OutboxEntry[];
  counts: OutboxCounts;
  /** Fracción enviada de lo que se está subiendo, por elemento. */
  progress: Record<string, number>;
}

export interface Outbox {
  enqueue(input: EnqueueInput): Promise<OutboxEntry>;
  /** Vacía lo que toca. `force`: sin esperar a la espera creciente (red recuperada, primer plano). */
  flush(options?: { force?: boolean }): Promise<FlushResult>;
  /** «Reintentar»: la escritura vuelve a pendiente ya. */
  retry(id: string): boolean;
  /** «Descartar»: sale de la cola y se borra su fichero. No con la escritura enviándose. */
  discard(id: string): Promise<boolean>;
  /** Vacía la cola y borra todos sus ficheros (revocación, desvincular). */
  clear(): Promise<void>;
  /** Al arrancar: lo que quedó «enviando» vuelve a pendiente y se borran ficheros huérfanos. */
  recover(): Promise<void>;
  /** Estado para la interfaz: el MISMO objeto mientras nada cambie (`useSyncExternalStore`). */
  snapshot(): OutboxSnapshot;
  /** Cuándo vence la primera espera (ms desde la época), o `null` si no hay nada que esperar. */
  nextWakeAt(): number | null;
  subscribe(listener: () => void): () => void;
  /** Deja de enviar (la pantalla que la usa se desmonta); `start` la reanuda. */
  stop(): void;
  start(): void;
}

export interface OutboxOptions {
  table: OutboxTable;
  files: OutboxFiles;
  dispatch: OutboxDispatch;
  random: RandomBytes;
  now?: () => number;
  /** Comprobación de `offline: true` (por defecto, la del contrato). */
  isOffline?: (procedure: string) => boolean;
  /** La cola se vació por revocación (la conexión hace el resto: credenciales, base local). */
  onRevoked?: () => void;
  /**
   * El servidor confirmó una escritura: se llama con su respuesta ANTES de sacarla de la cola,
   * para que quien pinta el cambio optimista lo dé por bueno sin un parpadeo. Un fallo aquí
   * no cambia nada de la cola.
   */
  onSent?: (entry: OutboxEntry, result: unknown) => void;
}

const EMPTY_COUNTS: OutboxCounts = { pending: 0, sending: 0, failed: 0, total: 0 };

export function createOutbox(options: OutboxOptions): Outbox {
  const { table, files, dispatch, random } = options;
  const now = options.now ?? (() => Date.now());
  const isOffline = options.isOffline ?? isOfflineProcedure;
  const iso = () => new Date(now()).toISOString();
  const listeners = new Set<() => void>();
  const progress = new Map<string, number>();
  let running: Promise<FlushResult> | null = null;
  let rerun: { force: boolean } | null = null;
  /** Revocado: la cola se vació y no vuelve a enviar nunca. */
  let revoked = false;
  let paused = false;
  const halted = () => revoked || paused;
  let cached: OutboxSnapshot | null = null;

  const notify = () => {
    cached = null;
    for (const listener of listeners) listener();
  };

  /** Lecturas tolerantes: tras una revocación la base local puede estar ya cerrada y borrada. */
  function safely<T>(read: () => T, fallback: T): T {
    try {
      return read();
    } catch {
      return fallback;
    }
  }

  async function removeFile(uri: string | null): Promise<void> {
    if (!uri) return;
    await files.remove(uri).catch(() => undefined);
  }

  async function clear(): Promise<void> {
    const uris = safely(() => table.clear(), [] as string[]);
    for (const uri of uris) await removeFile(uri);
    await files.clear().catch(() => undefined);
    progress.clear();
    notify();
  }

  async function runOnce(force: boolean, result: FlushResult): Promise<void> {
    const blocked = new Set<string>();
    for (const listed of safely(() => table.list(), [] as OutboxEntry[])) {
      if (halted()) return;
      if (listed.status !== "PENDING" || blocked.has(listed.householdId)) {
        if (listed.status === "PENDING") result.waiting += 1;
        continue;
      }
      if (!force && listed.nextAttemptAt && Date.parse(listed.nextAttemptAt) > now()) {
        blocked.add(listed.householdId);
        result.waiting += 1;
        continue;
      }
      if (!safely(() => table.markSending(listed.id, iso()), false)) continue;
      const entry: OutboxEntry = { ...listed, status: "SENDING" };
      notify();
      try {
        const response = await dispatch(entry, (fraction) => {
          progress.set(entry.id, fraction);
          notify();
        });
        try {
          options.onSent?.(entry, response);
        } catch {
          // Lo pinta la interfaz; la escritura ya está en el servidor.
        }
        safely(() => table.remove(entry.id), undefined);
        await removeFile(entry.attachmentLocalUri);
        result.sent += 1;
      } catch (error) {
        const verdict = classifyFailure(error);
        if (verdict.kind === "revoked") {
          revoked = true;
          result.revoked = true;
          progress.delete(entry.id);
          await clear();
          options.onRevoked?.();
          return;
        }
        if (verdict.kind === "discard") {
          safely(() => table.remove(entry.id), undefined);
          await removeFile(entry.attachmentLocalUri);
          result.discarded += 1;
        } else if (verdict.kind === "transient") {
          const wait = retryDelayMs(entry.attempts + 1, verdict.retryAfterMs);
          const at = iso();
          safely(
            () =>
              table.markRetry(entry.id, {
                code: verdict.code,
                status: verdict.status,
                nextAttemptAt: new Date(now() + wait).toISOString(),
                at,
              }),
            undefined,
          );
          blocked.add(entry.householdId);
          result.waiting += 1;
        } else {
          safely(() => table.markFailed(entry.id, verdict.code, verdict.status, iso()), undefined);
          result.failed += 1;
        }
      } finally {
        progress.delete(entry.id);
        notify();
      }
    }
  }

  function flush({ force = false }: { force?: boolean } = {}): Promise<FlushResult> {
    if (running) {
      // Ya se está vaciando: se repasa otra vez al terminar (lo encolado mientras tanto).
      rerun = { force: force || (rerun?.force ?? false) };
      return running;
    }
    const result: FlushResult = { sent: 0, failed: 0, discarded: 0, waiting: 0, revoked: false };
    running = (async () => {
      let pass: { force: boolean } | null = { force };
      while (pass && !halted()) {
        rerun = null;
        result.waiting = 0;
        await runOnce(pass.force, result);
        pass = rerun;
      }
      return result;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    async enqueue(input) {
      if (revoked) throw new Error("La cola de escrituras está cerrada");
      if (!isOffline(input.procedure)) throw new Error(`No se puede encolar ${input.procedure}: no es un procedimiento offline`);
      if (input.attachment && input.procedure !== UPLOAD_PROCEDURE) throw new Error("Solo la subida de adjuntos lleva fichero");
      if (!input.attachment && input.procedure === UPLOAD_PROCEDURE) throw new Error("La subida de adjuntos necesita un fichero");
      const id = newEntryId(random);
      const idempotencyKey = newIdempotencyKey(random);
      const localUri = input.attachment ? await files.adopt(input.attachment.uri, `${id}.${input.attachment.extension}`) : null;
      try {
        table.insert({
          id,
          householdId: input.householdId,
          procedure: input.procedure,
          input: input.input,
          idempotencyKey,
          createdAt: iso(),
          attachmentLocalUri: localUri,
          attachmentMimeType: input.attachment?.mimeType ?? null,
          attachmentName: input.attachment?.name ?? null,
          purpose: input.purpose ?? null,
          display: input.display ?? null,
        });
      } catch (error) {
        await removeFile(localUri);
        throw error;
      }
      notify();
      const entry = table.get(id);
      if (!entry) throw new Error("La escritura no se ha guardado en la cola");
      return entry;
    },
    flush,
    retry(id) {
      const entry = safely(() => table.get(id), null);
      if (!entry || entry.status === "SENDING") return false;
      // Con «clave reutilizada» la misma clave fallaría siempre: esa escritura estrena otra.
      const fresh = entry.lastErrorCode === "IDEMPOTENCY_KEY_REUSED" ? { idempotencyKey: newIdempotencyKey(random) } : {};
      const changed = safely(() => table.resetForRetry(id, { at: iso(), ...fresh }), false);
      notify();
      return changed;
    },
    async discard(id) {
      const entry = safely(() => table.get(id), null);
      if (!entry || entry.status === "SENDING") return false;
      safely(() => table.remove(id), undefined);
      await removeFile(entry.attachmentLocalUri);
      notify();
      return true;
    },
    clear,
    async recover() {
      safely(() => table.releaseSending(iso()), 0);
      await files.prune(safely(() => table.attachmentUris(), [] as string[])).catch(() => undefined);
      notify();
    },
    snapshot() {
      cached ??= {
        entries: safely(() => table.list(), [] as OutboxEntry[]),
        counts: safely(() => table.counts(), EMPTY_COUNTS),
        progress: Object.fromEntries(progress),
      };
      return cached;
    },
    nextWakeAt() {
      let earliest: number | null = null;
      for (const entry of safely(() => table.list(), [] as OutboxEntry[])) {
        if (entry.status !== "PENDING") continue;
        const at = entry.nextAttemptAt ? Date.parse(entry.nextAttemptAt) : now();
        earliest = earliest === null ? at : Math.min(earliest, at);
      }
      return earliest;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      paused = true;
    },
    start() {
      paused = false;
    },
  };
}
