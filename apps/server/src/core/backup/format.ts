// Decisiones PURAS de las copias de seguridad (03-tenancy-y-seguridad.md, apartado 8.3):
// nombres de fichero, retención, cabecera y si una copia puede restaurarse en esta imagen.
import { compareVersions } from "@/core/config";

/**
 * Clases de copia:
 * - `auto`: la del trabajo `core.backup.run` (`fogarr-<versión>-<fecha>.sql.gz`). Es la única
 *   que rota con `FOGARR_BACKUP_KEEP`.
 * - `web`: la que se pide en `/admin/backups` (`fogarr-web-…`). Se conservan las `WEB_BACKUP_KEEP`
 *   últimas; las que se pidieron allí antes de tener nombre propio son `manual` y no se borran.
 * - `manual`: la de `fogarr backup` (`fogarr-manual-…`). La rotación nunca la borra.
 * - `pre-migrate`: el volcado previo a las migraciones (`pre-migrate-<versiónAnterior>-…`).
 */
export type BackupKind = "auto" | "web" | "manual" | "pre-migrate";
export type BackupExtension = "sql.gz" | "tar";

/** Volcados previos a migrar que se conservan (docs/spec/01-nucleo.md, RF-NUC-132). */
export const PRE_MIGRATE_KEEP = 3;

/** Sufijo de una copia a medio escribir. Nunca es un nombre de copia válido. */
export const PARTIAL_SUFFIX = ".partial";

/** Nombres dentro de un `.tar` con adjuntos. */
export const ARCHIVE_DUMP_NAME = "database.sql.gz";
export const ARCHIVE_ATTACHMENTS_DIR = "attachments";

const PREFIX: Record<BackupKind, string> = { auto: "fogarr-", web: "fogarr-web-", manual: "fogarr-manual-", "pre-migrate": "pre-migrate-" };
const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?`;
const NAME_PATTERN = new RegExp(String.raw`^(fogarr-web-|fogarr-manual-|fogarr-|pre-migrate-)(${VERSION})-(\d{8}-\d{6})\.(sql\.gz|tar)$`);

/** `AAAAMMDD-HHMMSS` en UTC: ordena igual como texto que como instante. */
export function backupStamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

export function backupFileName(kind: BackupKind, version: string, now: Date, extension: BackupExtension = "sql.gz"): string {
  // Una versión con otra forma (no SemVer) no debe producir un nombre que luego no se reconozca.
  const safeVersion = new RegExp(`^${VERSION}$`).test(version) ? version : "0.0.0";
  return `${PREFIX[kind]}${safeVersion}-${backupStamp(now)}.${extension}`;
}

export interface ParsedBackupName {
  kind: BackupKind;
  version: string;
  stamp: string;
  extension: BackupExtension;
}

/** Reconoce un nombre de copia COMPLETA. Cualquier otra cosa (también `*.partial`) es `null`. */
export function parseBackupFileName(name: string): ParsedBackupName | null {
  const match = NAME_PATTERN.exec(name);
  if (!match) return null;
  const kind = (Object.keys(PREFIX) as BackupKind[]).find((key) => PREFIX[key] === match[1]) as BackupKind;
  return { kind, version: match[2] as string, stamp: match[3] as string, extension: match[4] as BackupExtension };
}

/**
 * Qué copias de una clase sobran: todas menos las `keep` más recientes. Solo mira los nombres
 * que reconoce como copias de ESA clase; nunca devuelve otra cosa (ni copias manuales al
 * rotar las automáticas, ni ficheros ajenos).
 */
export function expiredBackups(names: readonly string[], kind: BackupKind, keep: number): string[] {
  const ofKind = names
    .map((name) => ({ name, parsed: parseBackupFileName(name) }))
    .filter((entry) => entry.parsed?.kind === kind)
    .sort((a, b) => (a.parsed as ParsedBackupName).stamp.localeCompare((b.parsed as ParsedBackupName).stamp) || a.name.localeCompare(b.name));
  return ofKind.slice(0, Math.max(0, ofKind.length - Math.max(1, keep))).map((entry) => entry.name);
}

/** Versión del formato de la cabecera. */
export const BACKUP_FORMAT = 1;
const HEADER_PREFIX = "-- fogarr-backup: ";
/** Última línea del volcado: sin ella, el fichero está truncado. */
export const BACKUP_TRAILER = "-- fogarr-backup-end";

export interface BackupHeader {
  format: number;
  kind: BackupKind;
  /** Versión del servidor que hizo la copia. */
  version: string;
  /** Instante ISO de la copia. */
  createdAt: string;
  /** Migraciones aplicadas en la base de datos copiada (`<propietario>/<nombre>`). */
  migrations: string[];
}

/** Primera línea del volcado: un comentario SQL con los metadatos de la copia. */
export function encodeBackupHeader(header: BackupHeader): string {
  return `${HEADER_PREFIX}${JSON.stringify(header)}\n`;
}

export function parseBackupHeader(line: string): BackupHeader | null {
  if (!line.startsWith(HEADER_PREFIX)) return null;
  try {
    const value = JSON.parse(line.slice(HEADER_PREFIX.length)) as Partial<BackupHeader>;
    if (
      typeof value.format !== "number" ||
      typeof value.version !== "string" ||
      typeof value.createdAt !== "string" ||
      !Array.isArray(value.migrations) ||
      !value.migrations.every((item) => typeof item === "string")
    ) {
      return null;
    }
    const kind: BackupKind = value.kind === "auto" || value.kind === "web" || value.kind === "pre-migrate" ? value.kind : "manual";
    return { format: value.format, kind, version: value.version, createdAt: value.createdAt, migrations: value.migrations };
  } catch {
    return null;
  }
}

export type RestoreVerdict = { ok: true } | { ok: false; reason: string };

/**
 * ¿Puede esta imagen restaurar esa copia? No, si la hizo una versión POSTERIOR del servidor,
 * si su esquema tiene migraciones que esta imagen no conoce o si el formato es más nuevo
 * (docs/spec/01-nucleo.md, RF-NUC-131). Una copia anterior sí: después se migra.
 */
export function checkRestorable(
  header: BackupHeader,
  image: { version: string; migrations: readonly string[] },
): RestoreVerdict {
  if (header.format > BACKUP_FORMAT) {
    return { ok: false, reason: `la copia usa un formato más nuevo (${header.format}) que el de este servidor (${BACKUP_FORMAT})` };
  }
  if (compareVersions(header.version, image.version) > 0) {
    return {
      ok: false,
      reason: `la copia es de fogarr ${header.version} y este servidor es el ${image.version}: no se restaura una copia de una versión posterior. Usa una imagen igual o más nueva`,
    };
  }
  const known = new Set(image.migrations);
  const unknown = header.migrations.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: `el esquema de la copia tiene migraciones que este servidor no conoce (${unknown.slice(0, 3).join(", ")}${unknown.length > 3 ? "…" : ""}): es de una versión posterior`,
    };
  }
  return { ok: true };
}

/** Variables de libpq (`PGHOST`, `PGPASSWORD`…) equivalentes a una URL `postgresql://`. */
export function libpqEnv(url: string): Record<string, string> {
  const parsed = new URL(url);
  const env: Record<string, string> = {
    PGHOST: parsed.hostname,
    PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, "")),
  };
  if (parsed.port) env["PGPORT"] = parsed.port;
  if (parsed.username) env["PGUSER"] = decodeURIComponent(parsed.username);
  if (parsed.password) env["PGPASSWORD"] = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode) env["PGSSLMODE"] = sslmode;
  return env;
}

/** Destino de una conexión SIN la contraseña, para enseñarlo a quien confirma una restauración. */
export function describeTarget(url: string): string {
  const parsed = new URL(url);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  return `${database} en ${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
}
