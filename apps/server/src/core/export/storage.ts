import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat, statfs, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

// Ficheros de las exportaciones: `${FOGARR_DATA_DIR}/exports/<householdId>/<exportId>.zip`, y
// `exports/.tmp/` mientras se escriben. Van aparte de los adjuntos: caducan, no entran en
// las copias y nunca los sirve la ruta de adjuntos. Carpetas 700 y ficheros 600.

/** El guion bajo lo llevan los identificadores que da la importación de killbill (`p_<userId>`). */
const KEY_PATTERN = /^[a-z0-9_]{8,64}\/[a-z0-9_]{8,64}\.zip$/;
/** Un hogar, sin puntos ni barras: no puede ser `.tmp` ni salir de la raíz. */
const HOUSEHOLD_PATTERN = /^[a-z0-9_]{8,64}$/;
const TEMPORARY_DIRECTORY = ".tmp";

const isMissing = (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

export function exportKey(householdId: string, exportId: string): string {
  return `${householdId}/${exportId}.zip`;
}

/**
 * Un fichero del disco como `File`, que es lo que pide el contrato. No se usa `openAsBlob`: en
 * Node 24 da el tamaño módulo 2³², y un ZIP de más de 4 GiB llegaría cortado.
 */
class DiskFile extends File {
  readonly #path: string;
  readonly #size: number;

  constructor(target: string, size: number, name: string, type: string) {
    super([], name, { type });
    this.#path = target;
    this.#size = size;
  }

  override get size(): number {
    return this.#size;
  }

  override stream(): ReturnType<File["stream"]> {
    return Readable.toWeb(createReadStream(this.#path)) as ReturnType<File["stream"]>;
  }
}

export class ExportStorage {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = path.resolve(dataDir, "exports");
  }

  #resolve(key: string): string {
    const resolved = path.resolve(this.root, key);
    if (!KEY_PATTERN.test(key) || !resolved.startsWith(`${this.root}${path.sep}`)) throw new Error("Clave de exportación no válida");
    return resolved;
  }

  /** Abre el fichero temporal de un intento. Cada intento tiene el suyo: dos nunca escriben en el mismo. */
  async createTemporary(exportId: string, attempt: number): Promise<{ path: string; file: FileHandle }> {
    const directory = path.join(this.root, TEMPORARY_DIRECTORY);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = path.join(directory, `${path.basename(exportId)}.${attempt}`);
    return { path: target, file: await open(target, "w", 0o600) };
  }

  /** Bytes libres para el proceso en el disco de las exportaciones. */
  async freeBytes(): Promise<number> {
    const info = await statfs(this.root);
    return info.bavail * info.bsize;
  }

  /** Coloca en su sitio un fichero ya cerrado. `rename` es atómico: nadie ve un ZIP a medias. */
  async put(key: string, temporaryPath: string): Promise<void> {
    const target = this.#resolve(key);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await rename(temporaryPath, target);
  }

  /** El fichero, que se lee del disco según se envía, o `null` si no está. */
  async get(key: string, name: string, mimeType: string): Promise<File | null> {
    const target = this.#resolve(key);
    try {
      return new DiskFile(target, (await stat(target)).size, name, mimeType);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.#resolve(key), { force: true });
  }

  /** Borra todas las exportaciones de un hogar que ya no existe. `rm` no sigue enlaces simbólicos: quita el enlace. */
  async deleteHousehold(householdId: string): Promise<void> {
    if (!HOUSEHOLD_PATTERN.test(householdId)) throw new Error("Hogar no válido");
    await rm(path.join(this.root, householdId), { recursive: true, force: true, maxRetries: 3 });
  }

  async discard(temporaryPath: string): Promise<void> {
    await rm(temporaryPath, { force: true });
  }

  /**
   * Borra los restos: temporales y ZIP sin dueño (`isLive` dice que no) más antiguos que
   * `olderThanMs`. Un ZIP pierde a su dueño al borrarse el hogar (la fila cae en cascada) o si el
   * proceso murió entre colocar el fichero y confirmar la transacción.
   */
  async sweep(now: Date, olderThanMs: number, isLive: (key: string) => boolean): Promise<number> {
    let removed = 0;
    const list = async (directory: string) => {
      try {
        return await readdir(directory);
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    };
    for (const directory of await list(this.root)) {
      for (const name of await list(path.join(this.root, directory))) {
        if (directory !== TEMPORARY_DIRECTORY && isLive(`${directory}/${name}`)) continue;
        const file = path.join(this.root, directory, name);
        try {
          if (now.getTime() - (await stat(file)).mtimeMs < olderThanMs) continue;
          await rm(file, { force: true });
          removed += 1;
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
    }
    return removed;
  }
}
