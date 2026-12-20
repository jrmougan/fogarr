import type { HouseholdStatus, HouseholdType, MemberRole, ModuleId, PermissionDenial } from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import type { TenantDb } from "@/core/db";

/** Quién llama. Lo resuelve `resolveActor` (único código que lee credenciales). */
export interface Actor {
  kind: "user" | "guest" | "api" | "system";
  userId: string | null;
  /** Presente si la llamada llega desde la aplicación móvil. */
  deviceId: string | null;
  /**
   * Presente si la llamada llega con una clave de API (`kind = "api"`). `householdId` es el
   * hogar al que está limitada, o `null` si vale para todos los del usuario: cualquier otro
   * hogar responde 404 (`loadHouseholdContext`) y las rutas de cuenta, 403 (`@/core/http`).
   */
  apiKey?: { id: string; householdId: string | null };
  /**
   * Actor sintético de SOLO LECTURA: la descarga pública de un feed ICS (`@/core/calendar`), que
   * lee la agenda con los permisos del dueño del feed. Nunca es una sesión web y el contexto que
   * lo lleva niega todo permiso que no sea de lectura.
   */
  readOnly?: true;
}

/**
 * ¿Llega la petición por una SESIÓN WEB (cookie)? Ni credencial de dispositivo ni clave de
 * API. Lo exige la seguridad de la cuenta: contraseña, emparejar dispositivos…
 * (03-tenancy-y-seguridad.md, apartado 5.3).
 */
export function isWebSession(actor: Actor): actor is Actor & { kind: "user"; userId: string; deviceId: null } {
  return actor.kind === "user" && actor.userId !== null && actor.deviceId === null && actor.readOnly !== true;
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
    /** Emoji o nombre de icono; `null` si no se ha elegido. */
    icon: string | null;
  };
  member: { id: string; displayName: string; role: MemberRole; userId: string | null };
  actor: Actor;
  can(permission: string): boolean;
  /**
   * Por qué se deniega un permiso, o `null` si se concede. Lo usan `requirePermission` y la
   * cadena de guardas para responder 409 `HOUSEHOLD_NOT_WRITABLE` (y no 403) cuando lo único
   * que lo impide es que el hogar está archivado.
   */
  denial(permission: string): PermissionDenial | null;
  /**
   * ¿Ve este miembro lo que viene de ese módulo? Exige el módulo activo en el hogar (y no
   * retirado de la instancia) y que su acceso por miembro y módulo no sea `NONE`
   * (docs/spec/01-nucleo.md, RF-NUC-36). Lo usan los servicios del núcleo que enseñan cosas
   * enlazadas a entidades de un módulo (adjuntos, recordatorios, actividad).
   */
  canAccessModule(moduleId: ModuleId): boolean;
  /** Cliente Kysely acotado al hogar (03-tenancy-y-seguridad.md, apartado 4). */
  db: TenantDb;
  now: Date;
}
