import type { FileHandle } from "node:fs/promises";
import { once } from "node:events";
import { crc32, createDeflateRaw } from "node:zlib";

// Escritor de ZIP en flujo, sin dependencias (el catálogo no trae ninguna biblioteca de ZIP).
// Escribe en un fichero ya abierto y NUNCA tiene en memoria más que el trozo en curso y el
// índice (unos cien bytes por entrada). Formato: APPNOTE 6.3 de PKWARE, métodos 0 (sin
// comprimir) y 8 (deflate), con los registros ZIP64 del índice cuando hacen falta (más de
// 65 535 entradas o más de 4 GiB en total). Una sola entrada no puede pasar de 4 GiB.

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
/** Nombres en UTF-8 (bit 11). Aquí son siempre ASCII, pero así no queda a interpretación. */
const FLAGS = 0x0800;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
/** «Hecho en Unix», para que el modo del fichero (0600) signifique algo al extraer. */
const MADE_BY_UNIX = 3 << 8;
const EXTERNAL_ATTRIBUTES = (0o100600 << 16) >>> 0;

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

/**
 * Nombres de entrada admitidos: segmentos de letras minúsculas, cifras, `_`, `-` y puntos
 * interiores, separados por `/`. Deja fuera las rutas absolutas, `..`, las barras invertidas,
 * las unidades de Windows y los caracteres de control: ningún extractor puede escribir fuera
 * de su carpeta. Los nombres los compone el servidor; el que puso un usuario va en el JSON.
 */
const ENTRY_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*(\/[a-z0-9_-]+(\.[a-z0-9_-]+)*)*$/;

function assertEntryName(name: string): void {
  if (name.length > 200 || !ENTRY_NAME.test(name)) throw new ZipError(`Nombre de entrada de ZIP no válido (${name.length} caracteres)`);
}

/** Fecha y hora de MS-DOS, en UTC (el formato no guarda la zona). */
function dosDateTime(at: Date): { date: number; time: number } {
  const year = Math.min(Math.max(at.getUTCFullYear(), 1980), 2107);
  return {
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
  };
}

interface EntryRecord {
  name: Buffer;
  method: 0 | 8;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export interface ZipEntry {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export class ZipWriter {
  readonly #file: FileHandle;
  readonly #stamp: { date: number; time: number };
  readonly #entries: EntryRecord[] = [];
  readonly #names = new Set<string>();
  #offset = 0;
  #open = false;

  constructor(file: FileHandle, at: Date) {
    this.#file = file;
    this.#stamp = dosDateTime(at);
  }

  async #append(chunk: Uint8Array): Promise<void> {
    // `write` puede escribir menos de lo pedido.
    let done = 0;
    while (done < chunk.byteLength) {
      const { bytesWritten } = await this.#file.write(chunk, done, chunk.byteLength - done, this.#offset);
      done += bytesWritten;
      this.#offset += bytesWritten;
    }
  }

  /** Abre una entrada. Solo puede haber una abierta: el ZIP se escribe de principio a fin. */
  async entry(name: string, options: { compress: boolean }): Promise<ZipEntry> {
    assertEntryName(name);
    if (this.#open) throw new ZipError("Ya hay una entrada abierta");
    if (this.#names.has(name)) throw new ZipError("Entrada de ZIP repetida");
    this.#names.add(name);
    this.#open = true;

    const record: EntryRecord = { name: Buffer.from(name, "utf8"), method: options.compress ? 8 : 0, crc: 0, compressedSize: 0, size: 0, offset: this.#offset };
    // Cabecera local con huecos: el CRC y los tamaños se rellenan al cerrar la entrada.
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(VERSION_DEFAULT, 4);
    header.writeUInt16LE(FLAGS, 6);
    header.writeUInt16LE(record.method, 8);
    header.writeUInt16LE(this.#stamp.time, 10);
    header.writeUInt16LE(this.#stamp.date, 12);
    header.writeUInt16LE(record.name.length, 26);
    await this.#append(Buffer.concat([header, record.name]));

    const output = async (chunk: Uint8Array) => {
      record.compressedSize += chunk.byteLength;
      await this.#append(chunk);
    };
    const deflate = options.compress ? createDeflateRaw() : null;
    const pending: Buffer[] = [];
    deflate?.on("data", (chunk: Buffer) => pending.push(chunk));
    // El fallo llega por el `write` o el `close` que lo provoca; sin oyente, tumbaría el proceso.
    deflate?.on("error", () => undefined);
    const drain = async () => {
      for (const chunk of pending.splice(0)) await output(chunk);
    };

    return {
      write: async (chunk) => {
        record.crc = crc32(chunk, record.crc);
        record.size += chunk.byteLength;
        if (record.size > MAX_UINT32) throw new ZipError("Una entrada del ZIP supera los 4 GiB");
        if (!deflate) return output(chunk);
        await new Promise<void>((resolve, reject) => deflate.write(chunk, (error) => (error ? reject(error) : resolve())));
        await drain();
      },
      close: async () => {
        if (deflate) {
          const ended = once(deflate, "end");
          deflate.end();
          await ended;
          await drain();
        }
        if (record.compressedSize > MAX_UINT32) throw new ZipError("Una entrada del ZIP supera los 4 GiB");
        const sizes = Buffer.alloc(12);
        sizes.writeUInt32LE(record.crc, 0);
        sizes.writeUInt32LE(record.compressedSize, 4);
        sizes.writeUInt32LE(record.size, 8);
        await this.#file.write(sizes, 0, sizes.length, record.offset + 14);
        this.#entries.push(record);
        this.#open = false;
      },
    };
  }

  /** Escribe el índice y devuelve el tamaño total. Sin esta llamada el fichero no es un ZIP. */
  async finish(): Promise<number> {
    if (this.#open) throw new ZipError("Queda una entrada abierta");
    const start = this.#offset;
    for (const entry of this.#entries) {
      // Solo el desplazamiento puede pasar de 4 GiB (los tamaños están acotados arriba).
      const far = entry.offset >= MAX_UINT32;
      const extra = Buffer.alloc(far ? 12 : 0);
      if (far) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(8, 2);
        extra.writeBigUInt64LE(BigInt(entry.offset), 4);
      }
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 4);
      header.writeUInt16LE(far ? VERSION_ZIP64 : VERSION_DEFAULT, 6);
      header.writeUInt16LE(FLAGS, 8);
      header.writeUInt16LE(entry.method, 10);
      header.writeUInt16LE(this.#stamp.time, 12);
      header.writeUInt16LE(this.#stamp.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(extra.length, 30);
      header.writeUInt32LE(EXTERNAL_ATTRIBUTES, 38);
      header.writeUInt32LE(far ? MAX_UINT32 : entry.offset, 42);
      await this.#append(Buffer.concat([header, entry.name, extra]));
    }
    const size = this.#offset - start;
    const count = this.#entries.length;
    if (count >= MAX_UINT16 || start >= MAX_UINT32 || size >= MAX_UINT32) {
      const end64 = this.#offset;
      const record = Buffer.alloc(76);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 12);
      record.writeUInt16LE(VERSION_ZIP64, 14);
      record.writeBigUInt64LE(BigInt(count), 24);
      record.writeBigUInt64LE(BigInt(count), 32);
      record.writeBigUInt64LE(BigInt(size), 40);
      record.writeBigUInt64LE(BigInt(start), 48);
      // Localizador del registro anterior.
      record.writeUInt32LE(0x07064b50, 56);
      record.writeBigUInt64LE(BigInt(end64), 64);
      record.writeUInt32LE(1, 72);
      await this.#append(record);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(count, MAX_UINT16), 8);
    end.writeUInt16LE(Math.min(count, MAX_UINT16), 10);
    end.writeUInt32LE(Math.min(size, MAX_UINT32), 12);
    end.writeUInt32LE(Math.min(start, MAX_UINT32), 16);
    await this.#append(end);
    return this.#offset;
  }
}
