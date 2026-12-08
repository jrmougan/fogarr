import type { HouseholdStatus, HouseholdType, MemberRole } from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import type { TenantDb } from "@/core/db";

/** Quién llama. Lo resuelve `resolveActor` (único código que lee credenciales). */
export interface Actor {
  kind: "user" | "guest" | "api" | "system";
  userId: string | null;
  /** Presente si la llamada llega desde la aplicación móvil. */
  deviceId: string | null;
}

/**
 * Contexto de hogar. Todos los servicios lo reciben y nunca leen cookies ni cabeceras
 * por su cuenta (02-arquitectura-modular.md, apartado 6).
 */
export interface HouseholdContext {
  householdId: string;
  household: {
    id: string;
    name: string;
    type: HouseholdType;
    status: HouseholdStatus;
    timezone: string;
    currency: string;
    locale: Locale;
  };
  member: { id: string; displayName: string; role: MemberRole; userId: string | null };
  actor: Actor;
  can(permission: string): boolean;
  /** Cliente Kysely acotado al hogar (03-tenancy-y-seguridad.md, apartado 4). */
  db: TenantDb;
  now: Date;
}
