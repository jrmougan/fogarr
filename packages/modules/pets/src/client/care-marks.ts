import type { Today, TodayItem, UnconfirmedDose } from "../domain/types";

// Marcas en curso sobre lo que dijo el servidor (RF-MAS-42 y RF-MAS-102), sin React. Una marca no toca la
// caché: se pinta ENCIMA de ella, así que si el envío falla basta con quitarla y la fila vuelve a como estaba.

export type TodayLog = NonNullable<TodayItem["log"]>;

export interface CareMark {
  /** Lo marcado; `null`: se está deshaciendo. */
  result: { status: string; log: TodayLog } | null;
  /** Una toma sin confirmar, para seguir enseñándola: «Hoy» no trae las de otros días una vez marcadas. */
  dose: UnconfirmedDose | null;
  /** Cuándo contestó el servidor; `null` mientras se envía. */
  confirmedAt: number | null;
}
export type CareMarks = Readonly<Record<string, CareMark>>;

/** Una toma sin confirmar que se ha marcado en esta sesión: sigue a la vista para poder deshacerla. */
export interface SettledDose {
  key: string;
  dose: UnconfirmedDose;
  status: string;
  log: TodayLog;
}

export interface TodayView {
  date: string;
  items: TodayItem[];
  /** De la más antigua a la más reciente. */
  unconfirmed: UnconfirmedDose[];
  settled: SettledDose[];
}

/** El mismo instante puede venir escrito de dos formas («Z», «.000Z»): la clave es una sola. */
export const doseKey = (medicationId: string, scheduledAt: string): string => `dose:${medicationId}:${new Date(scheduledAt).toISOString()}`;
export const unconfirmedKey = (dose: Pick<UnconfirmedDose, "medicationId" | "scheduledAt">): string => doseKey(dose.medicationId, dose.scheduledAt);
export const itemKey = (item: Pick<TodayItem, "id" | "kind" | "medicationId" | "scheduledAt">): string => (item.kind === "DOSE" && item.medicationId !== null && item.scheduledAt !== null ? doseKey(item.medicationId, item.scheduledAt) : item.id);

/** Una marca confirmada manda hasta que llega una lectura posterior: desde ahí, lo que diga el servidor. */
const isCurrent = (mark: CareMark, readAt: number): boolean => mark.confirmedAt === null || readAt < mark.confirmedAt;

const isDone = (item: TodayItem): boolean => item.log !== null;

/** Lo leído con las marcas encima. `readAt`: de cuándo es la lectura; se repite cada poco, así que vale también como «ahora». */
export function applyMarks(today: Today, marks: CareMarks, readAt: number): TodayView {
  const current = Object.fromEntries(Object.entries(marks).filter(([, mark]) => isCurrent(mark, readAt)));

  const unconfirmed = new Map(today.unconfirmedDoses.map((dose) => [unconfirmedKey(dose), dose]));
  for (const [key, mark] of Object.entries(current)) {
    if (mark.result) unconfirmed.delete(key);
    else if (mark.dose) unconfirmed.set(key, mark.dose);
  }

  const items = today.items
    .flatMap((item): TodayItem[] => {
      const mark = current[itemKey(item)];
      if (!mark) return [item];
      if (mark.result) return [{ ...item, status: mark.result.status === "SKIPPED" ? "SKIPPED" : "DONE", log: mark.result.log }];
      // Sin su registro, un cuidado suelto deja de existir; lo demás vuelve a estar por hacer.
      if (item.kind === "EXTRA") return [];
      return [{ ...item, status: item.scheduledAt !== null && Date.parse(item.scheduledAt) <= readAt ? "LATE" : "PENDING", log: null }];
    })
    .filter((item) => !unconfirmed.has(itemKey(item)));

  const shown = new Set(items.filter(isDone).map(itemKey));
  const settled = Object.entries(marks).flatMap(([key, mark]): SettledDose[] => (mark.result && mark.dose && !unconfirmed.has(key) && !shown.has(key) ? [{ key, dose: mark.dose, ...mark.result }] : []));

  const byTime = (a: UnconfirmedDose, b: UnconfirmedDose) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt);
  return { date: today.date, items, unconfirmed: [...unconfirmed.values()].sort(byTime), settled: settled.sort((a, b) => byTime(a.dose, b.dose)) };
}

/** Lo que queda por hacer hoy, para el resumen y el panel. */
export const pendingItems = (view: Pick<TodayView, "items">): TodayItem[] => view.items.filter((item) => !isDone(item));
