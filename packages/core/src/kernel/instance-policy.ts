/**
 * Administración de la instancia (docs/spec/01-nucleo.md, RF-NUC-05, 18, 22, 67, 68, 77 y 133).
 * Reglas puras y listas cerradas que comparten el servidor y la web.
 */

/** Quién puede crear hogares (RF-NUC-22). */
export const HOUSEHOLD_CREATION_POLICIES = ["anyUser", "adminOnly"] as const;
export type HouseholdCreationPolicy = (typeof HOUSEHOLD_CREATION_POLICIES)[number];

export function canCreateHouseholds(policy: HouseholdCreationPolicy, isInstanceAdmin: boolean): boolean {
  return policy === "anyUser" || isInstanceAdmin;
}

/** Cuota de adjuntos, en MB (1 MB = 1024 × 1024 bytes). Como mucho, 10 TB. */
export const ATTACHMENT_QUOTA_MAX_MB = 10 * 1024 * 1024;
export const BYTES_PER_MB = 1024 * 1024;

/** Cuota que vale para un hogar, en bytes: la suya o, si no tiene, la de la instancia. `null`: sin límite. */
export function effectiveQuotaBytes(householdQuotaMb: number | null, defaultQuotaMb: number | null): number | null {
  const quotaMb = householdQuotaMb ?? defaultQuotaMb;
  return quotaMb === null ? null : quotaMb * BYTES_PER_MB;
}

/** Un enlace para fijar la PRIMERA contraseña de una cuenta creada por el administrador: 24 horas. */
export const FIRST_PASSWORD_TTL_MS = 24 * 60 * 60_000;

/** Lo que vale confirmar la contraseña antes de una acción delicada de `/admin`, solo en esa sesión: 10 minutos. */
export const ADMIN_CONFIRMATION_TTL_MS = 10 * 60_000;

/** Cómo se confirma: con la contraseña o, en una cuenta que no tiene (solo SSO), volviendo a entrar. */
export type AdminConfirmationMethod = "password" | "signIn";

/** Copias pedidas desde `/admin/backups` que se conservan (RF-NUC-133). */
export const WEB_BACKUP_KEEP = 5;

/** Lo que comprueba `/admin/status`, en el orden en que se enseña. */
export const STATUS_CHECK_IDS = ["worker", "backup", "disk", "https", "push", "pairing", "ocr", "mail", "version"] as const;
export type StatusCheckId = (typeof STATUS_CHECK_IDS)[number];

/** `ok`: bien; `info`: apagado o sin configurar a propósito; `warning`: conviene actuar; `error`: algo no funciona. */
export const STATUS_LEVELS = ["ok", "info", "warning", "error"] as const;
export type StatusLevel = (typeof STATUS_LEVELS)[number];

/**
 * Resultado de cada comprobación, con su nivel FIJO. El texto lo pone el cliente
 * (`core.admin.status.reasons.<reason>`: `title`, `body` y, salvo en `ok`, `action`: qué hacer).
 * Entre paréntesis, sus `params`: los `…At` son instantes ISO y los `…Bytes`, bytes.
 */
export const STATUS_REASON_LEVELS = {
  /** Los trabajos se ejecutan (`lastSeenAt`). */
  workerOk: "ok",
  /** El servidor acaba de arrancar y el trabajador aún no ha dado señales. */
  workerStarting: "info",
  /** `FOGARR_WORKER=inline` y sin señales (`lastSeenAt`, ausente si nunca): reiniciar y mirar los registros. */
  workerDown: "error",
  /** `FOGARR_WORKER=off` y sin señales (`lastSeenAt`): arrancar `fogarr worker`. */
  workerSeparateDown: "error",
  /** El trabajador aparte es de otra versión (`workerVersion`, `serverVersion`). */
  workerVersionMismatch: "warning",
  /** (`lastBackupAt`, `sizeBytes`) */
  backupOk: "ok",
  /** La última falló (`failedAt`, `error`). */
  backupFailed: "error",
  /** `FOGARR_BACKUP_CRON=off`. */
  backupOff: "warning",
  /** Está programada y aún no se ha hecho ninguna. */
  backupNever: "warning",
  /** La última es demasiado antigua para su programación (`lastBackupAt`). */
  backupStale: "warning",
  /** El fichero de la última copia ya no está en la carpeta (`file`). */
  backupMissing: "warning",
  /** (`freeBytes`, `totalBytes`) */
  diskOk: "ok",
  diskLow: "warning",
  diskCritical: "error",
  /** No se ha podido leer la carpeta de datos. */
  diskUnknown: "warning",
  httpsOk: "ok",
  /** `http://` en esta misma máquina (desarrollo). */
  httpLocal: "info",
  /** `http://` en red: contraseñas y cookies viajan sin cifrar. */
  httpInsecure: "warning",
  pushGeneric: "ok",
  pushFull: "info",
  pushOff: "info",
  pairingOn: "ok",
  pairingOff: "info",
  /** (`providers`: nombres separados por comas). Solo dice que está configurado: no llama al proveedor. */
  ocrOn: "ok",
  ocrOff: "info",
  /** Sin `FOGARR_SMTP_URL`: no se envía correo (RF-NUC-92). */
  mailUnavailable: "info",
  /** Configurado y sin ningún envío todavía. */
  mailUntested: "info",
  /** El último envío salió (`sentAt`). */
  mailOk: "ok",
  /** El último envío falló por culpa del servidor o de su configuración (`failedAt`, `code`: `MAIL_ERROR_CODES`). */
  mailFailing: "warning",
  /** `FOGARR_SMTP_TLS=off` hacia un servidor de fuera de la red: los correos y la clave viajan sin cifrar. */
  mailInsecure: "warning",
  /** (`version`, `apiRevision`) */
  versionInstalled: "ok",
} as const satisfies Record<string, StatusLevel>;
export type StatusReason = keyof typeof STATUS_REASON_LEVELS;
export const STATUS_REASONS = Object.keys(STATUS_REASON_LEVELS) as [StatusReason, ...StatusReason[]];

/** Clases de copia que lista `/admin/backups`: la programada, la pedida allí, la de la consola y la previa a migrar. */
export const BACKUP_KINDS = ["auto", "web", "manual", "pre-migrate"] as const;
