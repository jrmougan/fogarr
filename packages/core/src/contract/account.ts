import { z } from "zod";
import { REMOVED_ACCOUNT_NAMES, SECURITY_EVENT_KINDS } from "../kernel/account-policy";
import { openEnum } from "../lib/open-enum";
import { pageQuerySchema } from "./pagination";
import { PASSWORD_MAX_LENGTH } from "./schemas";

// Sesiones, historial de seguridad y borrado de la cuenta y del hogar (docs/spec/01-nucleo.md,
// RF-NUC-14, 17, 28, 35 y 156). Todo lo de cuenta exige SESIÓN WEB.

/** Una sesión web abierta. Nunca su token ni su IP. */
export const sessionSchema = z.object({
  id: z.string(),
  /** Navegador y sistema, deducidos de lo que dijo el navegador al entrar; `null` si no se reconocen. */
  browser: z.string().nullable(),
  os: z.string().nullable(),
  createdAt: z.string(),
  /** Última actividad, con unos minutos de retraso. */
  lastSeenAt: z.string(),
  /** La sesión que hace la petición. */
  current: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

export const sessionRemoveOutputSchema = z.object({ id: z.string(), revoked: z.literal(true) });
export const sessionRemoveOthersOutputSchema = z.object({ revoked: z.number().int() });

export const securityEventListInputSchema = pageQuerySchema;

/** Una entrada del historial de seguridad de MI cuenta. */
export const securityEventSchema = z.object({
  id: z.string(),
  kind: openEnum(SECURITY_EVENT_KINDS),
  createdAt: z.string(),
  ip: z.string().nullable(),
  /** Lo hizo otra persona, que administra la instancia. No se dice quién. */
  byAdmin: z.boolean(),
  /** Nombre del dispositivo o de la clave de API, si aún existe, o del hogar que borré. */
  subject: z.string().nullable(),
  /** Por qué, si se sabe (`PASSWORD_CHANGED`, `USER`…). */
  reason: z.string().nullable(),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;

const passwordField = z.string().min(1).max(PASSWORD_MAX_LENGTH);

/** `data` de 403 `CONFIRMATION_REQUIRED`. */
export const confirmationRequiredDataSchema = z.object({ method: openEnum(["password", "signIn"]) });

/** Un hogar que impide borrar la cuenta: soy su único propietario. */
export const accountRemovalBlockerSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Hay otro miembro activo con cuenta a quien pasárselo. Si no, solo queda borrarlo. */
  canTransfer: z.boolean(),
});

/** Lo que pasaría al borrar mi cuenta (`me.removalCheck`). No cambia nada. */
export const accountRemovalCheckSchema = z.object({
  method: openEnum(["password", "signIn"]),
  /** Con `signIn`: he entrado hace poco y ya puedo borrarla. Con `password`, siempre `false`. */
  recentlySignedIn: z.boolean(),
  blockers: z.array(accountRemovalBlockerSchema),
  /** Soy la única persona que administra la instalación: tampoco se puede. */
  lastAdmin: z.boolean(),
  /** Hogares compartidos en los que quedaría mi ficha sin cuenta. */
  sharedHouseholds: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Mi hogar personal, que se borraría entero; `null` si no existe. */
  personalHouseholdId: z.string().nullable(),
  /** @since 50 Hogares míos a la espera de borrarse. `recoverable`: queda otra persona propietaria que puede recuperarlo. */
  pendingRemovals: z.array(z.object({ id: z.string(), name: z.string(), recoverable: z.boolean() })).optional(),
});
export type AccountRemovalCheck = z.infer<typeof accountRemovalCheckSchema>;

/** `me.remove`. Sin `password` solo en una cuenta que no tiene. */
export const accountRemoveInputSchema = z.object({
  password: passwordField.optional(),
  /** Con qué nombre quedo en los hogares compartidos: el que tengo o «Antiguo miembro». */
  memberName: z.enum(REMOVED_ACCOUNT_NAMES),
});
export type AccountRemoveInput = z.infer<typeof accountRemoveInputSchema>;
export const accountRemoveOutputSchema = z.object({ removed: z.literal(true) });

export const householdSetTypeInputSchema = z.object({ type: z.enum(["PERSONAL", "HOME", "GROUP", "EPHEMERAL"]) });
export type HouseholdSetTypeInput = z.infer<typeof householdSetTypeInputSchema>;

/** `households.transferOwnership`. Sin `password` solo en una cuenta que no tiene. */
export const householdTransferInputSchema = z.object({ memberId: z.string().min(1).max(64), password: passwordField.optional() });
export type HouseholdTransferInput = z.infer<typeof householdTransferInputSchema>;

/** `households.remove`. `confirmName`: el nombre del hogar, escrito a mano. */
export const householdRemoveInputSchema = z.object({
  confirmName: z.string().max(200),
  password: passwordField.optional(),
});
export type HouseholdRemoveInput = z.infer<typeof householdRemoveInputSchema>;
/** `dueAt` (revisión 50): el hogar ya está cerrado y se borrará entonces, salvo que se recupere antes. */
export const householdRemoveOutputSchema = z.object({ id: z.string(), removed: z.literal(true), dueAt: z.string().optional() });

/** Un hogar mío a la espera de borrarse (`householdRemovals.list`): lo único que se puede hacer es recuperarlo. */
export const householdPendingRemovalSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  /** A partir de cuándo se borra. */
  dueAt: z.string(),
});
export type HouseholdPendingRemoval = z.infer<typeof householdPendingRemovalSchema>;
export const householdRestoreOutputSchema = z.object({ id: z.string(), restored: z.literal(true) });
