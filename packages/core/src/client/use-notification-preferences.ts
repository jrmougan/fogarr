import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HouseholdNotificationPreferences, NotificationPreferences, NotificationPreferencesSetInput } from "../contract";
import { useCoreApi } from "./use-api-slice";

/** Función pura: las preferencias con un cambio aplicado. Lo que el cambio no nombra se queda igual. */
export function applyPreferenceChange(preferences: NotificationPreferences, change: NotificationPreferencesSetInput): NotificationPreferences {
  const apply = (household: HouseholdNotificationPreferences): HouseholdNotificationPreferences => ({
    ...household,
    muted: change.muted ?? household.muted,
    rows: household.rows.map((row) => {
      const next = change.rows?.find((candidate) => candidate.scope === row.scope);
      return next ? { ...row, push: next.push ?? row.push, email: next.email ?? row.email, chat: next.chat ?? row.chat } : row;
    }),
  });
  return { ...preferences, households: preferences.households.map((household) => (household.householdId === change.householdId ? apply(household) : household)) };
}

/**
 * Mis preferencias de avisos (`contract.core.notificationPreferences.get`, RF-NUC-94), con los cambios
 * que aún se están guardando ya aplicados: si uno falla, deja de verse sin tocar los demás.
 */
export function useNotificationPreferences() {
  const api = useCoreApi();
  const pending = useMutationState({
    filters: { mutationKey: api.notificationPreferences.set.mutationKey(), status: "pending" },
    select: (mutation) => mutation.state.variables as NotificationPreferencesSetInput,
  });
  const query = useQuery(api.notificationPreferences.get.queryOptions({ input: {}, staleTime: 0 }));
  return { ...query, data: query.data ? pending.reduce(applyPreferenceChange, query.data) : undefined };
}

/** Cambia preferencias de un hogar. Los cambios se envían de uno en uno y en orden: el último que se pulsa es el que queda. */
export function useSetNotificationPreferences() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  const queryKey = api.notificationPreferences.get.queryKey({ input: {} });
  return useMutation(
    api.notificationPreferences.set.mutationOptions({
      scope: { id: "core.notificationPreferences" },
      onSuccess: async (saved) => {
        // Una lectura empezada antes de guardar traería lo de antes.
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData(queryKey, (previous) =>
          previous ? { ...previous, households: previous.households.map((household) => (household.householdId === saved.householdId ? saved : household)) } : previous,
        );
      },
      // Sin respuesta no se sabe si se guardó.
      onError: () => void queryClient.invalidateQueries({ queryKey }),
    }),
  );
}
