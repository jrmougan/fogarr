import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { parseBackupFileName, type BackupKind } from "./format";

/** Una copia terminada de la carpeta. Sin ruta: hacia fuera solo sale el nombre del fichero. */
export interface BackupFile {
  file: string;
  kind: BackupKind;
  version: string;
  createdAt: Date;
  sizeBytes: number;
  includesAttachments: boolean;
}

export interface BackupDirectoryContent {
  /** Copias terminadas, la más reciente primero. */
  backups: BackupFile[];
  /** Todo lo que ocupan los ficheros de la carpeta, también una copia a medias. */
  totalBytes: number;
}

/** `AAAAMMDD-HHMMSS` (UTC) como instante; `null` si no es una fecha. */
function stampToDate(stamp: string): Date | null {
  const [, year, month, day, hour, minute, second] = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp) ?? [];
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Lo que hay en la carpeta de copias. Una carpeta que no existe está vacía; cualquier otro error al
 * leerla se lanza. No sigue enlaces simbólicos ni entra en subcarpetas.
 */
export async function readBackupDirectory(directory: string): Promise<BackupDirectoryContent> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { backups: [], totalBytes: 0 };
    throw error;
  }
  const content: BackupDirectoryContent = { backups: [], totalBytes: 0 };
  for (const file of names) {
    // La rotación puede borrar un fichero mientras se lee la carpeta.
    const info = await lstat(path.join(directory, file)).catch(() => null);
    if (!info?.isFile()) continue;
    content.totalBytes += info.size;
    const parsed = parseBackupFileName(file);
    const createdAt = parsed && stampToDate(parsed.stamp);
    if (!parsed || !createdAt) continue;
    content.backups.push({ file, kind: parsed.kind, version: parsed.version, createdAt, sizeBytes: info.size, includesAttachments: parsed.extension === "tar" });
  }
  content.backups.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.file.localeCompare(a.file));
  return content;
}
