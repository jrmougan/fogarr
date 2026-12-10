// Fase 6: imágenes de tickets (apartado 6). ESTA VERSIÓN SOLO ANALIZA: comprueba la ruta,
// la existencia, el tipo por bytes mágicos, el tamaño y el sha256 de cada fichero
// referenciado, y cuenta los huérfanos. La copia al servicio de adjuntos está pendiente:
// una importación real con `--uploads` termina con el código 4 («ficheros incompletos»).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { AnomalyLog } from "./anomalies";
import type { PlanInfo } from "./plan";
import type { Anomaly } from "./types";

export interface FileAnalysis {
  referenced: number;
  /** Ficheros distintos referenciados que existen y son una imagen admitida. */
  found: number;
  missing: number;
  invalidUrl: number;
  unsupportedType: number;
  orphans: number;
  bytesReferenced: number;
  bytesOrphans: number;
  migrated: number;
  files: Array<{ name: string; type: string; bytes: number; sha256: string; expenses: number }>;
  anomalies: Anomaly[];
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/** Caracteres hexadecimales del sha256 que lleva el identificador de un adjunto migrado (160 bits). */
const ATTACHMENT_HASH_CHARS = 40;

/**
 * Identificador determinista del adjunto de un ticket migrado (3.1): `kb_` + los 40 primeros
 * caracteres hexadecimales de `sha256("<householdId>/<nombre de fichero>")`, 43 caracteres sea
 * cual sea la longitud del nombre o del hogar. Cabe en los 64 que admite el contrato
 * (`attachmentId`, `replacesAttachmentId`) y relanzar la importación da la misma clave. Va por
 * hogar porque un mismo fichero compartido por gastos de hogares distintos son adjuntos distintos (6).
 */
export function receiptAttachmentId(fileName: string, householdId: string): string {
  return `kb_${createHash("sha256").update(`${householdId}/${fileName}`).digest("hex").slice(0, ATTACHMENT_HASH_CHARS)}`;
}

/** Tipo por bytes mágicos: solo JPEG, PNG y WebP (apartado 6, paso 3). */
export function sniffImage(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)) return "image/png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** Nombre del fichero si `receiptUrl` es `/uploads/<nombre>` sin separadores; si no, `null` (A-RECEIPT-URL). */
export function receiptFileName(url: string): string | null {
  if (!url.startsWith("/uploads/")) return null;
  const name = url.slice("/uploads/".length);
  if (name === "" || !SAFE_NAME.test(name) || name === "." || name === ".." || basename(name) !== name) return null;
  return name;
}

export function analyzeReceipts(receipts: PlanInfo["receipts"], uploadsDir: string | null): FileAnalysis {
  const log = new AnomalyLog();
  const result: FileAnalysis = { referenced: receipts.length, found: 0, missing: 0, invalidUrl: 0, unsupportedType: 0, orphans: 0, bytesReferenced: 0, bytesOrphans: 0, migrated: 0, files: [], anomalies: [] };
  const byName = new Map<string, number>();
  for (const receipt of receipts) {
    const name = receiptFileName(receipt.receiptUrl);
    if (name === null) {
      log.add("A-RECEIPT-URL", receipt.expenseId, { household: receipt.householdId });
      result.invalidUrl += 1;
      continue;
    }
    byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  if (uploadsDir === null) {
    result.anomalies = log.list();
    return result;
  }
  for (const receipt of receipts) {
    const name = receiptFileName(receipt.receiptUrl);
    if (name === null) continue;
    const path = join(uploadsDir, name);
    let exists = false;
    try {
      exists = statSync(path).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      log.add("A-RECEIPT-MISSING", receipt.expenseId, { household: receipt.householdId, file: name });
      result.missing += 1;
    }
  }
  for (const [name, expenses] of byName) {
    const path = join(uploadsDir, name);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      continue;
    }
    const type = sniffImage(bytes);
    if (type === null) {
      log.add("A-RECEIPT-TYPE", name, { file: name });
      result.unsupportedType += 1;
      continue;
    }
    result.found += 1;
    result.bytesReferenced += bytes.length;
    result.files.push({ name, type, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), expenses });
  }
  try {
    for (const entry of readdirSync(uploadsDir, { withFileTypes: true })) {
      if (!entry.isFile() || byName.has(entry.name)) continue;
      result.orphans += 1;
      result.bytesOrphans += statSync(join(uploadsDir, entry.name)).size;
    }
  } catch {
    // Sin permiso de lectura sobre el directorio: los huérfanos quedan sin contar.
  }
  result.anomalies = log.list();
  return result;
}
