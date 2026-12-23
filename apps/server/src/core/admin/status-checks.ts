import type { InstanceStatus, MailErrorCode } from "@fogarr/core/contract";
import { BYTES_PER_MB, STATUS_CHECK_IDS, STATUS_REASON_LEVELS, type StatusCheckId, type StatusReason } from "@fogarr/core/kernel";

// Qué dice `/admin/status` a partir de hechos ya recogidos (docs/spec/01-nucleo.md, RF-NUC-05).
// Funciones puras: ni base de datos, ni disco, ni reloj.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** El latido se escribe cada minuto: con cinco sin él, el trabajador no está. */
export const HEARTBEAT_STALE_MS = 5 * MINUTE;
const DISK_CRITICAL_BYTES = 200 * BYTES_PER_MB;
const DISK_LOW_BYTES = 1024 * BYTES_PER_MB;
const DISK_LOW_RATIO = 0.1;
/** Antigüedad admitida si la programación no se deja leer. */
const DEFAULT_BACKUP_MAX_AGE_MS = 8 * DAY;

export interface StatusFacts {
  now: Date;
  startedAt: Date;
  serverVersion: string;
  apiRevision: number;
  worker: "inline" | "off";
  heartbeat: { at: Date; version: string } | null;
  backup: {
    /** `null`: `FOGARR_BACKUP_CRON=off`. */
    cron: string | null;
    /** `error`, ya saneado. */
    last: { ok: boolean; at: string; file: string | null; sizeBytes: number | null; error: string | null } | null;
    /** ¿Está en la carpeta el fichero de la última? `null`: no se ha podido mirar. */
    fileExists: boolean | null;
  };
  /** `null`: no se ha podido leer. */
  disk: { freeBytes: number; totalBytes: number } | null;
  publicUrl: string;
  push: "off" | "generic" | "full";
  pairing: boolean;
  /** Solo nombres. */
  ocrProviders: readonly string[];
  /** `null`: sin `FOGARR_SMTP_URL`. */
  mail: { sentAt: string | null; failure: { at: string; code: MailErrorCode } | null; insecure: boolean } | null;
}

type StatusCheck = InstanceStatus["checks"][number];
type Outcome = { reason: StatusReason; params?: StatusCheck["params"] };

function workerOutcome({ now, startedAt, heartbeat, worker, serverVersion }: StatusFacts): Outcome {
  const justStarted = now.getTime() - startedAt.getTime() < HEARTBEAT_STALE_MS;
  const params: StatusCheck["params"] = heartbeat ? { lastSeenAt: heartbeat.at.toISOString() } : {};
  if (heartbeat && now.getTime() - heartbeat.at.getTime() <= HEARTBEAT_STALE_MS) {
    if (heartbeat.version === serverVersion) return { reason: "workerOk", params };
    // Recién actualizado, el último latido es todavía el de la versión anterior.
    if (justStarted && heartbeat.at < startedAt) return { reason: "workerStarting" };
    return { reason: "workerVersionMismatch", params: { workerVersion: heartbeat.version, serverVersion } };
  }
  if (justStarted) return { reason: "workerStarting" };
  return { reason: worker === "off" ? "workerSeparateDown" : "workerDown", params };
}

/** Valores de un campo cron (`*`, `a`, `a-b`, `…/n` y listas), o `null` si no se entiende. */
function cronField(field: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const step = match[3] === undefined ? 1 : Number(match[3]);
    const from = match[1] === undefined ? min : Number(match[1]);
    const to = match[2] !== undefined ? Number(match[2]) : match[1] !== undefined && match[3] === undefined ? from : max;
    if (step < 1 || from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

/**
 * Antigüedad a partir de la cual la última copia es demasiado vieja: el hueco más largo, en días,
 * entre dos días en los que toca, más uno de margen. Mira días y no horas: tardar en avisar es
 * mejor que avisar en falso.
 */
export function backupMaxAgeMs(cron: string): number {
  const [, , dayField = "", monthField = "", weekdayField = ""] = cron.trim().split(/\s+/);
  const days = cronField(dayField, 1, 31);
  const months = cronField(monthField, 1, 12);
  const weekdays = cronField(weekdayField, 0, 7);
  if (!days || !months || !weekdays) return DEFAULT_BACKUP_MAX_AGE_MS;
  if (weekdays.has(7)) weekdays.add(0);
  // Regla de cron: con los dos campos de día restringidos, basta con que se cumpla uno.
  const either = dayField !== "*" && weekdayField !== "*";
  let previous: number | null = null;
  let longest = 0;
  // Dos años y pico: con cualquier mes y día salen al menos dos fechas (salvo el 29 de febrero).
  for (let index = 0; index < 800; index += 1) {
    const date = new Date(Date.UTC(2026, 0, 1 + index));
    const byDay = days.has(date.getUTCDate());
    const byWeekday = weekdays.has(date.getUTCDay());
    if (!months.has(date.getUTCMonth() + 1) || !(either ? byDay || byWeekday : byDay && byWeekday)) continue;
    if (previous !== null) longest = Math.max(longest, index - previous);
    previous = index;
  }
  return longest === 0 ? DEFAULT_BACKUP_MAX_AGE_MS : (longest + 1) * DAY;
}

function backupOutcome({ now, backup: { cron, last, fileExists } }: StatusFacts): Outcome {
  if (last && !last.ok) return { reason: "backupFailed", params: { failedAt: last.at, error: last.error ?? "" } };
  if (cron === null) return { reason: "backupOff" };
  if (!last) return { reason: "backupNever" };
  if (now.getTime() - new Date(last.at).getTime() > backupMaxAgeMs(cron)) return { reason: "backupStale", params: { lastBackupAt: last.at } };
  if (fileExists === false) return { reason: "backupMissing", params: { file: last.file ?? "" } };
  return { reason: "backupOk", params: { lastBackupAt: last.at, ...(last.sizeBytes === null ? {} : { sizeBytes: last.sizeBytes }) } };
}

function diskOutcome({ disk }: StatusFacts): Outcome {
  if (!disk) return { reason: "diskUnknown" };
  const { freeBytes, totalBytes } = disk;
  const low = freeBytes < DISK_LOW_BYTES || freeBytes < totalBytes * DISK_LOW_RATIO;
  return { reason: freeBytes < DISK_CRITICAL_BYTES ? "diskCritical" : low ? "diskLow" : "diskOk", params: { freeBytes, totalBytes } };
}

function httpsOutcome({ publicUrl }: StatusFacts): Outcome {
  const { protocol, hostname } = new URL(publicUrl);
  if (protocol === "https:") return { reason: "httpsOk" };
  return { reason: ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? "httpLocal" : "httpInsecure" };
}

/** Sin cifrar es un aviso APARTE: se puede estar enviando bien y que cualquiera lo lea por el camino. */
function mailOutcomes({ mail }: StatusFacts): Outcome[] {
  if (!mail) return [{ reason: "mailUnavailable" }];
  const { sentAt, failure, insecure } = mail;
  const last: Outcome = failure
    ? { reason: "mailFailing", params: { failedAt: failure.at, code: failure.code } }
    : sentAt
      ? { reason: "mailOk", params: { sentAt } }
      : { reason: "mailUntested" };
  return insecure ? [{ reason: "mailInsecure" }, last] : [last];
}

const PUSH_REASONS = { off: "pushOff", generic: "pushGeneric", full: "pushFull" } as const;

const OUTCOMES: Record<StatusCheckId, (facts: StatusFacts) => Outcome | Outcome[]> = {
  worker: workerOutcome,
  backup: backupOutcome,
  disk: diskOutcome,
  https: httpsOutcome,
  push: ({ push }) => ({ reason: PUSH_REASONS[push] }),
  pairing: ({ pairing }) => ({ reason: pairing ? "pairingOn" : "pairingOff" }),
  ocr: ({ ocrProviders }) => (ocrProviders.length > 0 ? { reason: "ocrOn", params: { providers: ocrProviders.join(", ") } } : { reason: "ocrOff" }),
  mail: mailOutcomes,
  version: ({ serverVersion, apiRevision }) => ({ reason: "versionInstalled", params: { version: serverVersion, apiRevision } }),
};

/** Las comprobaciones, en el orden de `STATUS_CHECK_IDS` y con el nivel fijo de cada motivo. La del correo puede dar dos. */
export function statusChecks(facts: StatusFacts): StatusCheck[] {
  return STATUS_CHECK_IDS.flatMap((id) =>
    [OUTCOMES[id](facts)].flat().map(({ reason, params = {} }) => ({ id, level: STATUS_REASON_LEVELS[reason], reason, params })),
  );
}
