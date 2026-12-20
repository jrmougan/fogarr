import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ContactListInput } from "../contract/directory";
import { useCoreApi } from "./use-api-slice";

/** Filtros de la agenda; el cursor lo pone el *hook*. */
export type ContactFilters = Omit<ContactListInput, "cursor">;

/**
 * Agenda del hogar por nombre, paginada por cursor (`contract.core.contacts.list`, revisión 31,
 * RF-NUC-165). Sin `includeArchived`, sin los archivados. Con `enabled: false` no pide nada.
 */
export function useContacts(householdId: string, filters: ContactFilters = {}, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.contacts.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un contacto (`contract.core.contacts.get`). */
export function useContact(householdId: string, contactId: string) {
  const api = useCoreApi();
  return useQuery(api.contacts.get.queryOptions({ input: { householdId, contactId } }));
}

/**
 * Dónde se usa un contacto (`contract.core.contacts.usages`, RF-NUC-166 d y e): el total de
 * usos, también los que quien mira no ve, y los visibles agrupados por módulo.
 */
export function useContactUsages(householdId: string, contactId: string, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useQuery(api.contacts.usages.queryOptions({ input: { householdId, contactId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/**
 * Tras una escritura caducan la agenda, los nombres resueltos (las fichas que enlazan el
 * contacto lo pintan por su nombre, RF-NUC-166 c), los documentos (su emisor) y la actividad.
 */
function useInvalidateContacts() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.contacts.key() }),
      queryClient.invalidateQueries({ queryKey: api.entities.key() }),
      queryClient.invalidateQueries({ queryKey: api.documents.key() }),
      queryClient.invalidateQueries({ queryKey: api.activity.key() }),
    ]);
}

export function useCreateContact() {
  const api = useCoreApi();
  const onSuccess = useInvalidateContacts();
  return useMutation(api.contacts.create.mutationOptions({ onSuccess }));
}

/** Cambia SOLO los campos enviados; con `archived`, archiva o desarchiva. */
export function useUpdateContact() {
  const api = useCoreApi();
  const onSuccess = useInvalidateContacts();
  return useMutation(api.contacts.update.mutationOptions({ onSuccess }));
}

/**
 * Borra un contacto. Su ficha y sus usos se marcan caducados SIN volver a pedirlos: la
 * pantalla que los enseña sigue montada un momento y recibiría un 404.
 */
export function useRemoveContact() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.contacts.remove.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.contacts.get.key(), refetchType: "none" }),
          queryClient.invalidateQueries({ queryKey: api.contacts.usages.key(), refetchType: "none" }),
          queryClient.invalidateQueries({ queryKey: api.contacts.list.key() }),
          queryClient.invalidateQueries({ queryKey: api.entities.key() }),
          queryClient.invalidateQueries({ queryKey: api.documents.key() }),
          queryClient.invalidateQueries({ queryKey: api.activity.key() }),
        ]),
    }),
  );
}
