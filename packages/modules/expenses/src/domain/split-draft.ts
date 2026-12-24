import { toCents } from "@fogarr/core/lib/money";
import { DEFAULT_SHARES, warnsAsSplitParticipant } from "./policy";
import { computeExpenseSplit, type ExpenseSplitInput, type ItemizedLine } from "./receipt";
import { PERCENT_TOTAL, SplitError, type SplitErrorCode, type SplitPart, type SplitProfile } from "./splits";
import type { InputSplitStrategy } from "./types";

// Borrador del reparto de un gasto: lo que hay en el formulario mientras se edita
// (docs/spec/02-gastos.md, apartado 6, «editor de reparto»). Puro: la web y la aplicación
// lo envuelven en un hook. El servidor NUNCA se fía de la vista previa: recalcula con las
// mismas reglas (`computeSplit`).

export interface SplitDraft {
  strategy: InputSplitStrategy;
  /** Miembros marcados como participantes. En `EXCLUSIVE`, como mucho uno. */
  participants: string[];
  /**
   * Lo tecleado por miembro, como texto: importe («12,50») en `CUSTOM`, porcentaje («33,33»)
   * en `PERCENT` y peso entero en `SHARES`. Se conserva aunque se desmarque al miembro.
   */
  values: Record<string, string>;
}

export interface SplitPreview {
  /** Reparto listo para enviar, o `null` si algo de lo tecleado no se entiende. */
  input: ExpenseSplitInput | null;
  /** Partes que calcularía el servidor, en orden canónico; `null` si el reparto no es válido. */
  parts: SplitPart[] | null;
  error: SplitErrorCode | null;
  /**
   * Lo que falta (positivo) o sobra (negativo) para cuadrar: céntimos en `CUSTOM`, puntos
   * básicos en `PERCENT`. `null` en las demás estrategias o si algún valor no se entiende.
   */
  remaining: number | null;
}

const PERCENT_PATTERN = /^(\d{1,3})(?:[.,](\d{1,2}))?$/;
const SHARES_PATTERN = /^\d{1,4}$/;

/** «33,33» → 3333 puntos básicos; `null` si no es un porcentaje con dos decimales como mucho. */
export function parsePercent(text: string): number | null {
  const match = PERCENT_PATTERN.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** 3333 → «33,33» (o «33.33»); sin decimales sobrantes: 5000 → «50». */
export function formatPercent(basisPoints: number, decimalSeparator = ","): string {
  const whole = Math.trunc(basisPoints / 100);
  const fraction = String(basisPoints % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${whole}${decimalSeparator}${fraction}` : String(whole);
}

/** Céntimos → texto de formulario: 1250 → «12,50». */
export function formatAmountInput(cents: number, decimalSeparator = ","): string {
  return `${Math.trunc(cents / 100)}${decimalSeparator}${String(cents % 100).padStart(2, "0")}`;
}

/** Texto de un importe → céntimos; `null` si no es un importe no negativo. */
export function parseAmount(text: string): number | null {
  try {
    const cents = toCents(text);
    return cents >= 0 ? cents : null;
  } catch {
    return null;
  }
}

function valueOf(strategy: InputSplitStrategy, text: string | undefined): number | null {
  const raw = (text ?? "").trim();
  if (strategy === "CUSTOM") return raw === "" ? 0 : parseAmount(raw);
  if (strategy === "PERCENT") return raw === "" ? 0 : parsePercent(raw);
  if (strategy === "SHARES") return SHARES_PATTERN.test(raw) ? Number(raw) : null;
  return null;
}

/** El borrador como entrada de la API, o `null` si algún valor tecleado no se entiende. */
export function draftToInput(draft: SplitDraft): ExpenseSplitInput | null {
  if (draft.strategy === "EQUAL" || draft.strategy === "EXCLUSIVE" || draft.strategy === "ITEMIZED") {
    return { strategy: draft.strategy, participants: draft.participants.map((memberId) => ({ memberId })) };
  }
  const participants = [];
  for (const memberId of draft.participants) {
    const value = valueOf(draft.strategy, draft.values[memberId]);
    if (value === null) return null;
    participants.push({ memberId, value });
  }
  return { strategy: draft.strategy, participants };
}

/**
 * Vista previa del reparto con las reglas del servidor. `allowed` son los miembros que
 * pueden participar, en orden canónico. Con un importe todavía no válido no hay partes ni
 * error: el formulario ya avisa del importe. `lines` es el desglose del ticket: el reparto
 * por líneas (`ITEMIZED`) reparte por él y, con cualquier estrategia, una línea asignada a
 * quien no participa da `RECEIPT_ASSIGNEE_INVALID` (RF-GAS-26 CA4, `assertAssigneesParticipate`).
 */
export function previewSplit(amountCents: number | null, draft: SplitDraft, allowed: readonly string[], lines: readonly ItemizedLine[] = []): SplitPreview {
  const input = draftToInput(draft);
  if (!input) return { input: null, parts: null, error: "SPLIT_INVALID", remaining: null };
  let remaining: number | null = null;
  const total = input.participants.reduce((sum, participant) => sum + (participant.value ?? 0), 0);
  if (draft.strategy === "CUSTOM" && amountCents !== null) remaining = amountCents - total;
  if (draft.strategy === "PERCENT") remaining = PERCENT_TOTAL - total;
  if (amountCents === null) return { input, parts: null, error: null, remaining };
  try {
    return { input, parts: computeExpenseSplit(amountCents, input, allowed, lines), error: null, remaining };
  } catch (error) {
    if (error instanceof SplitError) return { input, parts: null, error: error.code, remaining };
    return { input, parts: null, error: "SPLIT_INVALID", remaining };
  }
}

/** Borrador de un gasto NUEVO: el reparto predeterminado del hogar con los perfiles de los miembros. */
export function defaultDraft(strategy: "EQUAL" | "SHARES", profiles: readonly SplitProfile[]): SplitDraft {
  return {
    strategy,
    participants: profiles.filter((profile) => profile.includeInDefaultSplit).map((profile) => profile.memberId),
    values: strategy === "SHARES" ? Object.fromEntries(profiles.map((profile) => [profile.memberId, String(profile.defaultShares)])) : {},
  };
}

/**
 * Borrador para reeditar un gasto guardado, con su estrategia y sus valores (RF-GAS-13: los
 * porcentajes y los pesos se guardan para esto). `ITEMIZED` se reabre como tal solo si el
 * gasto conserva su desglose (`hasLines`); sin líneas, o con una estrategia que este editor
 * no conoce, se abre como importes exactos con las partes guardadas.
 */
export function draftFromSplits(
  strategy: string,
  splits: ReadonlyArray<{ memberId: string; amountCents: number; inputValue: number | null }>,
  decimalSeparator = ",",
  hasLines = false,
): SplitDraft {
  const participants = splits.map((split) => split.memberId);
  if (strategy === "ITEMIZED" && hasLines) return { strategy, participants, values: {} };
  if (strategy === "EQUAL" || strategy === "EXCLUSIVE") return { strategy, participants, values: {} };
  if (strategy === "PERCENT" && splits.every((split) => split.inputValue !== null)) {
    return { strategy, participants, values: Object.fromEntries(splits.map((split) => [split.memberId, formatPercent(split.inputValue ?? 0, decimalSeparator)])) };
  }
  if (strategy === "SHARES" && splits.every((split) => split.inputValue !== null)) {
    return { strategy, participants, values: Object.fromEntries(splits.map((split) => [split.memberId, String(split.inputValue)])) };
  }
  return { strategy: "CUSTOM", participants, values: Object.fromEntries(splits.map((split) => [split.memberId, formatAmountInput(split.amountCents, decimalSeparator)])) };
}

/**
 * Cambia la estrategia conservando a los participantes. Al pasar a `EXCLUSIVE` se queda el
 * primero; al pasar a `SHARES`, quien no tenga peso tecleado recibe el de su perfil (o 1).
 * Los valores de otra estrategia no se arrastran: un importe no es un porcentaje.
 */
export function withStrategy(draft: SplitDraft, strategy: InputSplitStrategy, profiles: readonly SplitProfile[] = []): SplitDraft {
  if (strategy === draft.strategy) return draft;
  const participants = strategy === "EXCLUSIVE" ? draft.participants.slice(0, 1) : draft.participants;
  const values = strategy === "SHARES" ? Object.fromEntries(profiles.map((profile) => [profile.memberId, String(profile.defaultShares)])) : {};
  return { strategy, participants, values };
}

/** Marca o desmarca a un participante. En `EXCLUSIVE` marcar a uno sustituye al anterior. */
export function toggleParticipant(draft: SplitDraft, memberId: string, included: boolean): SplitDraft {
  const without = draft.participants.filter((id) => id !== memberId);
  if (!included) return { ...draft, participants: without };
  const participants = draft.strategy === "EXCLUSIVE" ? [memberId] : [...without, memberId];
  const values = draft.strategy === "SHARES" && !draft.values[memberId] ? { ...draft.values, [memberId]: "1" } : draft.values;
  return { ...draft, participants, values };
}

/** Cambia lo tecleado para un miembro. */
export function withValue(draft: SplitDraft, memberId: string, text: string): SplitDraft {
  return { ...draft, values: { ...draft.values, [memberId]: text } };
}

/** Lo que el editor necesita saber de un miembro para el aviso de miembros sin cuenta. */
export interface SplitMemberInfo {
  id: string;
  hasAccount: boolean;
  /** `false` si ya no está en el hogar; por defecto, activo. */
  active?: boolean;
  /** Su parte en este gasto la pagan sus tutores (RF-GAS-19): no queda como deuda suya y no avisa. */
  hasGuardians?: boolean;
}

/**
 * Aviso del editor de reparto cuando participa un miembro sin cuenta (RF-GAS-18 CA4, decisión
 * D8): sin tutores (RF-GAS-19) su parte queda como deuda suya. Lo que propone:
 * repartir por pesos entre los adultos (`adults`) o quitar a los miembros sin cuenta
 * (`canExclude`: solo si queda alguien con cuenta participando).
 */
export interface AccountlessHint {
  /** Participantes sin cuenta con parte, en orden canónico. */
  accountless: string[];
  /**
   * Miembros con cuenta entre los que repartir por pesos: los que ya participan o, si no
   * participa ninguno, todos los activos con cuenta. En orden canónico.
   */
  adults: string[];
  /** Quitar a los miembros sin cuenta deja al menos un participante. */
  canExclude: boolean;
}

/**
 * ¿Hay que avisar de que participa un miembro sin cuenta? Puro: la web y la aplicación lo
 * llaman con los participantes efectivos y las partes que enseñan. Un miembro sin cuenta con
 * parte 0 (importe 0 o sin líneas asignadas) no genera deuda y no avisa; sin partes calculadas
 * (reparto aún no válido) cuenta con estar marcado. `null`: nada que avisar, o no hay ningún
 * adulto entre quien repartir. Nunca bloquea el guardado.
 */
export function accountlessHint(participants: readonly string[], members: readonly SplitMemberInfo[], parts: readonly SplitPart[] | null): AccountlessHint | null {
  const taking = (memberId: string) => {
    if (!participants.includes(memberId)) return false;
    if (!parts) return true;
    return (parts.find((part) => part.memberId === memberId)?.amountCents ?? 0) > 0;
  };
  const accountless = members.filter((member) => warnsAsSplitParticipant(member) && !member.hasGuardians && taking(member.id)).map((member) => member.id);
  if (accountless.length === 0) return null;
  const participatingAdults = members.filter((member) => !warnsAsSplitParticipant(member) && participants.includes(member.id)).map((member) => member.id);
  const adults = participatingAdults.length > 0 ? participatingAdults : members.filter((member) => !warnsAsSplitParticipant(member) && member.active !== false).map((member) => member.id);
  if (adults.length === 0) return null;
  return { accountless, adults, canExclude: participatingAdults.length > 0 };
}

/**
 * «Repartir por pesos entre los adultos» (decisión D8): pasa a `SHARES` con `memberIds` como
 * únicos participantes. Cada uno conserva el peso ya tecleado en `SHARES`; si no, el de su
 * perfil (o 1, RF-GAS-18).
 */
export function sharesAmong(draft: SplitDraft, memberIds: readonly string[], profiles: readonly SplitProfile[] = []): SplitDraft {
  const values: Record<string, string> = {};
  for (const memberId of memberIds) {
    const typed = draft.strategy === "SHARES" ? draft.values[memberId] : undefined;
    const profile = profiles.find((item) => item.memberId === memberId);
    values[memberId] = typed && SHARES_PATTERN.test(typed.trim()) ? typed : String(profile?.defaultShares ?? DEFAULT_SHARES);
  }
  return { strategy: "SHARES", participants: [...memberIds], values };
}

/** Quita a `memberIds` de los participantes, con la misma estrategia (decisión D8). */
export function withoutParticipants(draft: SplitDraft, memberIds: readonly string[]): SplitDraft {
  const participants = draft.participants.filter((memberId) => !memberIds.includes(memberId));
  return participants.length === draft.participants.length ? draft : { ...draft, participants };
}
