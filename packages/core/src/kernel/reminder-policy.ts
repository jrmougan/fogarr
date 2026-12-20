import { addToPlainDate, comparePlainDate, isPlainDate, startOfDayUtc, toPlainDate, toPlainTime, todayIn, zonedInstant, type PlainDate } from "../lib/dates";

// Reglas puras de los recordatorios (docs/spec/01-nucleo.md, apartado 3.9): cuándo toca la
// siguiente ocurrencia y cuándo se avisa. «Ahora» y la zona del hogar entran por parámetro.

export const REMINDER_UNITS = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
export type ReminderUnit = (typeof REMINDER_UNITS)[number];
export const REMINDER_ANCHORS = ["DUE", "COMPLETION"] as const;
export type ReminderAnchor = (typeof REMINDER_ANCHORS)[number];
export const REMINDER_STATUSES = ["PENDING", "DONE", "SKIPPED", "CANCELLED", "UNCONFIRMED"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];
/**
 * Qué pasa si nadie lo marca (RF-NUC-169 c). `KEEP`: queda vencido (lo de siempre). `SKIP`: al
 * llegar la ocurrencia siguiente se omite solo. `CONFIRM`: queda «sin confirmar»; nunca se omite
 * solo (tomas de medicación; solo lo declaran los módulos).
 */
export const REMINDER_MISSED_POLICIES = ["KEEP", "SKIP", "CONFIRM"] as const;
export type ReminderMissedPolicy = (typeof REMINDER_MISSED_POLICIES)[number];
/** Días de la semana de `recurrence.weekdays`: 1 = lunes … 7 = domingo. */
export const REMINDER_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/** Margen máximo de «avisar si no se marca» y de «sin confirmar»: una semana. */
export const REMINDER_MAX_OVERDUE_MINUTES = 7 * 1_440;
/**
 * Margen mínimo: el trabajo pasa cada 5 minutos y, si se juntan dos avisos, solo envía el último;
 * con menos, el «sin marcar» se comería el aviso de su hora.
 */
export const REMINDER_MIN_OVERDUE_MINUTES = 5;

/** `kind` de los recordatorios que crea una persona, sin entidad (RF-NUC-84). */
export const MANUAL_REMINDER_KIND = "core.manual";

/** Fechas que admite un recordatorio: las que un calendario doméstico puede necesitar. */
export const REMINDER_MIN_DATE: PlainDate = "1900-01-01";
export const REMINDER_MAX_DATE: PlainDate = "2199-12-31";

export const REMINDER_TITLE_MAX_LENGTH = 120;
export const REMINDER_NOTES_MAX_LENGTH = 2_000;
export const REMINDER_MAX_ASSIGNEES = 50;
/** «Cada N periodos»: de 1 a 99, como en Gastos. */
export const REMINDER_MAX_EVERY = 99;

const DAY_MINUTES = 1_440;
/** Antelaciones, en minutos: 7 días y 1 día. */
export const DEFAULT_REMINDER_LEAD_TIMES: readonly number[] = [7 * DAY_MINUTES, DAY_MINUTES];
export const REMINDER_MAX_LEAD_TIMES = 5;
/** Antelación máxima: 366 días. */
export const REMINDER_MAX_LEAD_MINUTES = 366 * DAY_MINUTES;

/** Hora local del hogar a la que avisan los recordatorios de día completo (RF-NUC-81). */
export const REMINDER_NOTICE_TIME = "09:00";
/** «Sigue pendiente»: un único aviso más, a los 3 días (RF-NUC-85). */
export const REMINDER_FOLLOW_UP_DAYS = 3;
/**
 * Retraso máximo con el que se envía un aviso. Cubre un servidor parado unas horas; más
 * allá, un aviso atrasado ya no avisa de nada y se descarta.
 */
export const REMINDER_NOTICE_GRACE_MS = 24 * 60 * 60_000;

export interface ReminderRecurrence {
  unit: ReminderUnit;
  every: number;
  /** `DUE`: calendario fijo. `COMPLETION`: desde el día en que se hizo de verdad. */
  anchor: ReminderAnchor;
  /** Última fecha en la que puede haber ocurrencia, incluida. */
  until?: PlainDate | null | undefined;
  /** Solo con `unit: "WEEK"`: días marcados (1 = lunes … 7 = domingo), sin repetir (RF-NUC-169 a). */
  weekdays?: readonly number[] | null | undefined;
}

/** ¿Vale `weekdays`? Sin él, sí. Con él: no vacío, sin repetir, de 1 a 7 y solo con `unit: "WEEK"`. */
export function areValidWeekdays(recurrence: Pick<ReminderRecurrence, "unit" | "weekdays">): boolean {
  const { weekdays } = recurrence;
  if (weekdays === undefined || weekdays === null) return true;
  return (
    recurrence.unit === "WEEK" &&
    weekdays.length > 0 &&
    new Set(weekdays).size === weekdays.length &&
    weekdays.every((day) => Number.isInteger(day) && day >= 1 && day <= 7)
  );
}

/** Vencimiento: exactamente uno de los dos. */
export type ReminderDue = { dueDate: PlainDate; dueAt: null } | { dueDate: null; dueAt: Date };

export const isReminderDate = (value: string): boolean => isPlainDate(value) && value >= REMINDER_MIN_DATE && value <= REMINDER_MAX_DATE;

/** Como `isReminderDate`, para un instante (en UTC, con un día de margen por la zona). */
export function isReminderInstant(value: Date): boolean {
  const time = value.getTime();
  return time >= Date.parse(`${REMINDER_MIN_DATE}T00:00:00.000Z`) + 86_400_000 && time <= Date.parse(`${REMINDER_MAX_DATE}T00:00:00.000Z`);
}

/** Día civil del vencimiento en la zona del hogar. */
export function reminderDueOn(due: ReminderDue, timeZone: string): PlainDate {
  return due.dueAt === null ? due.dueDate : toPlainDate(due.dueAt, timeZone);
}

/** Pasada su fecha (día completo: desde el día siguiente; con hora: desde ese instante) (RF-NUC-85). */
export function isReminderOverdue(due: ReminderDue, timeZone: string, now: Date): boolean {
  return due.dueAt === null ? comparePlainDate(due.dueDate, todayIn(timeZone, now)) < 0 : due.dueAt.getTime() < now.getTime();
}

/**
 * ¿Vale esta lista de antelaciones? Los recordatorios de día completo avisan siempre a las
 * 09:00, así que las suyas son días enteros.
 */
export function areValidLeadTimes(leadTimes: readonly number[], allDay: boolean): boolean {
  return (
    leadTimes.length <= REMINDER_MAX_LEAD_TIMES &&
    leadTimes.every((lead) => Number.isInteger(lead) && lead >= 0 && lead <= REMINDER_MAX_LEAD_MINUTES && (!allDay || lead % DAY_MINUTES === 0))
  );
}

// ---------------------------------------------------------------------------------------
// Siguiente ocurrencia

/** De dónde salen TODAS las fechas de una serie `DUE`: la de la primera ocurrencia y su hora de pared. */
export interface ReminderSeries {
  recurrence: ReminderRecurrence;
  anchorDate: PlainDate;
  /** "HH:MM" en la zona del hogar si la serie es de instantes; `null` si es de días completos. */
  anchorTime: string | null;
}

/** Ancla de una serie que empieza (o vuelve a empezar, al editar su fecha) en `due`. */
export function reminderAnchorOf(due: ReminderDue, timeZone: string): Pick<ReminderSeries, "anchorDate" | "anchorTime"> {
  return due.dueAt === null
    ? { anchorDate: due.dueDate, anchorTime: null }
    : { anchorDate: toPlainDate(due.dueAt, timeZone), anchorTime: toPlainTime(due.dueAt, timeZone) };
}

function addPeriods(date: PlainDate, unit: ReminderUnit, count: number): PlainDate {
  if (unit === "DAY") return addToPlainDate(date, { days: count });
  if (unit === "WEEK") return addToPlainDate(date, { weeks: count });
  return addToPlainDate(date, unit === "MONTH" ? { months: count } : { years: count });
}

const dayNumber = (date: PlainDate) => Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000);
/** 1 = lunes … 7 = domingo. El día 0 de la cuenta (1970-01-01) fue jueves. */
const isoWeekday = (day: number) => ((((day + 3) % 7) + 7) % 7) + 1;
const markedWeekdays = (recurrence: ReminderRecurrence) => (recurrence.unit === "WEEK" && recurrence.weekdays && recurrence.weekdays.length > 0 ? recurrence.weekdays : null);

/**
 * Con `weekdays`: el primer día MARCADO de una semana de la serie (cada `every` semanas, de lunes
 * a domingo, contando desde la del ancla) que no es anterior al ancla, a `from` ni rechaza
 * `accept`. Cada vuelta avanza un día: como mucho, `every` semanas y una más.
 */
function firstMarkedDay(series: ReminderSeries, weekdays: readonly number[], from: PlainDate, accept: (date: PlainDate) => boolean): PlainDate {
  const anchor = dayNumber(series.anchorDate);
  const mondayOfAnchor = anchor - (isoWeekday(anchor) - 1);
  let day = Math.max(anchor, dayNumber(from));
  for (;;) {
    const date = addToPlainDate(series.anchorDate, { days: day - anchor });
    const week = Math.floor((day - mondayOfAnchor) / 7);
    if (week % series.recurrence.every === 0 && weekdays.includes(isoWeekday(day)) && accept(date)) return date;
    day += 1;
  }
}

/** Primera fecha `ancla + k × intervalo` (k ≥ 0) que cumple `accept`. Se busca desde cerca de `from`. */
function firstInSeries(series: ReminderSeries, from: PlainDate, accept: (date: PlainDate) => boolean): PlainDate {
  const weekdays = markedWeekdays(series.recurrence);
  if (weekdays) return firstMarkedDay(series, weekdays, from, accept);
  const { unit, every } = series.recurrence;
  const days = dayNumber(from) - dayNumber(series.anchorDate);
  // Cota por debajo: ningún periodo dura más que esto, y se deja uno de margen por el recorte a fin de mes.
  const longest = { DAY: 1, WEEK: 7, MONTH: 31, YEAR: 366 }[unit] * every;
  let k = Math.max(0, Math.floor(days / longest) - 1);
  for (;;) {
    const date = addPeriods(series.anchorDate, unit, k * every);
    if (accept(date)) return date;
    k += 1;
  }
}

export interface ReminderClosing {
  /** `complete`: hecho el día `on`. `skip`: omitido hoy. */
  kind: "complete" | "skip";
  /** Día (en la zona del hogar) en que se hizo; al omitir, hoy. */
  on: PlainDate;
}

export interface NextReminderOccurrence {
  due: ReminderDue;
  anchorDate: PlainDate;
  anchorTime: string | null;
}

/**
 * La ocurrencia que sigue a `due` al cerrarla, o `null` si la serie ha terminado (`until`).
 *
 * - `DUE` (calendario fijo): la primera fecha de la serie posterior a la prevista y a la de
 *   realización; una tarea atrasada dos ciclos no deja dos ocurrencias seguidas. Se calcula
 *   desde el ancla, con lo que una del día 31 no deriva tras pasar por febrero. Al omitir, la
 *   de hoy todavía vale. En las que tienen hora, la de hoy vale mientras no haya pasado, también
 *   al completar: la dosis de las 23:00 hecha pasada la medianoche no se salta la siguiente.
 * - `COMPLETION`: la fecha de realización más el intervalo. Al omitir no hay realización:
 *   desde la prevista o desde hoy, la que sea posterior.
 */
export function nextReminderOccurrence(
  series: ReminderSeries,
  due: ReminderDue,
  closing: ReminderClosing,
  context: { timeZone: string; now: Date },
): NextReminderOccurrence | null {
  const { recurrence, anchorTime } = series;
  const { timeZone, now } = context;
  const dueOn = reminderDueOn(due, timeZone);
  const toDue = (date: PlainDate): ReminderDue =>
    anchorTime === null ? { dueDate: date, dueAt: null } : { dueDate: null, dueAt: zonedInstant(date, anchorTime, timeZone) };

  let date: PlainDate;
  let anchorDate = series.anchorDate;
  // Nada entre la prevista y el cierre puede ser la siguiente: se busca desde la más tardía.
  const from = dueOn > closing.on ? dueOn : closing.on;
  const weekdays = markedWeekdays(recurrence);
  if (recurrence.anchor === "COMPLETION" && weekdays) {
    // Desde la realización: el primer día marcado tras `every - 1` semanas completas.
    const base = addToPlainDate(closing.kind === "complete" ? closing.on : from, { weeks: recurrence.every - 1 });
    date = firstMarkedDay({ ...series, anchorDate: addToPlainDate(base, { days: 1 }), recurrence: { ...recurrence, every: 1 } }, weekdays, addToPlainDate(base, { days: 1 }), () => true);
    anchorDate = date;
  } else if (recurrence.anchor === "COMPLETION") {
    const base = closing.kind === "complete" ? closing.on : from;
    date = addPeriods(base, recurrence.unit, recurrence.every);
    anchorDate = date;
  } else if (anchorTime === null) {
    date = firstInSeries(series, from, (candidate) => candidate > dueOn && (closing.kind === "skip" ? candidate >= closing.on : candidate > closing.on));
  } else {
    const today = todayIn(timeZone, now);
    date = firstInSeries(
      series,
      from,
      (candidate) => candidate > dueOn && (closing.on >= today ? zonedInstant(candidate, anchorTime, timeZone).getTime() > now.getTime() : candidate > closing.on),
    );
  }
  if ((recurrence.until && date > recurrence.until) || !isReminderDate(date)) return null;
  return { due: toDue(date), anchorDate, anchorTime };
}

/**
 * La ocurrencia que el calendario de la serie pone después de `due`, se haga o no: la que, al
 * llegar, omite una rutina (`SKIP`) o deja sin confirmar una toma (`CONFIRM`) (RF-NUC-169 c y j).
 * Con `COMPLETION` no hay realización: el vencimiento más el intervalo. `null` si la serie
 * termina.
 */
export function scheduledNextOccurrence(series: ReminderSeries, due: ReminderDue, timeZone: string): NextReminderOccurrence | null {
  const { recurrence, anchorTime } = series;
  const dueOn = reminderDueOn(due, timeZone);
  let date: PlainDate;
  let anchorDate = series.anchorDate;
  const weekdays = markedWeekdays(recurrence);
  if (recurrence.anchor === "COMPLETION" && weekdays) {
    const base = addToPlainDate(dueOn, { weeks: recurrence.every - 1, days: 1 });
    date = firstMarkedDay({ ...series, anchorDate: base, recurrence: { ...recurrence, every: 1 } }, weekdays, base, () => true);
    anchorDate = date;
  } else if (recurrence.anchor === "COMPLETION") {
    date = addPeriods(dueOn, recurrence.unit, recurrence.every);
    anchorDate = date;
  } else {
    date = firstInSeries(series, dueOn, (candidate) => candidate > dueOn);
  }
  if ((recurrence.until && date > recurrence.until) || !isReminderDate(date)) return null;
  const next: ReminderDue = anchorTime === null ? { dueDate: date, dueAt: null } : { dueDate: null, dueAt: zonedInstant(date, anchorTime, timeZone) };
  return { due: next, anchorDate, anchorTime };
}

/** Instante en que empieza un vencimiento: el propio `dueAt`, o el comienzo del día en la zona del hogar. */
export const reminderDueStart = (due: ReminderDue, timeZone: string): Date => due.dueAt ?? startOfDayUtc(due.dueDate, timeZone);

// ---------------------------------------------------------------------------------------
// Avisos

/** Por qué se avisa: antelación, el propio vencimiento, «sigue pendiente» o fin de un aplazamiento. */
export type ReminderNoticeReason = "LEAD" | "DUE" | "FOLLOW_UP" | "SNOOZE" | "OVERDUE";

export interface ReminderNotice {
  at: Date;
  reason: ReminderNoticeReason;
  /** Minutos que faltaban para el vencimiento; negativo si ya ha pasado. */
  leadMinutes: number;
}

export interface ReminderNoticeInput {
  due: ReminderDue;
  leadTimes: readonly number[];
  snoozedUntil: Date | null;
  /** Sin él, `KEEP`: los avisos de siempre. */
  missedPolicy?: ReminderMissedPolicy | undefined;
  /** Solo con `dueAt`: un aviso si, pasado ese margen, sigue sin marcar (RF-NUC-169 e). */
  overdueNotifyMinutes?: number | null | undefined;
}

/**
 * Todos los avisos de un recordatorio pendiente, por orden (RF-NUC-81, RF-NUC-83, RF-NUC-85).
 * Las antelaciones de días enteros se restan en el calendario, a la misma hora de pared: un
 * cambio de hora entre el aviso y el vencimiento no mueve el aviso. Aplazado, no hay ninguno
 * hasta `snoozedUntil`, y ese día solo uno.
 */
export function reminderNotices(reminder: ReminderNoticeInput, timeZone: string): ReminderNotice[] {
  const { due, snoozedUntil } = reminder;
  const dueOn = reminderDueOn(due, timeZone);
  const time = due.dueAt === null ? REMINDER_NOTICE_TIME : toPlainTime(due.dueAt, timeZone);
  const dueInstant = due.dueAt ?? zonedInstant(dueOn, REMINDER_NOTICE_TIME, timeZone);
  const daysFromDue = (days: number) => (days === 0 ? dueInstant : zonedInstant(addToPlainDate(dueOn, { days }), time, timeZone));

  const leads = [...new Set(reminder.leadTimes)].filter((lead) => lead > 0);
  const policy = reminder.missedPolicy ?? "KEEP";
  // Rutinas y tomas (RF-NUC-169 c, e, f y l): sin «sigue pendiente»; con `leadTimes: []`, ni
  // siquiera el aviso de su hora. Las de siempre (`KEEP`), igual que antes.
  const routine = policy !== "KEEP";
  const overdue = reminder.overdueNotifyMinutes ?? null;
  let notices: ReminderNotice[] = [
    ...leads.map((lead): ReminderNotice => ({
      at: lead % DAY_MINUTES === 0 ? daysFromDue(-lead / DAY_MINUTES) : new Date(dueInstant.getTime() - lead * 60_000),
      reason: "LEAD",
      leadMinutes: lead,
    })),
    ...(routine && reminder.leadTimes.length === 0 ? [] : [{ at: dueInstant, reason: "DUE" as const, leadMinutes: 0 }]),
    ...(routine ? [] : [{ at: daysFromDue(REMINDER_FOLLOW_UP_DAYS), reason: "FOLLOW_UP" as const, leadMinutes: -REMINDER_FOLLOW_UP_DAYS * DAY_MINUTES }]),
    // Con `CONFIRM`, el margen no avisa aquí: decide cuándo queda sin confirmar, y ese aviso lo da el trabajo.
    ...(overdue !== null && due.dueAt !== null && policy !== "CONFIRM" ? [{ at: new Date(dueInstant.getTime() + overdue * 60_000), reason: "OVERDUE" as const, leadMinutes: -overdue }] : []),
  ];
  if (snoozedUntil) {
    const day = toPlainDate(snoozedUntil, timeZone);
    notices = notices.filter((notice) => notice.at.getTime() > snoozedUntil.getTime() && toPlainDate(notice.at, timeZone) !== day);
    notices.push({ at: snoozedUntil, reason: "SNOOZE", leadMinutes: Math.round((dueInstant.getTime() - snoozedUntil.getTime()) / 60_000) });
  }
  return notices.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * El aviso que toca enviar ahora, o `null`. Solo cuentan los posteriores a `noticedUntil`
 * (los anteriores ya se enviaron o se descartaron). Si se han juntado varios, solo el último:
 * dos avisos seguidos de lo mismo no dicen nada nuevo.
 */
export function pendingReminderNotice(reminder: ReminderNoticeInput & { noticedUntil: Date }, timeZone: string, now: Date): ReminderNotice | null {
  const from = Math.max(reminder.noticedUntil.getTime(), now.getTime() - REMINDER_NOTICE_GRACE_MS);
  return reminderNotices(reminder, timeZone).findLast((notice) => notice.at.getTime() > from && notice.at.getTime() <= now.getTime()) ?? null;
}

/**
 * Clave de deduplicación del aviso: recordatorio, vencimiento y antelación (RF-NUC-81). La
 * misma fecha da la misma clave, así que un recordatorio que se mueve y vuelve a una fecha de
 * la que ya se avisó no repite el aviso (RF-NUC-87).
 */
export function reminderNoticeKey(reminderId: string, due: ReminderDue, notice: ReminderNotice): string {
  const dueKey = due.dueAt === null ? due.dueDate : due.dueAt.toISOString();
  const suffix = notice.reason === "SNOOZE" ? `snooze-${notice.at.toISOString()}` : notice.reason === "OVERDUE" ? "overdue" : notice.leadMinutes;
  return `reminder:${reminderId}:${dueKey}:${suffix}`;
}

/** Clave del único aviso de «sin confirmar» de una ocurrencia (RF-NUC-169 l). */
export function reminderUnconfirmedKey(reminderId: string, due: ReminderDue): string {
  return `reminder:${reminderId}:${due.dueDate ?? due.dueAt?.toISOString()}:unconfirmed`;
}

/**
 * Cuándo deja de estar pendiente una ocurrencia que nadie marca (RF-NUC-169 c y j), o `null`
 * si no deja de estarlo (`KEEP`). `SKIP`: al llegar la siguiente. `CONFIRM`: pasado su margen o
 * al llegar la siguiente, lo que ocurra antes. `nextDue`: la siguiente del calendario, si la hay.
 */
export function reminderMissedAt(
  reminder: { due: ReminderDue; missedPolicy: ReminderMissedPolicy; overdueNotifyMinutes: number | null },
  nextDue: ReminderDue | null,
  timeZone: string,
): Date | null {
  const next = nextDue === null ? null : reminderDueStart(nextDue, timeZone);
  if (reminder.missedPolicy === "SKIP") return next;
  if (reminder.missedPolicy !== "CONFIRM" || reminder.due.dueAt === null || reminder.overdueNotifyMinutes === null) return null;
  const margin = new Date(reminder.due.dueAt.getTime() + reminder.overdueNotifyMinutes * 60_000);
  return next !== null && next.getTime() < margin.getTime() ? next : margin;
}

/** ¿Es una fecha en la que pudo hacerse? Se admite «mañana» por un dispositivo en otra zona horaria. */
export function isValidCompletionDate(completedOn: string, today: PlainDate): boolean {
  return isReminderDate(completedOn) && completedOn <= addToPlainDate(today, { days: 1 });
}
