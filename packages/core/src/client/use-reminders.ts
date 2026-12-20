import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReminderListInput } from "../contract/schemas";
import { useCoreApi } from "./use-api-slice";

/** Filtros de la lista; el cursor lo pone el *hook*. */
export type ReminderFilters = Omit<ReminderListInput, "cursor">;

/**
 * Recordatorios del hogar, paginados por cursor (`contract.core.reminders.list`, revisión 27).
 * Sin `status`, los pendientes por vencimiento. El título llega ya traducido. Con
 * `status: "UNCONFIRMED"` (revisión 31), las tomas sin confirmar, de la más antigua a la más
 * reciente; con `inCalendar: true`, solo las que salen en «Próximamente». `enabled: false` no
 * pide nada (p. ej. una sección que no se ve).
 */
export function useReminders(householdId: string, filters: ReminderFilters = {}, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.reminders.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un recordatorio (`contract.core.reminders.get`). */
export function useReminder(householdId: string, reminderId: string) {
  const api = useCoreApi();
  return useQuery(api.reminders.get.queryOptions({ input: { householdId, reminderId } }));
}

/** Tras una escritura caducan todas las lecturas de recordatorios, la agenda y la actividad. */
function useInvalidateReminders() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.reminders.key() }),
      queryClient.invalidateQueries({ queryKey: api.calendar.key() }),
      queryClient.invalidateQueries({ queryKey: api.activity.key() }),
    ]);
}

export function useCreateReminder() {
  const api = useCoreApi();
  const onSuccess = useInvalidateReminders();
  return useMutation(api.reminders.create.mutationOptions({ onSuccess }));
}

export function useUpdateReminder() {
  const api = useCoreApi();
  const onSuccess = useInvalidateReminders();
  return useMutation(api.reminders.update.mutationOptions({ onSuccess }));
}

/**
 * Borra un recordatorio manual. Su detalle se marca caducado SIN volver a pedirlo: la pantalla
 * que lo enseña sigue montada un momento y recibiría un 404.
 */
export function useRemoveReminder() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.reminders.remove.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.reminders.get.key(), refetchType: "none" }),
          queryClient.invalidateQueries({ queryKey: api.reminders.list.key() }),
          queryClient.invalidateQueries({ queryKey: api.calendar.key() }),
        ]),
    }),
  );
}

/** Marca como hecho; con `completedOn`, un día anterior. */
export function useCompleteReminder() {
  const api = useCoreApi();
  const onSuccess = useInvalidateReminders();
  return useMutation(api.reminders.complete.mutationOptions({ onSuccess }));
}

export function useSkipReminder() {
  const api = useCoreApi();
  const onSuccess = useInvalidateReminders();
  return useMutation(api.reminders.skip.mutationOptions({ onSuccess }));
}

/** Pospone los avisos hasta un día (`YYYY-MM-DD`, a las 09:00 del hogar) o un instante. */
export function useSnoozeReminder() {
  const api = useCoreApi();
  const onSuccess = useInvalidateReminders();
  return useMutation(api.reminders.snooze.mutationOptions({ onSuccess }));
}
