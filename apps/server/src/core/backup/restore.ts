import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createGunzip } from "node:zlib";
import { BackupError, runTool, verifyDump } from "./dump";
import { ARCHIVE_ATTACHMENTS_DIR, ARCHIVE_DUMP_NAME, backupStamp, libpqEnv, type BackupHeader } from "./format";

export interface OpenedBackup {
  header: BackupHeader;
  /** Ruta del volcado `*.sql.gz` ya verificado (dentro de `workDir` si la copia era un `.tar`). */
  dumpPath: string;
  /** Carpeta `attachments` extraída del `.tar`, o `null` si la copia no lleva adjuntos. */
  attachmentsPath: string | null;
  /** Carpeta de trabajo que hay que borrar al terminar (`close`), o `null`. */
  close(): Promise<void>;
}

/** Entradas admitidas en un `.tar` de fogarr: el volcado y lo que cuelga de `attachments/`. */
function isSafeEntry(entry: string): boolean {
  if (entry === ARCHIVE_DUMP_NAME || entry === `${ARCHIVE_ATTACHMENTS_DIR}/` || entry === ARCHIVE_ATTACHMENTS_DIR) return true;
  if (!entry.startsWith(`${ARCHIVE_ATTACHMENTS_DIR}/`)) return false;
  return !entry.split("/").some((segment) => segment === ".." || segment === ".");
}

/**
 * Abre y VERIFICA una copia sin tocar nada: descomprime el volcado entero (una copia corrupta
 * o truncada falla aquí), lee su cabecera y, si es un `.tar`, lo extrae a una carpeta de
 * trabajo dentro de `dataDir` (mismo sistema de ficheros que los adjuntos) tras comprobar que
 * solo contiene el volcado y la carpeta `attachments/`.
 */
export async function openBackup(file: string, options: { dataDir: string; tar?: string | undefined }): Promise<OpenedBackup> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new BackupError(`no existe el fichero ${file}`);
  if (file.endsWith(".sql.gz")) {
    return { header: await verifyDump(file), dumpPath: file, attachmentsPath: null, close: async () => {} };
  }
  if (!file.endsWith(".tar")) throw new BackupError("se espera una copia de fogarr: un fichero .sql.gz o .tar");

  const tar = options.tar ?? "tar";
  const listing = await runTool(tar, ["-tf", file]);
  if (listing.code !== 0) throw new BackupError(`la copia está corrupta o no es un fichero tar (${listing.stderr || `tar terminó con código ${listing.code}`})`);
  const entries = listing.stdout.split("\n").filter((line) => line.length > 0);
  const unsafe = entries.find((entry) => !isSafeEntry(entry));
  if (unsafe !== undefined) throw new BackupError("el fichero tar contiene entradas que no son de una copia de fogarr: no se extrae");
  if (!entries.includes(ARCHIVE_DUMP_NAME)) throw new BackupError(`el fichero tar no contiene ${ARCHIVE_DUMP_NAME}: no es una copia de fogarr`);

  const workDir = path.join(path.resolve(options.dataDir), `.restore-${randomBytes(8).toString("hex")}`);
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const close = () => rm(workDir, { recursive: true, force: true });
  try {
    const extracted = await runTool(tar, ["-xf", file, "-C", workDir]);
    if (extracted.code !== 0) throw new BackupError(`no se ha podido extraer la copia (${extracted.stderr || `tar terminó con código ${extracted.code}`})`);
    // Solo ficheros y carpetas corrientes: un enlace simbólico dentro de la copia podría apuntar fuera.
    for (const entry of await readdir(workDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() && !entry.isDirectory()) throw new BackupError("la copia contiene enlaces o ficheros especiales: no se restaura");
    }
    const dumpPath = path.join(workDir, ARCHIVE_DUMP_NAME);
    const header = await verifyDump(dumpPath);
    const attachmentsPath = path.join(workDir, ARCHIVE_ATTACHMENTS_DIR);
    const hasAttachments = await stat(attachmentsPath).then((entry) => entry.isDirectory(), () => false);
    return { header, dumpPath, attachmentsPath: hasAttachments ? attachmentsPath : null, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Tras cargar el volcado, en su misma transacción. Las revisiones de sincronización vuelven a
 * las de la copia, y un dispositivo con un cursor posterior creería estar al día (RF-NUC-161):
 * se salta por encima de cualquier cursor ya entregado y se sube el suelo del registro, así que
 * todos reciben una instantánea completa. El salto sale del RELOJ (4 por segundo desde 2026; cabe
 * en un entero hasta 2043) y no es fijo: restaurar dos veces la misma copia tiene que superar
 * también los cursores entregados entre las dos. Una copia anterior a `core/0014_sync` no tiene la
 * columna del suelo: la pone esa migración, ya con la revisión nueva.
 *
 * Además quita la marca de «copia pedida» (`backupRequest`): una copia pedida desde `/admin/backups`
 * se vuelca con la suya puesta y, recién restaurada, parecería seguir en marcha. También la de «fallo ya
 * avisado» (`backupFailureNotice`): la copia que cierra una racha la lleva dentro, y el siguiente fallo
 * no avisaría (RF-NUC-130). Y un hogar que en la
 * copia estaba a la espera de borrarse vuelve a tener 7 días enteros (`HOUSEHOLD_REMOVAL_DAYS`): con la
 * fecha de entonces, ya vencida, se borraría nada más arrancar (RF-NUC-28).
 */
export const RESET_SYNC_AFTER_RESTORE = `
DO $fogarr$
BEGIN
  IF to_regclass('public.core_instance_setting') IS NOT NULL THEN
    DELETE FROM "public"."core_instance_setting" WHERE "key" IN ('backupRequest', 'backupFailureNotice');
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'core_household' AND column_name = 'removalDueAt') THEN
    UPDATE "public"."core_household" SET "removalDueAt" = GREATEST("removalDueAt", date_trunc('milliseconds', clock_timestamp()) + INTERVAL '7 days') WHERE "removalDueAt" IS NOT NULL;
  END IF;
  IF to_regclass('public.core_sync_change') IS NULL THEN RETURN; END IF;
  DELETE FROM "public"."core_sync_change";
  UPDATE "public"."core_household" SET "syncRevision" =
    GREATEST("syncRevision" + 1, (4 * EXTRACT(EPOCH FROM clock_timestamp() - TIMESTAMPTZ '2026-01-01 00:00:00+00'))::integer);
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'core_household' AND column_name = 'syncFloorRevision') THEN
    UPDATE "public"."core_household" SET "syncFloorRevision" = "syncRevision";
  END IF;
END
$fogarr$;
`;

/**
 * Sustituye el contenido de la base de datos por el del volcado, en UNA transacción
 * (`psql --single-transaction` con `ON_ERROR_STOP`): borra el esquema `public`, lo crea de
 * nuevo y carga el volcado. Si algo falla, la transacción se deshace y la base de datos queda
 * exactamente como estaba. El esquema de pg-boss no se toca (no está en las copias).
 *
 * La conexión va por variables de entorno de libpq, nunca en los argumentos.
 */
export async function restoreDatabase(options: { dumpPath: string; databaseUrl: string; psql?: string | undefined }): Promise<void> {
  const child = spawn(
    options.psql ?? "psql",
    ["--no-psqlrc", "--quiet", "--set", "ON_ERROR_STOP=1", "--single-transaction", "--file", "-"],
    { stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, ...libpqEnv(options.databaseUrl) } },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  const finished = new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(new BackupError(error.code === "ENOENT" ? "no se encuentra psql (la imagen de fogarr lo incluye)" : error.message)),
    );
    child.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new BackupError(`psql terminó con código ${code}; la base de datos no ha cambiado${stderr.trim() ? `: ${stderr.trim()}` : ""}`)),
    );
  });
  finished.catch(() => {});
  // Si `psql` muere antes de leerlo todo, escribir en su entrada da EPIPE: manda su código de salida.
  child.stdin.on("error", () => {});
  child.stdin.write('DROP SCHEMA IF EXISTS "public" CASCADE;\nCREATE SCHEMA "public";\n');
  const source = createReadStream(options.dumpPath).pipe(createGunzip());
  source.on("error", (error) => child.stdin.destroy(error));
  source.on("end", () => child.stdin.end(RESET_SYNC_AFTER_RESTORE));
  source.pipe(child.stdin, { end: false });
  await finished;
}

/**
 * Coloca los adjuntos de la copia en `<dataDir>/attachments`. Los que había NO se borran: se
 * apartan a `attachments.antes-de-restaurar-<fecha>` (devuelve su ruta, o `null` si no había
 * ninguno) para que quien restaura los borre cuando compruebe el resultado.
 */
export async function swapAttachments(options: { dataDir: string; attachmentsPath: string; now: Date }): Promise<string | null> {
  const current = path.join(path.resolve(options.dataDir), ARCHIVE_ATTACHMENTS_DIR);
  let aside: string | null = null;
  const existing = await readdir(current).catch(() => null);
  if (existing !== null) {
    if (existing.length === 0) {
      await rm(current, { recursive: true, force: true });
    } else {
      aside = `${current}.antes-de-restaurar-${backupStamp(options.now)}`;
      await rename(current, aside);
    }
  }
  await rename(options.attachmentsPath, current);
  return aside;
}
