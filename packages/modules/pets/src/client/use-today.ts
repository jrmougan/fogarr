import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { LogCareInput, LogDoseInput, TodayItem, UnconfirmedDose } from "../domain/types";
import { usePetsApi } from "./api";
import { applyMarks, itemKey, unconfirmedKey, type CareMark, type CareMarks, type TodayLog, type TodayView } from "./care-marks";
import { useInvalidatePets } from "./use-invalidate";

// «Hoy» (RF-MAS-42, RF-MAS-46 y RF-MAS-102), sin interfaz y común a los dos clientes: lo que toca, marcarlo de
// un toque con respuesta optimista, y deshacer.

/** Cada cuánto se vuelve a leer con la pestaña a la vista: sustituye al tiempo real, que el núcleo no tiene. */
export const TODAY_POLL_MS = 30_000;

/** Cómo acabó el último envío de una fila. `already`: otra persona (u otra pestaña) se había adelantado. */
export type MarkOutcome = { kind: "already"; status: string; log: TodayLog } | { kind: "error"; error: unknown };

/** Marcar y deshacer. `key` identifica la fila: `itemKey`, `unconfirmedKey` o una propia de quien lo usa. */
export interface CareActions {
  logDose(key: string, input: LogDoseInput, dose?: UnconfirmedDose): Promise<boolean>;
  logCare(key: string, input: LogCareInput): Promise<boolean>;
  /** `dose`: la toma programada que vuelve a quedar sin confirmar. */
  undo(key: string, target: { kind: "DOSE" | "CARE"; logId: string; dose?: UnconfirmedDose }): Promise<boolean>;
  isSending(key: string): boolean;
  /** ¿Se ha marcado o deshecho en esta pantalla? */
  isTouched(key: string): boolean;
  outcome(key: string): MarkOutcome | undefined;
}

/** Un reintento de la MISMA marca repite su `id` y su clave: si la primera llegó, el servidor lo reconoce. */
interface Attempt {
  signature: string;
  id: string;
  idempotencyKey: string;
  /** El primer toque: un reintento envía lo mismo. */
  at: string;
}

const isNotFound = (error: unknown): boolean => typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;

/** Las marcas de una pantalla y cómo se envían. `memberId`: quien mira. */
export function useCareMarks(householdId: string, memberId: string): { marks: CareMarks; actions: CareActions } {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  const [marks, setMarks] = useState<CareMarks>({});
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, MarkOutcome>>>({});
  // El segundo toque llega antes de que React vuelva a pintar: el cerrojo no puede ser estado.
  const sending = useRef(new Set<string>());
  const attempts = useRef(new Map<string, Attempt>());

  const put = (key: string, mark: CareMark) => setMarks((current) => ({ ...current, [key]: mark }));
  const drop = (key: string) => setMarks(({ [key]: _dropped, ...rest }) => rest);
  const settle = (key: string, outcome: MarkOutcome | null) =>
    setOutcomes(({ [key]: _previous, ...rest }) => (outcome ? { ...rest, [key]: outcome } : rest));

  /** `previous`: la marca que había, que vuelve si el envío falla. */
  async function send(key: string, optimistic: CareMark, request: () => Promise<{ mark: CareMark; outcome: MarkOutcome | null }>): Promise<boolean> {
    if (sending.current.has(key)) return false;
    sending.current.add(key);
    const previous = marks[key];
    settle(key, null);
    put(key, optimistic);
    let sent = false;
    try {
      const { mark, outcome } = await request();
      put(key, mark);
      settle(key, outcome);
      sent = true;
    } catch (error) {
      if (previous) put(key, previous);
      else drop(key);
      settle(key, { kind: "error", error });
    } finally {
      sending.current.delete(key);
    }
    // También tras un error: quizá lo que falló es que la fila ya no es como se veía.
    await invalidate();
    return sent;
  }

  function attemptFor(key: string, input: object): Attempt {
    const signature = JSON.stringify(input);
    const known = attempts.current.get(key);
    if (known?.signature === signature) return known;
    const attempt = { signature, id: createId(), idempotencyKey: createId(), at: new Date().toISOString() };
    attempts.current.set(key, attempt);
    return attempt;
  }

  function log(key: string, input: LogDoseInput | LogCareInput, dose: UnconfirmedDose | null, call: (attempt: Attempt) => Promise<TodayLog & { status: string; alreadyLogged: boolean }>): Promise<boolean> {
    const attempt = attemptFor(key, input);
    const own: TodayLog = { id: attempt.id, loggedAt: input.loggedAt ?? attempt.at, loggedByMemberId: memberId, notes: input.notes ?? null, canUndo: false };
    return send(key, { result: { status: input.status, log: own }, dose, confirmedAt: null }, async () => {
      const { status, id, loggedAt, loggedByMemberId, notes, canUndo, alreadyLogged } = await call(attempt);
      attempts.current.delete(key);
      const saved: TodayLog = { id, loggedAt, loggedByMemberId, notes, canUndo };
      return {
        mark: { result: { status, log: saved }, dose, confirmedAt: Date.now() },
        outcome: alreadyLogged ? { kind: "already", status, log: saved } : null,
      };
    });
  }

  return {
    marks,
    actions: {
      // Con la hora del primer toque: si entretanto ha quedado sin confirmar, el servidor no la apunta a la prevista.
      logDose: (key, input, dose) => log(key, input, dose ?? null, ({ id, idempotencyKey, at }) => api.medicationDoses.create.call({ householdId, id, ...(input.status === "GIVEN" ? { loggedAt: at } : {}), ...input }, { context: { idempotencyKey } })),
      logCare: (key, input) => log(key, input, null, ({ id, idempotencyKey }) => api.careLogs.create.call({ householdId, id, ...input }, { context: { idempotencyKey } })),
      undo: (key, { kind, logId, dose }) =>
        send(key, { result: null, dose: dose ?? null, confirmedAt: null }, async () => {
          try {
            await (kind === "DOSE" ? api.medicationDoses.remove.call({ householdId, doseId: logId }) : api.careLogs.remove.call({ householdId, careLogId: logId }));
          } catch (error) {
            // Otra persona ya lo había deshecho: es justo lo que se pedía.
            if (!isNotFound(error)) throw error;
          }
          return { mark: { result: null, dose: dose ?? null, confirmedAt: Date.now() }, outcome: null };
        }),
      // Se deriva del estado (no del cerrojo) para que la fila se repinte.
      isSending: (key) => marks[key]?.confirmedAt === null,
      isTouched: (key) => marks[key] !== undefined,
      outcome: (key) => outcomes[key],
    },
  };
}

/** Marcar o deshacer una fila de «Hoy» o una toma sin confirmar. */
export interface RowActions {
  markItem(item: TodayItem, done: boolean): Promise<boolean>;
  undoItem(item: TodayItem): Promise<boolean>;
  /** `loggedAt`: la hora real, si no es ahora (RF-MAS-46 f). */
  markDose(dose: UnconfirmedDose, given: boolean, loggedAt?: string): Promise<boolean>;
  undoDose(dose: UnconfirmedDose, logId: string): Promise<boolean>;
}

/** La toma de una fila que no es de `date`. Marcada, el servidor deja de mandarla: se guarda para seguir enseñándola y poder deshacerla. */
function doseOfAnotherDay({ kind, medicationId, petId, petName, scheduledAt, title, detail }: TodayItem, date: string, timeZone: string): UnconfirmedDose | undefined {
  if (kind !== "DOSE" || medicationId === null || petId === null || scheduledAt === null || toPlainDate(new Date(scheduledAt), timeZone) === date) return undefined;
  return { medicationId, medicationName: title, dose: detail, petId, petName: petName ?? "", scheduledAt };
}

export function rowActions(actions: CareActions, date: string, timeZone: string): RowActions {
  return {
    markItem: (item, done) => {
      if (item.kind === "DOSE") return item.medicationId === null ? Promise.resolve(false) : actions.logDose(itemKey(item), { medicationId: item.medicationId, scheduledAt: item.scheduledAt, status: done ? "GIVEN" : "SKIPPED" }, doseOfAnotherDay(item, date, timeZone));
      if (item.careTaskId === null) return Promise.resolve(false);
      return actions.logCare(itemKey(item), { careTaskId: item.careTaskId, forDate: date, slot: item.time, status: done ? "DONE" : "SKIPPED" });
    },
    undoItem: (item) => (item.log === null ? Promise.resolve(false) : actions.undo(itemKey(item), { kind: item.kind === "DOSE" ? "DOSE" : "CARE", logId: item.log.id })),
    markDose: (dose, given, loggedAt) =>
      actions.logDose(unconfirmedKey(dose), { medicationId: dose.medicationId, scheduledAt: dose.scheduledAt, status: given ? "GIVEN" : "SKIPPED", ...(loggedAt ? { loggedAt } : {}) }, dose),
    undoDose: (dose, logId) => actions.undo(unconfirmedKey(dose), { kind: "DOSE", logId, dose }),
  };
}

/** Lo que pinta una lista de «Hoy»: las filas con sus marcas y cómo cambiarlas. */
export interface TodayBoard extends CareActions, RowActions {
  view: TodayView;
}

const polled = { staleTime: 0, refetchInterval: TODAY_POLL_MS, refetchOnWindowFocus: true } as const;

/** Rutinas y tomas de hoy y todas las tomas sin confirmar. Con `petId`, las de una mascota y las de todas. */
export function useToday(householdId: string, { memberId, timeZone, petId, enabled }: { memberId: string; timeZone: string; petId?: string; enabled?: boolean }) {
  const api = usePetsApi();
  // Sin fecha: «hoy» lo decide el servidor en la zona del hogar, también si la pestaña sigue abierta mañana.
  const query = useQuery(api.today.get.queryOptions({ input: { householdId, ...(petId ? { petId } : {}) }, ...polled, ...(enabled === undefined ? {} : { enabled }) }));
  const { marks, actions } = useCareMarks(householdId, memberId);
  const board: TodayBoard | null = query.data ? { view: applyMarks(query.data, marks, query.dataUpdatedAt), ...actions, ...rowActions(actions, query.data.date, timeZone) } : null;
  return { query, board };
}

/** Lo mismo con una sola medicación: su ficha, con las tomas de hoy y las sin confirmar. `today`: en la zona del hogar. */
export function useMedicationToday(householdId: string, medicationId: string, { memberId, timeZone, today }: { memberId: string; timeZone: string; today: string }) {
  const api = usePetsApi();
  const query = useQuery(api.medications.get.queryOptions({ input: { householdId, medicationId }, ...polled }));
  const { marks, actions } = useCareMarks(householdId, memberId);
  const board: TodayBoard | null = query.data
    ? { view: applyMarks({ date: today, items: query.data.today, unconfirmedDoses: query.data.unconfirmedDoses }, marks, query.dataUpdatedAt), ...actions, ...rowActions(actions, today, timeZone) }
    : null;
  return { query, board };
}
