import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

// Administración de la instancia (`contract.core.admin…`, revisión 44; solo la web, con sesión de
// quien administra). A cualquier otra persona, la API le responde 404 en todas.

/** Cada cuánto se vuelve a pedir la lista de copias mientras se hace una. */
export const ADMIN_BACKUP_POLL_MS = 3_000;

/**
 * Confirma con la contraseña a quien administra. Las acciones delicadas responden 403
 * `CONFIRMATION_REQUIRED` sin una confirmación reciente en esta sesión. Quien la usa llama a
 * `reset()` al terminar: la contraseña no se queda en la caché de mutaciones.
 */
export function useConfirmAdmin() {
  const api = useCoreApi();
  return useMutation(api.adminConfirmation.confirm.mutationOptions({ gcTime: 0 }));
}

/** Cuentas de la instancia, por nombre. `q` busca en el nombre y el correo. */
export function useAdminUsers(q: string) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.adminUsers.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: 0,
    }),
  );
}

export function useAdminUser(userId: string) {
  const api = useCoreApi();
  return useQuery(api.adminUsers.get.queryOptions({ input: { userId }, staleTime: 0 }));
}

/**
 * Crea una cuenta. La respuesta es la ÚNICA que lleva su enlace: quien la usa lo guarda en el
 * estado de su pantalla y llama a `reset()`; con `gcTime: 0` no queda en la caché de mutaciones.
 */
export function useCreateAdminUser() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.adminUsers.create.mutationOptions({
      gcTime: 0,
      // Sin esperar a la relectura: el enlace se enseña en cuanto llega.
      onSuccess: () => void queryClient.invalidateQueries({ queryKey: api.adminUsers.key() }),
    }),
  );
}

/** Genera un enlace de un solo uso para fijar la contraseña. Se trata como el de `useCreateAdminUser`. */
export function useCreateAdminResetLink() {
  const api = useCoreApi();
  return useMutation(api.adminUsers.createResetLink.mutationOptions({ gcTime: 0 }));
}

/** Desactiva o reactiva, da o quita la administración, o quita el segundo factor: un cambio cada vez. */
export function useUpdateAdminUser() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.adminUsers.update.mutationOptions({
      onSuccess: async ({ user }) => {
        // Quien deja de administrar ya no puede releer nada de `/admin`: solo cambia su sesión.
        if (user.isSelf && !user.isInstanceAdmin) return queryClient.invalidateQueries({ queryKey: api.me.key() });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: api.adminUsers.key() }),
          queryClient.invalidateQueries({ queryKey: api.adminDevices.key() }),
        ]);
      },
    }),
  );
}

/** Aviso de prueba por Telegram a una cuenta. Que no salga es una respuesta, no un error. */
export function useSendTestChat() {
  return useMutation(useCoreApi().adminUsers.testChat.mutationOptions());
}

/** Dispositivos vinculados de una cuenta. */
export function useAdminDevices(userId: string) {
  const api = useCoreApi();
  return useQuery(api.adminDevices.list.queryOptions({ input: { userId }, staleTime: 0 }));
}

export function useRevokeAdminDevice() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.adminDevices.revoke.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.adminDevices.key() }),
          queryClient.invalidateQueries({ queryKey: api.adminUsers.key() }),
        ]),
    }),
  );
}

/** Hogares de la instancia, el más reciente primero. Nada de su contenido. */
export function useAdminHouseholds() {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.adminHouseholds.list.infiniteOptions({
      input: (cursor: string | undefined) => (cursor ? { cursor } : {}),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: 0,
    }),
  );
}

/** Fija la cuota de adjuntos de un hogar o, con `null`, le deja la de la instancia. */
export function useUpdateAdminHousehold() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.adminHouseholds.update.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.adminHouseholds.key() }),
          // Los ajustes de ese hogar enseñan su cuota.
          queryClient.invalidateQueries({ queryKey: api.households.get.key() }),
        ]),
    }),
  );
}

export function useAdminSettings() {
  const api = useCoreApi();
  return useQuery(api.adminSettings.get.queryOptions({ input: {}, staleTime: 0 }));
}

export function useSetAdminSettings() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.adminSettings.set.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.adminSettings.key() }),
          // `me.canCreateHouseholds` y la cuota de cada hogar dependen de estos ajustes.
          queryClient.invalidateQueries({ queryKey: api.me.key() }),
          queryClient.invalidateQueries({ queryKey: api.households.get.key() }),
        ]),
    }),
  );
}

/**
 * Copias que hay y resultado de la última. Se relee sola mientras haya una en
 * marcha, salvo la pedida en `giveUpOn`: la que ya ha tardado demasiado.
 */
export function useAdminBackups(options: { giveUpOn: string | null }) {
  const api = useCoreApi();
  return useQuery(
    api.adminBackups.list.queryOptions({
      input: {},
      staleTime: 0,
      refetchInterval: (query) => {
        const pending = query.state.data?.pending;
        return pending && pending.requestedAt !== options.giveUpOn ? ADMIN_BACKUP_POLL_MS : false;
      },
    }),
  );
}

/** Pide una copia. Se relee también si falla: puede haber otra en marcha que esta pantalla no conocía. */
export function useRunAdminBackup() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.adminBackups.run.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: api.adminBackups.key() }) }));
}

/** Envía un correo de prueba a quien lo pide. Salga o no, el estado del correo cambia. */
export function useSendTestMail() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.adminMail.test.mutationOptions({ onSettled: () => void queryClient.invalidateQueries({ queryKey: api.adminStatus.key() }) }));
}

/** Estado del sistema. No se sondea: se vuelve a pedir a mano o al volver a la ventana. */
export function useInstanceStatus() {
  const api = useCoreApi();
  return useQuery(api.adminStatus.get.queryOptions({ input: {}, staleTime: 0 }));
}
