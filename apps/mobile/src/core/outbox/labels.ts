// Textos de «Pendientes» para cada escritura: qué es y por qué no ha salido. Puro: devuelve
// claves i18n (`core.outbox.*`, `errors.*`) y sus parámetros; la pantalla las traduce.
import type { OutboxEntry } from "@/core/db";
import { UPLOAD_PROCEDURE } from "./queue";

export interface MessageRef {
  key: string;
  values?: Record<string, string | number>;
}

const PURPOSE_KEYS: Record<string, string> = { "core.profileImage": "core.outbox.purposeProfileImage" };

const LOCAL_ERROR_KEYS: Record<string, string> = {
  NETWORK: "core.outbox.errorNetwork",
  IDEMPOTENCY_KEY_REUSED: "core.outbox.errorKeyReused",
  IDEMPOTENCY_IN_PROGRESS: "core.outbox.errorInProgress",
  LOCAL_FILE_MISSING: "core.outbox.errorFileMissing",
  UNKNOWN_PURPOSE: "core.outbox.errorUnknownPurpose",
  REFRESH_UNAVAILABLE: "core.outbox.errorRefresh",
  UNKNOWN: "core.outbox.errorUnknown",
};

/**
 * Qué es la escritura: lo que dijo quien la encoló («Añadir «Leche»»), o si no, por su destino
 * o su procedimiento («Imagen de perfil», «Subir una foto», «Cambio»).
 */
export function entryLabel(entry: Pick<OutboxEntry, "procedure" | "purpose" | "display">): MessageRef {
  if (entry.display) return entry.display.values ? { key: entry.display.key, values: entry.display.values } : { key: entry.display.key };
  const purpose = entry.purpose ? PURPOSE_KEYS[entry.purpose] : undefined;
  if (purpose) return { key: purpose };
  return { key: entry.procedure === UPLOAD_PROCEDURE ? "core.outbox.kindUpload" : "core.outbox.kindOther" };
}

/**
 * Motivo del último fallo, o `null` si no lo hubo. Los códigos de la API con texto propio del
 * módulo del procedimiento o del destino (`expenses.errors.<CODE>` para `expenses.expenses.create`) o del
 * núcleo (`errors.<CODE>`) se enseñan con ese texto; los demás, con el código.
 */
export function failureReason(entry: Pick<OutboxEntry, "lastErrorCode"> & Partial<Pick<OutboxEntry, "procedure" | "purpose">>, knownErrorKey: (key: string) => boolean): MessageRef | null {
  const code = entry.lastErrorCode;
  if (!code) return null;
  const local = LOCAL_ERROR_KEYS[code];
  if (local) return { key: local };
  // Una subida con destino de un módulo (`expenses.receipt`) falla, si no es la subida, en el
  // paso del módulo: su texto es el del módulo.
  const moduleId = (entry.purpose ?? entry.procedure)?.split(".")[0];
  if (moduleId && moduleId !== "core" && knownErrorKey(`${moduleId}.errors.${code}`)) return { key: `${moduleId}.errors.${code}` };
  if (knownErrorKey(`errors.${code}`)) return { key: `errors.${code}` };
  return { key: "core.outbox.errorCode", values: { code } };
}
