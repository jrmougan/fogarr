import type { ActivityEntry } from "@fogarr/core/contract";
import { formatPlainDate, isPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { ACTIVITY_FIELDS, type FieldFormat } from "./fields";

// Los cambios de una entrada, listos para pintar (RF-NUC-112). Puro: recibe los nombres de los
// miembros ya leídos. Lo guardado se lee sin fiarse de su forma: lo que no tiene la esperada se
// queda en «cambió», nunca se enseña crudo.

export type ActivityDetail = NonNullable<ActivityEntry["details"]>[number];

export interface DetailContext {
  /** Al idioma del lector; devuelve la propia clave si falta. */
  translate: (key: string, params?: Record<string, string | number>) => string;
  locale: string;
  timeZone: string;
  currency: string;
  /** Nombre ACTUAL del miembro (o «Antiguo miembro»). */
  memberName: (memberId: string) => string;
}

/** Un texto más largo no cabe en una línea de la cronología: solo se dice que cambió. */
export const MAX_DETAIL_TEXT = 80;

/** Un valor que no se sabe enseñar. No es lo mismo que `null`: que no lo hubiera. */
const OPAQUE = Symbol("opaque");
type Shown = string | null | typeof OPAQUE;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const formatOf = (entity: string, field: string): FieldFormat | undefined => {
  const fields = Object.hasOwn(ACTIVITY_FIELDS, entity) ? ACTIVITY_FIELDS[entity] : undefined;
  return fields && Object.hasOwn(fields, field) ? fields[field] : undefined;
};

/** `expenses.expense.updated` → `expenses.expense`. */
const entityOf = (event: string) => event.split(".").slice(0, 2).join(".");

const isCents = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** Emoji: ni letras ni cifras ASCII (el nombre de un icono sí las lleva). */
const isEmoji = (value: string) => value.length <= 32 && !/[A-Za-z]/.test(value);

function show(format: FieldFormat, value: unknown, ctx: DetailContext): Shown {
  if (value === null || value === undefined || value === "") return null;
  if (typeof format === "object") {
    if (typeof value !== "string") return OPAQUE;
    const key = `${format.labels}.${value}`;
    const label = ctx.translate(key);
    return label === key ? OPAQUE : label;
  }
  switch (format) {
    case "text":
      return typeof value === "string" && value.length <= MAX_DETAIL_TEXT ? value : OPAQUE;
    case "icon":
      return typeof value === "string" && isEmoji(value) ? value : OPAQUE;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat(ctx.locale).format(value) : OPAQUE;
    case "cents":
      return isCents(value) ? formatMoney(value, ctx.currency, ctx.locale) : OPAQUE;
    case "date":
      return typeof value === "string" && isPlainDate(value) ? formatPlainDate(value, ctx.locale) : OPAQUE;
    case "instant": {
      const instant = typeof value === "string" ? new Date(value) : null;
      if (instant === null || Number.isNaN(instant.getTime())) return OPAQUE;
      return new Intl.DateTimeFormat(ctx.locale, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone }).format(instant);
    }
    case "boolean":
      return typeof value === "boolean" ? ctx.translate(value ? "common.yes" : "common.no") : OPAQUE;
    case "member":
      return typeof value === "string" ? ctx.memberName(value) : OPAQUE;
    case "members":
      if (!isIdList(value)) return OPAQUE;
      return value.length === 0 ? null : value.map(ctx.memberName).join(", ");
    default:
      return OPAQUE;
  }
}

function detail(field: string, label: string, format: FieldFormat, from: unknown, to: unknown, ctx: DetailContext): ActivityDetail {
  const before = show(format, from, ctx);
  const after = show(format, to, ctx);
  // Uno solo sin poder enseñarse deja los dos en `null`: con el otro parecería que antes no había nada.
  if (before === OPAQUE || after === OPAQUE) return { field, label, from: null, to: null };
  return { field, label, from: before, to: after };
}

/** Aportación al saldo de cada miembro: una línea por cada uno cuyo importe cambia. */
function byMember(field: string, key: string, from: unknown, to: unknown, ctx: DetailContext): ActivityDetail[] {
  if (!isRecord(from) || !isRecord(to)) return [];
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((memberId) => {
    const [before, after] = [from[memberId] ?? 0, to[memberId] ?? 0];
    if (!isCents(before) || !isCents(after) || before === after) return [];
    return [detail(`${field}.${memberId}`, ctx.translate(key, { name: ctx.memberName(memberId) }), "cents", before, after, ctx)];
  });
}

/** Miembros que nombran los cambios de una entrada, para leer sus nombres de una vez. */
export function memberIdsInChanges(event: string, changes: unknown): string[] {
  if (!isRecord(changes)) return [];
  const entity = entityOf(event);
  return Object.entries(changes).flatMap(([field, change]) => {
    const format = formatOf(entity, field);
    if (!isRecord(change)) return [];
    const sides = [change["from"], change["to"]];
    if (format === "member") return sides.filter((side): side is string => typeof side === "string");
    if (format === "members") return sides.flatMap((side) => (isIdList(side) ? side : []));
    if (format === "centsByMember") return sides.flatMap((side) => (isRecord(side) ? Object.keys(side) : []));
    return [];
  });
}

/** `ActivityEntry.details`. Un campo desconocido, interno o sin etiqueta no sale. */
export function describeChanges(event: string, changes: unknown, ctx: DetailContext): ActivityDetail[] {
  if (!isRecord(changes)) return [];
  const entity = entityOf(event);
  const owner = event.slice(0, event.indexOf("."));
  return Object.keys(ACTIVITY_FIELDS[entity] ?? {}).flatMap((field) => {
    const format = formatOf(entity, field);
    const change = Object.hasOwn(changes, field) ? changes[field] : undefined;
    if (format === undefined || format === "hidden" || !isRecord(change)) return [];
    const key = `${owner}.activity.field.${field}`;
    if (format === "centsByMember") return ctx.translate(key, { name: "" }) === key ? [] : byMember(field, key, change["from"], change["to"], ctx);
    const label = ctx.translate(key);
    return label === key ? [] : [detail(field, label, format, change["from"], change["to"], ctx)];
  });
}

/** Lo guardado, sin los campos internos; `null` si no queda ninguno. */
export function publicChanges(event: string, changes: unknown): NonNullable<ActivityEntry["changes"]> | null {
  if (!isRecord(changes)) return null;
  const entity = entityOf(event);
  const shown = Object.entries(changes).filter(([field]) => formatOf(entity, field) !== "hidden");
  return shown.length === 0 ? null : (Object.fromEntries(shown) as NonNullable<ActivityEntry["changes"]>);
}
