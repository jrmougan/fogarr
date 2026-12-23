import type { ModuleDescriptor } from "@fogarr/core/kernel";
import type { Env } from "@/core/config";
import type { JobRunner } from "@/core/jobs";
import type { Actor, ModuleLifecycle } from "@/core/kernel";

/**
 * Lo que la administración necesita del arranque. Del entorno entra SOLO lo que se nombra aquí:
 * ni `DATABASE_URL`, ni `FOGARR_SECRET`, ni claves de proveedores llegan a este servicio.
 */
export interface AdminConfig {
  /** Dirección pública (`FOGARR_URL`), para componer los enlaces de un solo uso. */
  publicUrl: string;
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly string[];
  lifecycle: (moduleId: string) => ModuleLifecycle | undefined;
  /** Para el hogar personal de una cuenta nueva, como en el registro. */
  personalHouseholdName: string;
  defaults: { timezone: string; currency: string; locale: string };
  env: Pick<
    Env,
    | "FOGARR_URL"
    | "FOGARR_INSTANCE_NAME"
    | "FOGARR_REGISTRATION"
    | "FOGARR_MAX_MEMBERS"
    | "FOGARR_MAX_UPLOAD_MB"
    | "FOGARR_DATA_DIR"
    | "FOGARR_WORKER"
    | "FOGARR_BACKUP_CRON"
    | "FOGARR_BACKUP_KEEP"
    | "FOGARR_PUSH"
    | "FOGARR_PUSH_CONTENT"
    | "FOGARR_DEVICE_PAIRING"
  >;
  /** Emisor del SSO configurado, o `null`: un vínculo con otro ya no sirve para entrar. */
  ssoIssuer: string | null;
  /** Nombres de los proveedores de lectura de tickets configurados. Ni direcciones ni claves. */
  ocrProviders: readonly string[];
  /** Cola de trabajos: pedir una copia y saber si el proceso la tiene en marcha. */
  jobs: Pick<JobRunner, "enqueue" | "status">;
  startedAt: Date;
}

let current: AdminConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. */
export function configureAdmin(config: AdminConfig): void {
  current = config;
}

export function adminConfig(): AdminConfig {
  if (!current) throw new Error("La administración no está configurada (falta `configureAdmin` en el arranque)");
  return current;
}

/** Quién pide y desde dónde. Lo compone el router; el servicio empieza por `requireInstanceAdmin(call.actor)`. */
export interface AdminCall {
  actor: Actor;
  clientIp: string | null;
  now: Date;
}

/** Quien pide una acción que exige confirmación reciente: hace falta saber en qué sesión. */
export interface ConfirmableCall extends AdminCall {
  /** `core_session.id` de la petición; `null` si ya no existe. */
  sessionId: string | null;
}
