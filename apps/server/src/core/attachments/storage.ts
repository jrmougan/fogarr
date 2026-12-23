import { randomBytes } from "node:crypto";
import { openAsBlob } from "node:fs";
import { chmod, copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Almacén de ficheros de los adjuntos (03-tenancy-y-seguridad.md, apartado 7.1). v1 solo
 * implementa el disco local; la interfaz deja preparado un controlador S3.
 *
 * Una CLAVE es siempre `<householdId>/<aaaa>/<mm>/<attachmentId>[.thumb].<ext>`: la compone
 * el servidor con identificadores suyos. El nombre que dijo el cliente NUNCA forma parte de
 * una clave.
 */
export interface StorageDriver {
  /** Mueve a su sitio definitivo un fichero ya escrito en el área temporal del almacén. */
  put(key: string, temporaryPath: string): Promise<void>;
  /** El fichero como `Blob` respaldado por el almacén: no se carga en memoria. `null` si no existe. */
  get(key: string, mimeType: string): Promise<Blob | null>;
  /** Tamaño en bytes, o `null` si no existe. */
  stat(key: string): Promise<{ sizeBytes: number } | null>;
  /** Borra el fichero. Borrar uno que no existe no es un error. */
  delete(key: string): Promise<void>;
  /** Borra TODO lo de un hogar que ya no existe. Repetirlo no es un error. */
  deleteHousehold(householdId: string): Promise<void>;
  /** Copia un fichero del almacén a otra clave. */
  copy(fromKey: string, toKey: string): Promise<void>;
  /** Ruta nueva y única en el área temporal del almacén, donde escribir antes de `put`. */
  temporaryPath(): Promise<string>;
  /** Borra un fichero del área temporal (el resto de una subida que no llegó a guardarse). */
  discard(temporaryPath: string): Promise<void>;
  /**
   * Borra los ficheros del área temporal más antiguos que `olderThanMs` y devuelve cuántos.
   * Opcional: un almacén sin área temporal propia no lo implementa.
   */
  sweepTemporary?(now: Date, olderThanMs: number): Promise<number>;
}

/**
 * Forma exacta de una clave. Todo lo que no encaje se rechaza antes de tocar el disco. El
 * guion bajo se admite porque lo llevan los identificadores que la importación de killbill
 * da a los hogares personales (`p_<userId>`) y a los tickets (`kb_<hash>`), 07 §3.1; no
 * separa rutas ni forma `..`.
 */
const KEY_PATTERN = /^[a-z0-9_]{8,64}\/\d{4}\/(0[1-9]|1[0-2])\/[a-z0-9_]{8,64}(\.thumb)?\.(webp|pdf)$/;

/** El hogar de una clave. Sin puntos ni barras: no puede ser `.tmp` ni salir de la raíz. */
const HOUSEHOLD_PATTERN = /^[a-z0-9_]{8,64}$/;

export class StorageKeyError extends Error {
  constructor(key: string) {
    // La clave no se incluye entera: puede venir de datos manipulados.
    super(`Clave de almacenamiento no válida (${key.length} caracteres)`);
    this.name = "StorageKeyError";
  }
}

/** Clave del fichero de un adjunto y de su miniatura. `ext` sale del tipo detectado, nunca del cliente. */
export function storageKeyFor(householdId: string, attachmentId: string, ext: "webp" | "pdf", at: Date): string {
  const year = String(at.getUTCFullYear()).padStart(4, "0");
  const month = String(at.getUTCMonth() + 1).padStart(2, "0");
  return assertStorageKey(`${householdId}/${year}/${month}/${attachmentId}.${ext}`);
}

/** La miniatura vive junto al original: `<attachmentId>.thumb.webp`. */
export function thumbKeyOf(storageKey: string): string {
  return assertStorageKey(storageKey.replace(/\.(webp|pdf)$/, ".thumb.webp"));
}

export function assertStorageKey(key: string): string {
  if (!KEY_PATTERN.test(key)) throw new StorageKeyError(key);
  return key;
}

const TEMPORARY_DIRECTORY = ".tmp";

/**
 * Disco local: `${FOGARR_DATA_DIR}/attachments/<clave>`. Las subidas se escriben primero en
 * `attachments/.tmp/` (mismo sistema de ficheros) y se colocan con un `rename`, que es
 * atómico: un lector nunca ve un fichero a medias y una subida interrumpida no deja nada
 * fuera de `.tmp`.
 */
export class LocalStorage implements StorageDriver {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = path.resolve(dataDir, "attachments");
  }

  /**
   * Ruta absoluta de una clave. Además de exigir su forma exacta, comprueba que la ruta
   * resuelta queda DENTRO de la raíz (03-tenancy-y-seguridad.md, apartado 7.6).
   */
  resolve(key: string): string {
    const resolved = path.resolve(this.root, assertStorageKey(key));
    if (!resolved.startsWith(`${this.root}${path.sep}`)) throw new StorageKeyError(key);
    return resolved;
  }

  async put(key: string, temporaryPath: string): Promise<void> {
    const target = this.resolve(key);
    this.assertTemporary(temporaryPath);
    // Solo el usuario del servidor lee los adjuntos: carpetas 700 y ficheros 600, los escriba
    // quien los escriba (`sharp` crea los suyos con los permisos por defecto del proceso).
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, target);
  }

  async get(key: string, mimeType: string): Promise<Blob | null> {
    try {
      return await openAsBlob(this.resolve(key), { type: mimeType });
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async stat(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      const info = await stat(this.resolve(key));
      return info.isFile() ? { sizeBytes: info.size } : null;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async deleteHousehold(householdId: string): Promise<void> {
    if (!HOUSEHOLD_PATTERN.test(householdId)) throw new StorageKeyError(householdId);
    // `rm` no sigue enlaces simbólicos: si la carpeta o algo de dentro lo es, quita el enlace.
    await rm(path.join(this.root, householdId), { recursive: true, force: true, maxRetries: 3 });
  }

  async copy(fromKey: string, toKey: string): Promise<void> {
    const temporary = await this.temporaryPath();
    try {
      await copyFile(this.resolve(fromKey), temporary);
      await this.put(toKey, temporary);
    } finally {
      await this.discard(temporary);
    }
  }

  async temporaryPath(): Promise<string> {
    const directory = path.join(this.root, TEMPORARY_DIRECTORY);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return path.join(directory, randomBytes(16).toString("hex"));
  }

  async discard(temporaryPath: string): Promise<void> {
    this.assertTemporary(temporaryPath);
    await rm(temporaryPath, { force: true });
  }

  /** Ficheros del área temporal más antiguos que `olderThanMs` (restos de un proceso que murió a media subida). */
  async sweepTemporary(now: Date, olderThanMs: number): Promise<number> {
    const directory = path.join(this.root, TEMPORARY_DIRECTORY);
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (isMissing(error)) return 0;
      throw error;
    }
    let removed = 0;
    for (const name of names) {
      const file = path.join(directory, name);
      try {
        const info = await stat(file);
        if (now.getTime() - info.mtimeMs < olderThanMs) continue;
        await rm(file, { force: true });
        removed += 1;
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return removed;
  }

  private assertTemporary(temporaryPath: string): void {
    const directory = path.join(this.root, TEMPORARY_DIRECTORY);
    if (path.dirname(path.resolve(temporaryPath)) !== directory) throw new StorageKeyError(temporaryPath);
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
