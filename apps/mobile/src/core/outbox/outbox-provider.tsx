import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ApiClient, ApiQueryUtils } from "@fogarr/api/client";
import type { Attachment } from "@fogarr/core/contract";
import { extensionFor, nativeUploadTransport, uploadAttachment, type UploadFile } from "@/core/attachments";
import { useConnection, type LocalStorage, type SendWithToken } from "@/core/auth";
import type { OutboxDisplay, OutboxEntry } from "@/core/db";
import { CORE_PURPOSES, createOutboxDispatcher, type PurposeHandler } from "./dispatch";
import { onForeground, onReconnect, secureRandom } from "./native";
import { createOutbox, UPLOAD_PROCEDURE, type Outbox, type OutboxSnapshot } from "./queue";

export interface EnqueueUploadInput {
  householdId: string;
  file: UploadFile;
  title?: string;
  /** Qué hacer con el adjunto cuando el servidor lo confirme (`core.profileImage`…). */
  purpose?: string;
  /** Datos del destino (a qué gasto va la foto…): se guardan con la escritura, no viajan en la subida. */
  target?: Record<string, string | boolean | null>;
  /** Qué es, para «Pendientes». */
  display?: OutboxDisplay;
}

export interface EnqueueInput {
  householdId: string;
  /** Procedimiento `offline: true` del contrato («lists.items.check»). */
  procedure: string;
  /** Entrada del procedimiento, tal cual la define el contrato. */
  input: Record<string, unknown>;
  /** Qué es, para «Pendientes». */
  display?: OutboxDisplay;
}

/** Lo que recibe quien pinta un cambio optimista cuando el servidor lo confirma. */
export interface SentContext {
  entry: OutboxEntry;
  /** Respuesta del servidor, con el esquema de salida del procedimiento. */
  result: unknown;
  queryClient: QueryClient;
  api: ApiQueryUtils;
}

/** Lo aportan los módulos (`MobileModuleManifest.outbox.onSent`): un fallo no afecta a la cola. */
export type SentHandler = (context: SentContext) => void;

export interface OutboxControls extends OutboxSnapshot {
  /** `false` sin emparejar o si la base local no se pudo abrir: no se puede encolar. */
  active: boolean;
  /**
   * Encola una escritura `offline: true` (con su `Idempotency-Key`) y la intenta enviar ya. Lo
   * que está en la cola es el cambio optimista que pinta la interfaz hasta que el servidor
   * responde.
   */
  enqueue(input: EnqueueInput): Promise<OutboxEntry>;
  /** Encola una subida (copia el fichero) y la intenta enviar ya. */
  enqueueUpload(input: EnqueueUploadInput): Promise<OutboxEntry>;
  /**
   * Sube ya, por la cola, y devuelve el adjunto (para leer un ticket nada más hacer la foto). Si
   * la subida no sale al primer intento, se retira de la cola y lanza el motivo
   * (`OutboxWaitError`, con la forma de un error de la API): no queda nada a medias.
   */
  uploadNow(input: Omit<EnqueueUploadInput, "purpose" | "target">): Promise<Attachment>;
  retry(id: string): void;
  discard(id: string): Promise<boolean>;
  /** «Enviar ahora»: sin esperar a la espera creciente. */
  flushNow(): void;
}

const INACTIVE: OutboxControls = {
  active: false,
  entries: [],
  counts: { pending: 0, sending: 0, failed: 0, total: 0 },
  progress: {},
  enqueue: () => Promise.reject(new Error("La cola de escrituras no está disponible")),
  enqueueUpload: () => Promise.reject(new Error("La cola de escrituras no está disponible")),
  uploadNow: () => Promise.reject(new Error("La cola de escrituras no está disponible")),
  retry: () => {},
  discard: async () => false,
  flushNow: () => {},
};

/** Una subida como escritura de la cola: el título y el destino van en su entrada, el fichero aparte. */
function uploadWrite(input: EnqueueUploadInput) {
  return {
    householdId: input.householdId,
    procedure: UPLOAD_PROCEDURE,
    input: { householdId: input.householdId, ...(input.title ? { title: input.title } : {}), ...(input.target ? { target: input.target } : {}) },
    attachment: { ...input.file, extension: extensionFor(input.file.mimeType) },
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.display ? { display: input.display } : {}),
  };
}

const OutboxContext = createContext<OutboxControls>(INACTIVE);

/** La cola de escrituras de este dispositivo: contenido, contador y acciones (RF-NUC-162). */
export function useOutbox(): OutboxControls {
  return useContext(OutboxContext);
}

/**
 * Cola de escrituras (RF-NUC-162): con el dispositivo emparejado, crea la cola sobre la base
 * local del servidor y la vacía al abrir la aplicación, al recuperar la conexión, al volver a
 * primer plano y cuando vence la espera de un reintento. Va dentro de la conexión y de la API.
 * `purposes`: destinos de subida que aportan los módulos (se suman a los del núcleo).
 * `onSent`: lo que hacen los módulos cuando el servidor confirma una escritura suya.
 */
export function OutboxProvider({
  children,
  purposes,
  onSent,
}: {
  children: ReactNode;
  purposes?: Readonly<Record<string, PurposeHandler>>;
  onSent?: SentHandler;
}) {
  const { status, blocked, client, api, storage, authorized, server, requestHeaders } = useConnection();
  if (status !== "paired" || blocked || !client || !api || !storage || !authorized || !server) {
    return <OutboxContext.Provider value={INACTIVE}>{children}</OutboxContext.Provider>;
  }
  return (
    <ActiveOutbox
      key={server.serverId}
      client={client}
      api={api}
      onSent={onSent}
      storage={storage}
      authorized={authorized}
      serverUrl={server.url}
      requestHeaders={requestHeaders}
      purposes={purposes}
    >
      {children}
    </ActiveOutbox>
  );
}

interface ActiveOutboxProps {
  children: ReactNode;
  client: ApiClient;
  api: ApiQueryUtils;
  onSent: SentHandler | undefined;
  storage: LocalStorage;
  authorized: (send: SendWithToken) => Promise<Response>;
  serverUrl: string;
  requestHeaders: Record<string, string>;
  purposes: Readonly<Record<string, PurposeHandler>> | undefined;
}

function ActiveOutbox({ children, client, api, onSent, storage, authorized, serverUrl, requestHeaders, purposes }: ActiveOutboxProps) {
  const queryClient = useQueryClient();
  const [wakeAt, setWakeAt] = useState<number | null>(null);

  const outbox: Outbox = useMemo(
    () =>
      createOutbox({
        table: storage.db.outbox,
        files: storage.files,
        random: secureRandom,
        ...(onSent ? { onSent: (entry: OutboxEntry, result: unknown) => onSent({ entry, result, queryClient, api }) } : {}),
        dispatch: createOutboxDispatcher({
          client,
          purposes: { ...purposes, ...CORE_PURPOSES },
          upload: async (entry, file, progress) => {
            const title = (entry.input as { title?: unknown }).title;
            const { attachment } = await uploadAttachment({
              serverUrl,
              householdId: entry.householdId,
              idempotencyKey: entry.idempotencyKey,
              file,
              ...(typeof title === "string" ? { title } : {}),
              headers: requestHeaders,
              transport: nativeUploadTransport,
              authorized,
              onProgress: progress,
            });
            return attachment;
          },
        }),
      }),
    [api, authorized, client, onSent, purposes, queryClient, requestHeaders, serverUrl, storage],
  );
  const snapshot = useSyncExternalStore(outbox.subscribe, outbox.snapshot);

  const flush = useCallback(
    (force: boolean) => {
      void outbox.flush({ force }).then((result) => {
        // Lo confirmado puede cambiar lo que enseñan las consultas (la imagen de perfil…), y lo
        // fallido o descartado deja de pintarse como cambio optimista: se vuelve a leer.
        if (result.sent + result.failed + result.discarded > 0) void queryClient.invalidateQueries();
        setWakeAt(outbox.nextWakeAt());
      });
    },
    [outbox, queryClient],
  );

  // Al montar (abrir la aplicación o emparejar): recuperar lo que quedó a medias y vaciar; y
  // vaciar otra vez al recuperar la conexión y al volver a primer plano. Al desmontar, la cola
  // deja de enviar (`start` la reanuda si se vuelve a montar, como con efectos dobles).
  useEffect(() => {
    outbox.start();
    void outbox.recover().then(() => flush(true));
    const stopReconnect = onReconnect(() => flush(true));
    const stopForeground = onForeground(() => flush(true));
    return () => {
      stopReconnect();
      stopForeground();
      outbox.stop();
    };
  }, [flush, outbox]);

  // Reintento automático cuando vence la espera del primero que espera.
  useEffect(() => {
    if (wakeAt === null) return;
    const timer = setTimeout(() => flush(false), Math.max(500, wakeAt - Date.now()));
    return () => clearTimeout(timer);
  }, [flush, wakeAt]);

  const controls = useMemo<OutboxControls>(
    () => ({
      active: true,
      ...snapshot,
      enqueue: async (input) => {
        const entry = await outbox.enqueue({
          householdId: input.householdId,
          procedure: input.procedure,
          input: input.input,
          ...(input.display ? { display: input.display } : {}),
        });
        flush(false);
        return entry;
      },
      enqueueUpload: async (input) => {
        const entry = await outbox.enqueue(uploadWrite(input));
        flush(false);
        return entry;
      },
      uploadNow: async (input) => {
        const entry = await outbox.enqueue(uploadWrite(input));
        // Se espera ANTES de enviar: la respuesta no se puede perder entre una cosa y otra.
        const done = outbox.waitFor(entry.id);
        // Quien sube ahora está esperando delante de la pantalla: sin esperar a ninguna espera creciente.
        flush(true);
        try {
          return (await done) as Attachment;
        } catch (error) {
          await outbox.discard(entry.id);
          throw error;
        }
      },
      retry: (id) => {
        if (outbox.retry(id)) flush(false);
      },
      discard: (id) => outbox.discard(id),
      flushNow: () => flush(true),
    }),
    [flush, outbox, snapshot],
  );
  return <OutboxContext.Provider value={controls}>{children}</OutboxContext.Provider>;
}
