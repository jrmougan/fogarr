import { isPlainDate, type PlainDate } from "./dates";

// Turnos (docs/spec/01-nucleo.md, RF-NUC-168; 02-arquitectura-modular.md, apartado 6.14). El
// MISMO cálculo en el servidor, la web y la aplicación: los módulos no tienen el suyo. Puro: la
// fecha entra por parámetro.

export const ROTATION_MODES = ["OCCURRENCE", "DAY", "WEEK"] as const;
export type RotationMode = (typeof ROTATION_MODES)[number];

/** Miembros de una rotación: al menos uno; como mucho, los que caben en un hogar. */
export const ROTATION_MAX_MEMBERS = 50;

/** Lo que el cálculo necesita de una rotación. `memberIds`, en orden. */
export interface RotationState {
  mode: RotationMode;
  memberIds: readonly string[];
  /** Fecha de partida: obligatoria en `DAY` y `WEEK`. */
  anchorDate: PlainDate | null;
  /** A quién le toca en `OCCURRENCE`; en `DAY` y `WEEK` no se usa. */
  currentMemberId: string | null;
}

/** ¿Puede tener turno? Por defecto, todos. El servidor descarta a quien no ve el módulo. */
export type RotationEligibility = (memberId: string) => boolean;

const anyone: RotationEligibility = () => true;

const dayNumber = (date: PlainDate) => Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000);
/** 0 = lunes … 6 = domingo. El día 0 de la cuenta (1970-01-01) fue jueves. */
const weekdayIndex = (day: number) => (((day + 3) % 7) + 7) % 7;
const mod = (value: number, n: number) => ((value % n) + n) % n;

/** El primero que puede tener turno empezando en la posición `start` (incluida), o `null`. */
function firstEligibleFrom(memberIds: readonly string[], start: number, eligible: RotationEligibility): string | null {
  const n = memberIds.length;
  for (let offset = 0; offset < n; offset += 1) {
    const candidate = memberIds[mod(start + offset, n)] as string;
    if (eligible(candidate)) return candidate;
  }
  return null;
}

/** Periodos (días o semanas de lunes a domingo) entre la fecha de partida y `date`; negativo antes de ella. */
export function rotationPeriodIndex(mode: "DAY" | "WEEK", anchorDate: PlainDate, date: PlainDate): number {
  const anchor = dayNumber(anchorDate);
  const day = dayNumber(date);
  if (mode === "DAY") return day - anchor;
  const mondayOfAnchor = anchor - weekdayIndex(anchor);
  return Math.floor((day - mondayOfAnchor) / 7);
}

/**
 * A quién le toca la ocurrencia del día `date` (RF-NUC-168 c y d).
 *
 * - `DAY` y `WEEK`: `índice = floor(periodos desde anchorDate) mod n`, no depende de si se hizo.
 * - `OCCURRENCE`: el miembro de turno; si ya no está en la lista, el primero.
 *
 * Si al que le toca no puede tenerlo (`eligible`), pasa al siguiente de la lista. `null` si no
 * queda nadie.
 */
export function assigneeFor(rotation: RotationState, date: PlainDate, eligible: RotationEligibility = anyone): string | null {
  const { memberIds } = rotation;
  if (memberIds.length === 0) return null;
  if (rotation.mode === "OCCURRENCE") {
    const position = rotation.currentMemberId === null ? -1 : memberIds.indexOf(rotation.currentMemberId);
    return firstEligibleFrom(memberIds, Math.max(position, 0), eligible);
  }
  if (rotation.anchorDate === null || !isPlainDate(rotation.anchorDate) || !isPlainDate(date)) return null;
  return firstEligibleFrom(memberIds, mod(rotationPeriodIndex(rotation.mode, rotation.anchorDate, date), memberIds.length), eligible);
}

/**
 * `OCCURRENCE`: a quién le toca después de `current` (el siguiente de la lista, dando la vuelta).
 * Si `current` ya no está en la lista, el primero. `null` si no queda nadie.
 */
export function nextAssignee(memberIds: readonly string[], current: string | null, eligible: RotationEligibility = anyone): string | null {
  if (memberIds.length === 0) return null;
  const position = current === null ? -1 : memberIds.indexOf(current);
  return firstEligibleFrom(memberIds, position + 1, eligible);
}

/**
 * Quién va después de la ocurrencia del día `date`, para enseñarlo («después, Berta»). En
 * `OCCURRENCE` es el siguiente de la lista; en `DAY` y `WEEK`, el del periodo siguiente.
 */
export function followingAssignee(rotation: RotationState, date: PlainDate, eligible: RotationEligibility = anyone): string | null {
  if (rotation.mode === "OCCURRENCE") return nextAssignee(rotation.memberIds, assigneeFor(rotation, date, eligible), eligible);
  if (rotation.anchorDate === null || rotation.memberIds.length === 0) return null;
  const index = rotationPeriodIndex(rotation.mode, rotation.anchorDate, date);
  return firstEligibleFrom(rotation.memberIds, mod(index + 1, rotation.memberIds.length), eligible);
}

/**
 * Quita a un miembro de la lista (sale del hogar). Devuelve la lista nueva y, en `OCCURRENCE`,
 * a quién le toca ahora: si era su turno, al siguiente (RF-NUC-168 g).
 */
export function withoutMember(rotation: RotationState, memberId: string): { memberIds: string[]; currentMemberId: string | null } {
  const memberIds = rotation.memberIds.filter((id) => id !== memberId);
  if (rotation.mode !== "OCCURRENCE") return { memberIds, currentMemberId: null };
  if (rotation.currentMemberId !== memberId) return { memberIds, currentMemberId: rotation.currentMemberId !== null && memberIds.includes(rotation.currentMemberId) ? rotation.currentMemberId : (memberIds[0] ?? null) };
  return { memberIds, currentMemberId: nextAssignee(rotation.memberIds, memberId, (id) => id !== memberId) };
}
