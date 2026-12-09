import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import {
  BACKUP_TRAILER,
  encodeBackupHeader,
  libpqEnv,
  parseBackupHeader,
  PARTIAL_SUFFIX,
  type BackupHeader,
} from "./format";

/** Esquema de pg-boss: estado transitorio de la cola, que no entra en las copias. */
const EXCLUDED_SCHEMA = "pgboss";

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

/** Carpeta de copias: solo la lee el usuario del servidor (700), exista o no de antes. */
export async function ensureBackupDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

export interface ToolResult {
  code: number | null;
  /** Final de la salida de errores de la herramienta (recortado). */
  stderr: string;
}

/** Recoge el final de `stderr` de una herramienta, para explicar un fallo sin volcarlo entero. */
function tailOf(stream: NodeJS.ReadableStream, limit = 2000): () => string {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    text = (text + chunk).slice(-limit);
  });
  return () => text.trim();
}

export interface DumpOptions {
  /** Carpeta de destino (se crea con modo 700). */
  directory: string;
  /** Nombre final del fichero (`*.sql.gz`). */
  fileName: string;
  header: BackupHeader;
  /** URL de PostgreSQL. Viaja al proceso hijo SOLO como variables de entorno de libpq. */
  databaseUrl: string;
  signal?: AbortSignal | undefined;
  /** Ejecutable de `pg_dump`. Por defecto, el de la imagen (`PATH`). Las pruebas pasan uno de mentira. */
  pgDump?: string | undefined;
}

/**
 * Volcado SQL comprimido de la base de datos con `pg_dump`.
 *
 * - La conexión va por variables de entorno de libpq, NUNCA en los argumentos: la contraseña
 *   no aparece en la lista de procesos ni en un mensaje de error.
 * - Se escribe en `<nombre>.partial` y solo al terminar bien (salida 0 de `pg_dump`, todo
 *   escrito y sincronizado a disco) se renombra al nombre final: una copia fallida o
 *   interrumpida nunca deja un fichero con nombre válido.
 * - Fichero 600 en carpeta 700.
 * - Primera línea, la cabecera con la versión y las migraciones; última, la marca de fin.
 */
export async function dumpDatabase(options: DumpOptions): Promise<{ path: string; sizeBytes: number }> {
  await ensureBackupDirectory(options.directory);
  const target = path.join(options.directory, options.fileName);
  const partial = `${target}${PARTIAL_SUFFIX}`;
  const child = spawn(options.pgDump ?? "pg_dump", ["--no-owner", "--no-privileges", `--exclude-schema=${EXCLUDED_SCHEMA}`], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...libpqEnv(options.databaseUrl) },
    signal: options.signal,
  });
  const stderr = tailOf(child.stderr);
  const finished = new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        new BackupError(
          error.code === "ENOENT"
            ? "no se encuentra pg_dump (la imagen de fogarr lo incluye; fuera de ella hace falta el cliente de PostgreSQL)"
            : error.name === "AbortError"
              ? "la copia se ha interrumpido"
              : error.message,
        ),
      ),
    );
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new BackupError(`pg_dump terminó con código ${code}${stderr() ? `: ${stderr()}` : ""}`)),
    );
  });
  finished.catch(() => {});

  const gzip = createGzip();
  const written = pipeline(gzip, createWriteStream(partial, { mode: 0o600 }));
  written.catch(() => {});
  gzip.write(encodeBackupHeader(options.header));
  child.stdout.pipe(gzip, { end: false });
  const drained = new Promise<void>((resolve) => child.stdout.once("close", () => resolve()));

  try {
    // Si la escritura falla antes (disco lleno), no se espera a un `pg_dump` bloqueado en la tubería.
    await Promise.race([
      Promise.all([finished, drained]),
      written.then(() => {
        throw new BackupError("la escritura de la copia se ha cerrado antes de tiempo");
      }),
    ]);
    // La marca de fin solo se añade si `pg_dump` terminó bien y se leyó toda su salida.
    gzip.end(`\n${BACKUP_TRAILER}\n`);
    await written;
    const handle = await open(partial, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(partial, 0o600);
    await rename(partial, target);
  } catch (error) {
    child.kill("SIGKILL");
    gzip.destroy();
    await written.catch(() => {});
    await rm(partial, { force: true });
    if (error instanceof BackupError) throw error;
    throw new BackupError(`no se ha podido escribir la copia (${error instanceof Error ? error.message : error})`);
  }
  return { path: target, sizeBytes: (await stat(target)).size };
}

/** Lee el volcado ENTERO: descomprime (CRC de gzip), exige la cabecera y la marca de fin. */
export async function verifyDump(file: string): Promise<BackupHeader> {
  let first: string | undefined;
  let last = "";
  try {
    const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      first ??= line;
      if (line !== "") last = line;
    }
  } catch (error) {
    throw new BackupError(`la copia está corrupta o no es un volcado comprimido (${error instanceof Error ? error.message : error})`);
  }
  const header = first === undefined ? null : parseBackupHeader(first);
  if (!header) throw new BackupError("el fichero no es una copia hecha por fogarr (falta la cabecera)");
  if (last !== BACKUP_TRAILER) throw new BackupError("la copia está incompleta (falta la marca de fin): no se restaura un volcado truncado");
  return header;
}

/** Ejecuta una herramienta del sistema y espera a que termine. */
export function runTool(command: string, args: readonly string[], options: { signal?: AbortSignal | undefined } = {}): Promise<ToolResult & { stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"], signal: options.signal });
    const stderr = tailOf(child.stderr);
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(new BackupError(error.code === "ENOENT" ? `no se encuentra ${command}` : error.message)),
    );
    child.once("close", (code) => resolve({ code, stderr: stderr(), stdout }));
  });
}

/** Borra restos de copias interrumpidas (`*.partial` y carpetas de trabajo) de más de una hora. */
export async function removeStalePartials(directory: string, now: Date, olderThanMs = 60 * 60_000): Promise<number> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith(PARTIAL_SUFFIX) && !name.startsWith(".work-")) continue;
    const file = path.join(directory, name);
    try {
      if (now.getTime() - (await stat(file)).mtimeMs < olderThanMs) continue;
      await rm(file, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Otro proceso lo ha borrado entre tanto.
    }
  }
  return removed;
}
