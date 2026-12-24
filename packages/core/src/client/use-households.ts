import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActivityListInput } from "../contract/schemas";
import { useCoreApi } from "./use-api-slice";

/** Hogares en los que el usuario es miembro activo (`contract.core.households.list`). */
export function useHouseholds() {
  const api = useCoreApi();
  return useQuery(api.households.list.queryOptions({ input: {} }));
}

/** Hogar, miembro actual, módulos y permisos efectivos (`contract.core.households.get`). */
export function useHousehold(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.households.get.queryOptions({ input: { householdId } }));
}

/** Módulos del hogar y su estado (`contract.core.modules.list`). */
export function useHouseholdModules(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.modules.list.queryOptions({ input: { householdId } }));
}

/** Miembros del hogar por antigüedad (`contract.core.members.list`). */
export function useMembers(householdId: string, options: { includeInactive?: boolean } = {}) {
  const api = useCoreApi();
  return useQuery(api.members.list.queryOptions({ input: { householdId, includeInactive: options.includeInactive ?? false } }));
}

/**
 * Permiso efectivo del miembro actual. Solo sirve para ocultar o desactivar controles:
 * la evaluación real ocurre siempre en el servidor.
 */
export function useCan(householdId: string, permission: string): boolean {
  const { data } = useHousehold(householdId);
  return data?.permissions.includes(permission) ?? false;
}

/**
 * Tras una escritura del núcleo cambia lo que devuelven varias lecturas a la vez (el hogar,
 * su lista de miembros, sus módulos, los permisos, `me`): se dan todas por caducadas. La
 * promesa se resuelve cuando las consultas en pantalla ya se han vuelto a leer.
 */
function useInvalidateCore(): () => Promise<void> {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.key() });
}

/** Crea un hogar (`contract.core.households.create`). */
export function useCreateHousehold() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.households.create.mutationOptions({ onSuccess: invalidate }));
}

/** Guarda MI panel y MI barra inferior en el hogar (`contract.core.members.setPreferences`, revisión 54). */
export function useSetMemberPreferences() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.members.setPreferences.mutationOptions({ onSuccess: invalidate }));
}

/** Cambia nombre, zona horaria, idioma o icono (`contract.core.households.update`). */
export function useUpdateHousehold() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.households.update.mutationOptions({ onSuccess: invalidate }));
}

/** Archiva o reabre el hogar (`contract.core.households.setStatus`). */
export function useSetHouseholdStatus() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.households.setStatus.mutationOptions({ onSuccess: invalidate }));
}

/** Convierte un grupo en hogar (`contract.core.households.setType`). */
export function useSetHouseholdType() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.households.setType.mutationOptions({ onSuccess: invalidate }));
}

/** Pasa la propiedad a otro miembro (`contract.core.households.transferOwnership`): yo quedo como `ADMIN`. Lleva la contraseña: `gcTime: 0`. */
export function useTransferOwnership() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.households.transferOwnership.mutationOptions({ gcTime: 0, onSuccess: invalidate }));
}

/**
 * Cierra el hogar y lo deja a la espera de borrarse (`contract.core.households.remove`). La entrada lleva la contraseña: con `gcTime: 0`
 * no se queda en la caché de mutaciones. No relee nada: quien la usa sale del hogar y vacía la caché,
 * o las consultas de la pantalla abierta responderían 404.
 */
export function useRemoveHousehold() {
  const api = useCoreApi();
  return useMutation(api.households.remove.mutationOptions({ gcTime: 0 }));
}

/** Mis hogares a la espera de borrarse (`contract.core.householdRemovals.list`). Solo con sesión web. */
export function useHouseholdRemovals() {
  const api = useCoreApi();
  return useQuery(api.householdRemovals.list.queryOptions({ input: {}, staleTime: 0 }));
}

/** Recupera un hogar a la espera de borrarse (`contract.core.householdRemovals.restore`). */
export function useRestoreHousehold() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.householdRemovals.restore.mutationOptions({ onSuccess: invalidate }));
}

/** Añade un miembro sin cuenta (`contract.core.members.create`). */
export function useCreateMember() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.members.create.mutationOptions({ onSuccess: invalidate }));
}

/** Cambia el nombre o el rol de un miembro (`contract.core.members.update`). La entrada puede llevar la contraseña. */
export function useUpdateMember() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.members.update.mutationOptions({ gcTime: 0, onSuccess: invalidate }));
}

/** Salir del hogar (sobre uno mismo) o expulsar a un miembro (`contract.core.members.remove`). */
export function useRemoveMember() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.members.remove.mutationOptions({ gcTime: 0, onSuccess: invalidate }));
}

/** Activa o desactiva un módulo en el hogar (`contract.core.modules.set`). */
export function useSetModule() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.modules.set.mutationOptions({ onSuccess: invalidate }));
}

/** Invitaciones del hogar (`contract.core.invites.list`); nunca traen el token. */
export function useInvites(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.invites.list.queryOptions({ input: { householdId } }));
}

/** Crea un enlace de invitación (`contract.core.invites.create`): la respuesta trae el token, una vez. */
export function useCreateInvite() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.invites.create.mutationOptions({ onSuccess: invalidate }));
}

/** Revoca una invitación (`contract.core.invites.revoke`). */
export function useRevokeInvite() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.invites.revoke.mutationOptions({ onSuccess: invalidate }));
}

/**
 * Vista previa de una invitación (`contract.core.invites.preview`): no consume usos. No se
 * guarda entre visitas (`gcTime: 0`): la respuesta depende de si hay sesión.
 */
export function useInvitePreview(token: string) {
  const api = useCoreApi();
  return useQuery(api.invites.preview.queryOptions({ input: { token }, staleTime: 0, gcTime: 0, retry: false }));
}

/** Canjea una invitación con la sesión abierta (`contract.core.invites.claim`). */
export function useClaimInvite() {
  const api = useCoreApi();
  const invalidate = useInvalidateCore();
  return useMutation(api.invites.claim.mutationOptions({ onSuccess: invalidate }));
}

/** Crea una cuenta (`contract.core.registration.register`). No abre sesión. */
export function useRegister() {
  const api = useCoreApi();
  return useMutation(api.registration.register.mutationOptions());
}

export interface ActivityFilters {
  module?: ActivityListInput["module"];
  member?: string;
  ref?: { moduleId: NonNullable<ActivityListInput["refModule"]>; entityType: string; entityId: string };
  limit?: number;
}

const activityInput = (householdId: string, filters: ActivityFilters) => ({
  householdId,
  ...(filters.module ? { module: filters.module } : {}),
  ...(filters.member ? { member: filters.member } : {}),
  ...(filters.ref ? { refModule: filters.ref.moduleId, refType: filters.ref.entityType, refId: filters.ref.entityId } : {}),
  ...(filters.limit ? { limit: filters.limit } : {}),
});

/**
 * Actividad del hogar, de la más reciente a la más antigua (`contract.core.activity.list`,
 * revisión 8). El resumen de cada entrada llega ya traducido.
 */
export function useActivity(householdId: string, filters: ActivityFilters = {}) {
  const api = useCoreApi();
  return useQuery(api.activity.list.queryOptions({ input: activityInput(householdId, filters) }));
}

/** Lo mismo, por páginas: la página de actividad (RF-NUC-111) y la cronología de una ficha (RF-NUC-112). */
export function useActivityPages(householdId: string, filters: ActivityFilters = {}, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.activity.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ ...activityInput(householdId, filters), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      enabled: options.enabled ?? true,
    }),
  );
}
