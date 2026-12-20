import type { ZipEntry } from "./zip";

const FLUSH_CHARS = 64 * 1024;

/**
 * Escribe UN objeto JSON en una entrada del ZIP, en flujo: cabecera con campos sueltos y, detrás,
 * colecciones (`"nombre": [ … ]`) fila a fila. En memoria solo hay un trozo de unos 64 KB. Los
 * `Date` salen como instantes ISO 8601 en UTC y las fechas civiles, como `"YYYY-MM-DD"`.
 */
export class JsonDocument {
  readonly #entry: ZipEntry;
  readonly #names = new Set<string>();
  readonly #signal: AbortSignal | undefined;
  #buffer = "{";

  constructor(entry: ZipEntry, signal?: AbortSignal) {
    this.#entry = entry;
    this.#signal = signal;
  }

  async #push(text: string): Promise<void> {
    this.#buffer += text;
    if (this.#buffer.length >= FLUSH_CHARS) await this.#flush();
  }

  async #flush(): Promise<void> {
    this.#signal?.throwIfAborted();
    const text = this.#buffer;
    this.#buffer = "";
    if (text.length > 0) await this.#entry.write(Buffer.from(text, "utf8"));
  }

  #key(name: string): string {
    if (this.#names.has(name)) throw new Error(`Campo repetido en la exportación: ${name}`);
    const prefix = this.#names.size > 0 ? ",\n" : "\n";
    this.#names.add(name);
    return `${prefix}${JSON.stringify(name)}: `;
  }

  async field(name: string, value: unknown): Promise<void> {
    await this.#push(`${this.#key(name)}${JSON.stringify(value)}`);
  }

  async collection(name: string, rows: AsyncIterable<object> | Iterable<object>): Promise<void> {
    await this.#push(`${this.#key(name)}[`);
    let first = true;
    for await (const row of rows) {
      await this.#push(`${first ? "\n" : ",\n"}${JSON.stringify(row)}`);
      first = false;
    }
    await this.#push(first ? "]" : "\n]");
  }

  async close(): Promise<void> {
    this.#buffer += "\n}\n";
    await this.#flush();
    await this.#entry.close();
  }
}
