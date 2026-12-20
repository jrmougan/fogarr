import type { CalendarEntry, CalendarListInput, CalendarListOutput, Reminder } from "@fogarr/core/contract";
import {
  CALENDAR_MAX_ITEMS,
  CALENDAR_MAX_PROVIDER_ITEMS,
  CALENDAR_MAX_RANGE_DAYS,
  CALENDAR_PROVIDER_TIMEOUT_MS,
  ValidationError,
  type CalendarProviderError,
  type CalendarSource,
  type ModuleId,
} from "@fogarr/core/kernel";
import { addToPlainDate, comparePlainDate, isPlainDate, toPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { logger, type CalendarItem, type HouseholdContext } from "@/core/kernel";
import { pathOf } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { listCalendarReminders } from "@/core/reminders";
import { calendarConfig, type CalendarProviderEntry } from "./config";

// Agenda agregada del hogar (docs/spec/01-nucleo.md, apartado 3.11: RF-NUC-100, RF-NUC-102 y
// RF-NUC-104; 02-arquitectura-modular.md, apartado 6.6). Sin tabla de eventos: recordatorios
// pendientes del núcleo más lo que aportan los `providers.calendar` de los módulos activos y
// accesibles, consultados en paralelo con un plazo cada uno. Lo que devuelve un proveedor es
// entrada no fiable: lo mal formado se descarta sin error.

export interface AgendaQuery {
  /** Días de la zona del hogar, ambos incluidos. */
  from: PlainDate;
  to: PlainDate;
  /** Solo esas fuentes; sin él, todas las que el miembro ve. */
  modules?: readonly CalendarSource[] | undefined;
  /** «Solo lo mío»: lo asignado a este miembro y lo que no tiene a nadie asignado. */
  memberId?: string | undefined;
  /** Suma los recordatorios pendientes vencidos antes de `from`. */
  includeOverdue?: boolean | undefined;
  /** Con `false`, `amount` sale siempre `null` (feed sin importes). Por defecto, `true`. */
  includeAmounts?: boolean | undefined;
}

export interface AgendaOptions {
  /** Traduce una clave i18n: al idioma de la petición o, en el feed, al del hogar. */
  translate: (key: string, params?: Record<string, string | number>) => string;
}

type Translate = AgendaOptions["translate"];

/** Lo que salió de un proveedor: sus elementos válidos o por qué no se pudo. */
type ProviderOutcome = { moduleId: ModuleId; items: CalendarEntry[]; truncated: boolean } | { moduleId: ModuleId; error: CalendarProviderError };

/** Núcleo de la agenda, sin el límite de rango de la API: lo usan `listCalendar` y los feeds. */
export async function listAgenda(ctx: HouseholdContext, query: AgendaQuery, options: AgendaOptions): Promise<CalendarListOutput> {
  requirePermission(ctx, "core.calendar.read");
  // Hogar archivado: sus recordatorios están en pausa (RF-NUC-86) y no se pregunta a nadie.
  if (ctx.household.status === "ARCHIVED") return { items: [], errors: [], truncated: false };
  const wanted = (source: string) => query.modules === undefined || (query.modules as readonly string[]).includes(source);

  const config = calendarConfig();
  const timeoutMs = config.providerTimeoutMs ?? CALENDAR_PROVIDER_TIMEOUT_MS;
  const providers = config.providers.filter((entry) => ctx.canAccessModule(entry.moduleId) && wanted(entry.moduleId));
  const range = { from: query.from, to: query.to };

  const [reminders, outcomes] = await Promise.all([
    // Los de un módulo también son recordatorios: el filtro por fuente se aplica al fusionar.
    listCalendarReminders(ctx, { from: query.from, to: query.to, includeOverdue: query.includeOverdue ?? false }, options),
    Promise.all(providers.map((entry) => runProvider(ctx, entry, range, timeoutMs, { ...options, includeAmounts: query.includeAmounts !== false }))),
  ]);

  const errors: CalendarListOutput["errors"] = [];
  let truncated = false;
  const fromModules: CalendarEntry[] = [];
  for (const outcome of outcomes) {
    if ("error" in outcome) {
      errors.push({ moduleId: outcome.moduleId, code: outcome.error });
      // Solo el módulo y el código: nunca títulos ni datos del hogar.
      logger.warn({ moduleId: outcome.moduleId, code: outcome.error }, "proveedor de la agenda sin respuesta");
      continue;
    }
    truncated ||= outcome.truncated;
    fromModules.push(...outcome.items);
  }

  const merged = mergeEntries([...reminders.map((reminder) => reminderEntry(ctx.householdId, reminder)), ...fromModules], {
    sources: query.modules,
    memberId: query.memberId,
  });
  return { items: merged.items, errors, truncated: truncated || merged.truncated };
}

/** `contract.core.calendar.list` (y la herramienta MCP): valida el rango y llama a `listAgenda`. */
export async function listCalendar(ctx: HouseholdContext, input: CalendarListInput, options: AgendaOptions): Promise<CalendarListOutput> {
  assertCalendarRange(input.from, input.to);
  return listAgenda(ctx, { from: input.from, to: input.to, modules: input.modules, memberId: input.member, includeOverdue: input.includeOverdue }, options);
}

/** 422 si `to` es anterior a `from` o el rango pasa de `CALENDAR_MAX_RANGE_DAYS` días (ambos incluidos). */
export function assertCalendarRange(from: PlainDate, to: PlainDate): void {
  if (comparePlainDate(to, from) < 0) throw new ValidationError("La fecha final no puede ser anterior a la inicial", { field: "to" });
  if (comparePlainDate(to, addToPlainDate(from, { days: CALENDAR_MAX_RANGE_DAYS - 1 })) > 0) {
    throw new ValidationError(`El rango no puede pasar de ${CALENDAR_MAX_RANGE_DAYS} días`, { field: "to" });
  }
}

// ------------------------------------------------------------------ Proveedores

/**
 * Llama a un proveedor con su plazo: al vencer se aborta `signal` y su resultado, si llega
 * después, se ignora. Que no cargue, que lance o que no devuelva una lista cuenta como fallo.
 */
async function runProvider(
  ctx: HouseholdContext,
  entry: CalendarProviderEntry,
  range: { from: PlainDate; to: PlainDate },
  timeoutMs: number,
  options: { translate: Translate; includeAmounts: boolean },
): Promise<ProviderOutcome> {
  const { moduleId } = entry;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"TIMEOUT">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("TIMEOUT");
    }, timeoutMs);
  });
  const work = (async () => (await entry.load()).list(ctx, { ...range }, { signal: controller.signal }))();
  // Si falla después del plazo, nadie la espera: que no sea un rechazo sin atender.
  work.catch(() => {});
  try {
    const result = await Promise.race([work, timeout]);
    if (result === "TIMEOUT") return { moduleId, error: "TIMEOUT" };
    if (!Array.isArray(result)) return { moduleId, error: "FAILED" };
    return { moduleId, ...moduleEntries(ctx, moduleId, result, range, options) };
  } catch {
    return { moduleId, error: "FAILED" };
  } finally {
    clearTimeout(timer);
  }
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const CURRENCY = /^[A-Z]{3}$/;
const MAX_ID_LENGTH = 200;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function instantOf(value: unknown): Date | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return null;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

/** Los elementos válidos de un proveedor, ya como entradas de la agenda, y si se cortaron. */
export function moduleEntries(
  ctx: Pick<HouseholdContext, "householdId" | "household">,
  moduleId: ModuleId,
  items: readonly unknown[],
  range: { from: PlainDate; to: PlainDate },
  options: { translate: Translate; includeAmounts: boolean },
): { items: CalendarEntry[]; truncated: boolean } {
  const entries: CalendarEntry[] = [];
  for (const item of items) {
    const entry = moduleEntry(ctx, moduleId, item, range, options);
    if (!entry) continue;
    if (entries.length === CALENDAR_MAX_PROVIDER_ITEMS) return { items: entries, truncated: true };
    entries.push(entry);
  }
  return { items: entries, truncated: false };
}

/** Un elemento de un módulo como entrada de la agenda, o `null` si no cumple el puerto (`CalendarItem`). */
export function moduleEntry(
  ctx: Pick<HouseholdContext, "householdId" | "household">,
  moduleId: ModuleId,
  value: unknown,
  range: { from: PlainDate; to: PlainDate },
  { translate, includeAmounts }: { translate: Translate; includeAmounts: boolean },
): CalendarEntry | null {
  if (!isRecord(value)) return null;
  const item = value as Partial<Record<keyof CalendarItem, unknown>>;
  const { id, kind, ref, date } = item;
  if (!isText(id) || !id.startsWith(`${moduleId}:`) || id.length > MAX_ID_LENGTH) return null;
  if (!isText(kind) || !kind.startsWith(`${moduleId}.`) || kind.length === moduleId.length + 1) return null;
  if (!isRecord(ref) || ref["moduleId"] !== moduleId || !isText(ref["entityType"]) || !isText(ref["entityId"])) return null;
  if (typeof date !== "string" || !isPlainDate(date) || comparePlainDate(date, range.to) > 0) return null;

  const startsAt = instantOf(item.startsAt);
  const endsAt = instantOf(item.endsAt);
  if (startsAt === null || endsAt === null) return null;
  // Lo que empieza antes del rango solo entra si sigue en curso dentro de él (termina en `from` o después).
  if (comparePlainDate(date, range.from) < 0 && !(endsAt && comparePlainDate(toPlainDate(endsAt, ctx.household.timezone), range.from) >= 0)) return null;
  // Sin inicio no hay fin; el fin no va antes del inicio, y el inicio cae en su día.
  if (endsAt && (!startsAt || endsAt.getTime() < startsAt.getTime())) return null;
  if (startsAt && toPlainDate(startsAt, ctx.household.timezone) !== date) return null;

  const { title, titleKey, titleParams } = item;
  if ((title === undefined) === (titleKey === undefined)) return null;
  let text: string;
  if (title !== undefined) {
    if (!isText(title)) return null;
    text = title;
  } else {
    if (!isText(titleKey) || (titleParams !== undefined && !isRecord(titleParams))) return null;
    try {
      text = translate(titleKey, titleParams as Record<string, string | number> | undefined);
    } catch {
      return null;
    }
  }

  const amount = item.amount;
  const entityRef = { moduleId, entityType: ref["entityType"] as string, entityId: ref["entityId"] as string };
  return {
    id,
    source: "module",
    moduleId,
    kind,
    title: text,
    date,
    allDay: !startsAt,
    startsAt: startsAt ? startsAt.toISOString() : null,
    endsAt: endsAt ? endsAt.toISOString() : null,
    icon: isText(item.icon) ? item.icon : null,
    memberIds: Array.isArray(item.memberIds) ? item.memberIds.filter((memberId): memberId is string => isText(memberId)) : [],
    ref: entityRef,
    path: pathOf(ctx.householdId, entityRef),
    overdue: false,
    amount:
      includeAmounts && isRecord(amount) && Number.isSafeInteger(amount["cents"]) && typeof amount["currency"] === "string" && CURRENCY.test(amount["currency"])
        ? { cents: amount["cents"] as number, currency: amount["currency"] }
        : null,
    reminder: null,
  };
}

// ------------------------------------------------------------------ Recordatorios y fusión

/** Un recordatorio pendiente como entrada de la agenda. */
export function reminderEntry(householdId: string, reminder: Reminder): CalendarEntry {
  return {
    id: `core:reminder:${reminder.id}`,
    source: "reminder",
    moduleId: reminder.ref?.moduleId ?? "core",
    kind: reminder.kind,
    title: reminder.title,
    date: reminder.dueOn,
    allDay: reminder.dueDate !== null,
    startsAt: reminder.dueAt,
    endsAt: null,
    icon: null,
    memberIds: reminder.assigneeMemberIds,
    ref: reminder.ref,
    // Uno manual no tiene entidad: su propia página.
    path: reminder.path ?? `/h/${householdId}/reminders/${reminder.id}`,
    overdue: reminder.overdue,
    amount: null,
    reminder,
  };
}

/** Orden de la agenda: día, los de día completo antes que los de hora, hora, título e id. */
export function compareEntries(a: CalendarEntry, b: CalendarEntry): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  const startA = a.startsAt === null ? 0 : Date.parse(a.startsAt);
  const startB = b.startsAt === null ? 0 : Date.parse(b.startsAt);
  if (startA !== startB) return startA - startB;
  return a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Fusiona: un `id` solo una vez (gana el primero: los recordatorios van delante), filtra por
 * fuente y por «solo lo mío» (asignado a ese miembro o sin nadie asignado), ordena y corta a
 * `CALENDAR_MAX_ITEMS`.
 */
export function mergeEntries(
  entries: readonly CalendarEntry[],
  filters: { sources?: readonly CalendarSource[] | undefined; memberId?: string | undefined },
): { items: CalendarEntry[]; truncated: boolean } {
  const seen = new Set<string>();
  const kept: CalendarEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (filters.sources !== undefined && !(filters.sources as readonly string[]).includes(entry.moduleId)) continue;
    if (filters.memberId !== undefined && entry.memberIds.length > 0 && !entry.memberIds.includes(filters.memberId)) continue;
    kept.push(entry);
  }
  kept.sort(compareEntries);
  return kept.length > CALENDAR_MAX_ITEMS ? { items: kept.slice(0, CALENDAR_MAX_ITEMS), truncated: true } : { items: kept, truncated: false };
}
