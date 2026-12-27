import type { Kysely } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, type DB } from "@/core/db";

/** Lo que hace un administrador, en el historial de seguridad (`core_security_event`). */
export type AdminEventKind =
  | "admin.userCreated"
  | "admin.userDisabled"
  | "admin.userEnabled"
  | "admin.adminGranted"
  | "admin.adminRevoked"
  | "admin.resetLinkCreated"
  | "admin.twoFactorRemoved"
  | "admin.deviceRevoked"
  | "admin.chatProfileSet"
  | "admin.householdQuotaSet"
  | "admin.settingsChanged"
  | "admin.backupRequested"
  | "admin.confirmationFailed";

/**
 * Anota una acción de administración, en la MISMA transacción que la hace. La fila es de la cuenta
 * afectada (`userId`) y dice quién la hizo (`detail.byUserId`); lo que no es de ninguna cuenta
 * (ajustes, cuotas, copias) se anota en la del propio administrador. Nunca lleva enlaces ni correos.
 */
export async function recordAdminEvent(
  db: Kysely<DB>,
  event: { kind: AdminEventKind; userId: string; byUserId: string; ip: string | null; deviceId?: string; detail?: Record<string, string | number | boolean | null>; now: Date },
): Promise<void> {
  await db
    .insertInto("core_security_event")
    .values({
      id: createId(),
      userId: event.userId,
      kind: event.kind,
      deviceId: event.deviceId ?? null,
      ip: event.ip,
      detail: jsonb({ ...event.detail, byUserId: event.byUserId }),
      createdAt: event.now,
    })
    .execute();
}
