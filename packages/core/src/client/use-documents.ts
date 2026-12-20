import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocumentListInput } from "../contract/directory";
import { useCoreApi } from "./use-api-slice";

/** Filtros del archivador; el cursor lo pone el *hook*. */
export type DocumentFilters = Omit<DocumentListInput, "cursor">;

/**
 * Archivador del hogar (`contract.core.documents.list`, revisión 31, RF-NUC-76): documentos y
 * adjuntos con rol `document` o `invoice` de las entidades de los módulos, de lo más reciente a
 * lo más antiguo. Con `subjectModule`, `subjectType` y `subjectId`, los de UNA entidad (RF-NUC-167).
 */
export function useDocuments(householdId: string, filters: DocumentFilters = {}, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.documents.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un documento con sus ficheros (`contract.core.documents.get`). */
export function useDocument(householdId: string, documentId: string, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useQuery(api.documents.get.queryOptions({ input: { householdId, documentId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/**
 * Tras una escritura caducan el archivador, los adjuntos (los ficheros del documento), los
 * recordatorios (el de caducidad, RF-NUC-75), los usos de los contactos (el emisor), los
 * nombres resueltos y la actividad.
 */
function useInvalidateDocuments() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.documents.key() }),
      queryClient.invalidateQueries({ queryKey: api.attachments.key() }),
      queryClient.invalidateQueries({ queryKey: api.reminders.key() }),
      queryClient.invalidateQueries({ queryKey: api.contacts.usages.key() }),
      queryClient.invalidateQueries({ queryKey: api.entities.key() }),
      queryClient.invalidateQueries({ queryKey: api.activity.key() }),
    ]);
}

/** Crea un documento con ficheros YA subidos (`attachmentIds`). */
export function useCreateDocument() {
  const api = useCoreApi();
  const onSuccess = useInvalidateDocuments();
  return useMutation(api.documents.create.mutationOptions({ onSuccess }));
}

/** Cambia lo enviado; `attachmentIds` sustituye el conjunto de ficheros; `archived` archiva o desarchiva. */
export function useUpdateDocument() {
  const api = useCoreApi();
  const onSuccess = useInvalidateDocuments();
  return useMutation(api.documents.update.mutationOptions({ onSuccess }));
}

/** Borra un documento. Su detalle se marca caducado SIN volver a pedirlo (recibiría un 404). */
export function useRemoveDocument() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.documents.remove.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.documents.get.key(), refetchType: "none" }),
          queryClient.invalidateQueries({ queryKey: api.documents.list.key() }),
          queryClient.invalidateQueries({ queryKey: api.attachments.key() }),
          queryClient.invalidateQueries({ queryKey: api.reminders.key() }),
          queryClient.invalidateQueries({ queryKey: api.contacts.usages.key() }),
          queryClient.invalidateQueries({ queryKey: api.entities.key() }),
          queryClient.invalidateQueries({ queryKey: api.activity.key() }),
        ]),
    }),
  );
}
