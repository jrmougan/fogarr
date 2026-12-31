import { OWN_ROW_NOTICES, REMINDERS_SCOPE, type OwnRowNotice } from "@fogarr/core/contract";
import { isModuleId, type ModuleId } from "@fogarr/core/kernel";

// A qué ámbito de las preferencias pertenece un aviso y qué canales admite (docs/spec/01-nucleo.md,
// RF-NUC-94). Funciones puras: las usan `notify` al crear y las entregas al enviar.

/** `account`: seguridad de la cuenta, nunca silenciable. `household`: lo demás del núcleo, sin fila propia. */
export type NoticeScope = "account" | "household" | typeof REMINDERS_SCOPE | ModuleId | OwnRowNotice;
/** Canales que una persona puede apagar: la bandeja no. */
export type OptionalChannel = "PUSH" | "EMAIL" | "CHAT";

/** Ámbito de «Silenciar este hogar» en `core_notification_preference`. */
export const MUTE_SCOPE = "*";

/** Propietario de un tipo de aviso: su primer segmento (`expenses.settlement.requested` → `expenses`). */
export const ownerOf = (type: string) => type.slice(0, type.indexOf("."));

/** Avisos de la seguridad de la cuenta: siempre salen, y su texto nunca viaja por push. */
export const isAccountNotice = (type: string) => type.startsWith("core.account.");

const isOwnRow = (value: string): value is OwnRowNotice => (OWN_ROW_NOTICES as readonly string[]).includes(value);

/** Módulo del que depende una fila de las preferencias: ella misma, o el del tipo si es una fila propia. */
export const moduleOfScope = (scope: string) => (isOwnRow(scope) ? ownerOf(scope) : scope);

export function scopeOf(type: string): NoticeScope {
  if (isAccountNotice(type)) return "account";
  // Por el tipo, no por la entidad: el recordatorio de un módulo es un recordatorio.
  if (type.startsWith("core.reminder.") || type.startsWith("core.rotation.")) return REMINDERS_SCOPE;
  if (isOwnRow(type)) return type;
  const owner = ownerOf(type);
  return isModuleId(owner) ? owner : "household";
}

/** Una fila de `core_notification_preference` de UN usuario en UN hogar. */
export interface PreferenceRow {
  scope: string;
  channel: OptionalChannel | "IN_APP";
  enabled: boolean;
}

/**
 * Lo elegido para una fila de la pantalla; sin elegir, push y chat en todo y correo solo en los recordatorios. Una
 * fila propia sin tocar hereda la de su módulo: quien lo apagó antes de que existiera no empieza a recibirla.
 */
export function chosenFor(rows: readonly PreferenceRow[], scope: string, channel: OptionalChannel): boolean {
  const chosen = rows.find((row) => row.scope === scope && row.channel === channel)?.enabled;
  if (chosen !== undefined) return chosen;
  return isOwnRow(scope) ? chosenFor(rows, ownerOf(scope), channel) : channel !== "EMAIL" || scope === REMINDERS_SCOPE;
}

/** Silenciar es del hogar entero: quien lo hizo antes de que existiera un canal tampoco recibe nada por él. */
export const isMuted = (rows: readonly PreferenceRow[]): boolean => rows.some((row) => row.scope === MUTE_SCOPE && !row.enabled);

/** ¿Sale este aviso por este canal? */
export function admits(rows: readonly PreferenceRow[], type: string, channel: OptionalChannel): boolean {
  const scope = scopeOf(type);
  if (scope === "account") return true;
  if (isMuted(rows)) return false;
  return scope === "household" ? channel !== "EMAIL" : chosenFor(rows, scope, channel);
}
