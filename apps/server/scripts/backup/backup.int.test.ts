import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { backupFileName, backupJob, parseBackupFileName, readLastBackup, runBackup, verifyDump } from "@/core/backup";
import { SERVER_VERSION } from "@/core/config";
import { disconnectRootDb, getRootDb } from "@/core/db/root";
import {
  createEmptyDatabase,
  createTestHousehold,
  integrationDatabaseAvailable,
  postgresClientAvailable,
  useFreshDatabase,
  type FreshDatabase,
  type TestHousehold,
} from "@/core/testing/integration";
import { loadInstalledMigrations } from "../migrate";
import { preMigrateCommand } from "../startup";
import { backupCommand, restoreCommand } from "./index";

// Copias de seguridad de extremo a extremo: PostgreSQL real, `pg_dump` y `psql` reales (los
// de la imagen son los de PostgreSQL 18) y un disco real. Cada afirmación se comprueba
// mirando los ficheros y comparando el contenido de las bases de datos tabla a tabla.

const NIGHT = 24 * 60 * 60_000;
const mode = (file: string) => (statSync(file).mode & 0o777).toString(8);

/** Recuento y suma de comprobación de TODAS las filas de cada tabla de `public`. */
async function snapshot(url: string): Promise<Record<string, { rows: number; sum: string }>> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const tables = (await client.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows;
    const result: Record<string, { rows: number; sum: string }> = {};
    for (const { tablename } of tables) {
      // `core_instance_setting` lleva anotaciones de la propia copia y de la restauración.
      const where = tablename === "core_instance_setting" ? `WHERE "key" NOT IN ('lastBackup', 'server.version')` : "";
      // Restaurar cambia a propósito la revisión de sincronización (RF-NUC-161): se mira aparte.
      const content = tablename === "core_household" ? `(to_jsonb(t) - 'syncRevision' - 'syncFloorRevision')::text` : "t::text";
      const row = (
        await client.query<{ n: number; sum: string }>(
          `SELECT count(*)::int AS n, coalesce(md5(string_agg(${content}, E'\\n' ORDER BY ${content})), '') AS sum FROM "${tablename}" t ${where}`,
        )
      ).rows[0];
      result[tablename] = { rows: row?.n ?? 0, sum: row?.sum ?? "" };
    }
    return result;
  } finally {
    await client.end();
  }
}

async function query<T extends Record<string, unknown>>(url: string, sql: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql, values)).rows;
  } finally {
    await client.end();
  }
}

function tree(directory: string): Record<string, string> {
  if (!existsSync(directory)) return {};
  const files: Record<string, string> = {};
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(directory, file)] = readFileSync(file, "latin1");
  }
  return files;
}

const available = integrationDatabaseAvailable() && postgresClientAvailable();

describe.skipIf(!available)("copias de seguridad (PostgreSQL, pg_dump, psql y disco)", () => {
  let source: FreshDatabase;
  let root = "";
  let dataDir = "";
  let home: TestHousehold;
  let other: TestHousehold;
  let sourceSnapshot: Record<string, { rows: number; sum: string }>;
  let archive = "";
  let dumpFile = "";
  const targets: Array<{ url: string; drop(): Promise<void> }> = [];
  const saved = { ...process.env };
  const output: string[] = [];
  const password = () => decodeURIComponent(new URL(source.url).password);
  /**
   * ¿Aparece la contraseña de la base en un texto? Se busca en las formas en que se filtraría
   * (cadena de conexión, variable de entorno, parámetro) y, si es lo bastante larga para no
   * coincidir con una palabra corriente, también suelta: en el CI la contraseña es «fogarr»,
   * que es además el prefijo de cada mensaje de la CLI.
   */
  const leaksPassword = (text: string): boolean => {
    const value = password();
    if (value === "") return false;
    const forms = [`:${value}@`, `:${encodeURIComponent(value)}@`, `PGPASSWORD=${value}`, `password=${value}`];
    return forms.some((form) => text.includes(form)) || (value.length >= 12 && text.includes(value));
  };

  /** Apunta el proceso (como haría el contenedor) a una base de datos y a una carpeta de datos. */
  async function pointTo(url: string, directory: string): Promise<void> {
    await disconnectRootDb();
    process.env["DATABASE_URL"] = url;
    process.env["FOGARR_DATA_DIR"] = directory;
  }

  async function emptyTarget(): Promise<{ url: string; dataDir: string }> {
    const target = await createEmptyDatabase("fogarr_restore");
    targets.push(target);
    return { url: target.url, dataDir: mkdtempSync(path.join(root, "destino-")) };
  }

  /** Una copia válida con otra cabecera u otro SQL, para probar qué se rechaza. */
  function forge(name: string, change: (text: string) => string): string {
    const text = gunzipSync(readFileSync(dumpFile)).toString("utf8");
    const file = path.join(root, name);
    writeFileSync(file, gzipSync(change(text)));
    return file;
  }
  const withHeader = (text: string, patch: Record<string, unknown>) => {
    const [first = "", ...rest] = text.split("\n");
    const header = JSON.parse(first.replace("-- fogarr-backup: ", "")) as Record<string, unknown>;
    return [`-- fogarr-backup: ${JSON.stringify({ ...header, ...patch })}`, ...rest].join("\n");
  };

  beforeAll(async () => {
    source = await useFreshDatabase("fogarr_backup");
    root = mkdtempSync(path.join(tmpdir(), "fogarr-backup-"));
    dataDir = path.join(root, "data");
    mkdirSync(dataDir);
    process.env["FOGARR_URL"] = "https://fogarr.test";
    process.env["FOGARR_SECRET"] = "int-0123456789abcdef0123456789abcdef0123456789";
    process.env["FOGARR_DATA_DIR"] = dataDir;
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void output.push(args.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void output.push(args.join(" ")));

    // Datos: dos hogares con sus usuarios y miembros, texto con tildes y emoji, una sesión,
    // un ajuste y adjuntos con sus ficheros (uno enlazado, con miniatura; un PDF).
    home = await createTestHousehold({ name: "Casa de Añá 🏠 «comillas» 'simples' \\ barra" });
    other = await createTestHousehold({ name: "Otra casa" });
    const db = getRootDb();
    await db.insertInto("core_session").values({ id: createId(), userId: home.userId, token: `t-${createId()}`, expiresAt: new Date(Date.now() + NIGHT) }).execute();
    await db.insertInto("core_instance_setting").values({ key: "prueba.ajuste", value: JSON.stringify({ lista: [1, 2, 3], texto: "línea\nnueva" }) }).execute();
    for (const [household, ext] of [[home, "webp"], [other, "pdf"]] as const) {
      const id = createId();
      const key = `${household.householdId}/2026/12/${id}.${ext}`;
      await db
        .insertInto("core_attachment")
        .values({ id, householdId: household.householdId, uploadedByMemberId: household.memberId, storageKey: key, originalName: "ticket.jpg", mimeType: ext === "webp" ? "image/webp" : "application/pdf", sizeBytes: 5, sha256: "a".repeat(64) })
        .execute();
      await db
        .insertInto("core_attachment_link")
        .values({ id: createId(), householdId: household.householdId, attachmentId: id, refModule: "core", refType: "member", refId: household.memberId, role: "photo" })
        .execute();
      const file = path.join(dataDir, "attachments", key);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from([0, 255, 1, 254, 10]));
      if (ext === "webp") writeFileSync(file.replace(".webp", ".thumb.webp"), Buffer.from([9, 8, 7]));
    }
    // Lo que NO debe ir en una copia: el área temporal de subidas y el esquema de la cola.
    mkdirSync(path.join(dataDir, "attachments", ".tmp"), { recursive: true });
    writeFileSync(path.join(dataDir, "attachments", ".tmp", "subida-a-medias"), "x");
    await query(source.url, 'CREATE SCHEMA "pgboss"');
    await query(source.url, 'CREATE TABLE "pgboss"."job" (id int)');
    await disconnectRootDb();
    sourceSnapshot = await snapshot(source.url);
  });

  afterEach(async () => {
    await pointTo(source.url, dataDir);
    output.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await disconnectRootDb();
    for (const target of targets) await target.drop();
    for (const key of ["FOGARR_URL", "FOGARR_SECRET", "FOGARR_DATA_DIR"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await source?.drop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("RF-NUC-131 (copia): fogarr backup genera el volcado, y con --with-attachments un .tar con volcado y adjuntos; modo 600 en carpeta 700; sin secretos en la salida", async () => {
    expect(await backupCommand([])).toBe(0);
    expect(await backupCommand(["--with-attachments"])).toBe(0);
    const directory = path.join(dataDir, "backups");
    const files = readdirSync(directory).sort();
    // Solo copias completas con nombre de copia manual: ni `.partial` ni carpetas de trabajo.
    expect(files.map((name) => parseBackupFileName(name))).toEqual([
      expect.objectContaining({ kind: "manual", version: SERVER_VERSION, extension: "sql.gz" }),
      expect.objectContaining({ kind: "manual", version: SERVER_VERSION, extension: "tar" }),
    ]);
    dumpFile = path.join(directory, files[0] as string);
    archive = path.join(directory, files[1] as string);
    expect(mode(directory)).toBe("700");
    expect(mode(dumpFile)).toBe("600");
    expect(mode(archive)).toBe("600");

    // La cabecera lleva la versión y las migraciones aplicadas; el volcado no incluye el esquema de la cola.
    const header = await verifyDump(dumpFile);
    expect(header).toMatchObject({ format: 1, kind: "manual", version: SERVER_VERSION });
    expect(header.migrations.sort()).toEqual(loadInstalledMigrations().map((migration) => migration.id).sort());
    const text = gunzipSync(readFileSync(dumpFile)).toString("utf8");
    expect(text).toContain('CREATE TABLE public.core_household');
    expect(text).not.toContain("pgboss");

    // Ni la contraseña de la base de datos ni la cadena de conexión salen por pantalla.
    const printed = output.join("\n");
    expect(printed).toContain(archive);
    expect(leaksPassword(printed)).toBe(false);
    expect(printed).not.toContain("postgresql://");
    // Queda constancia de la última copia.
    expect(await readLastBackup()).toMatchObject({ status: "ok", kind: "manual", file: files[1] });
  }, 60_000);

  it("RF-NUC-131: una copia con adjuntos se restaura en una base vacía y el hogar con adjuntos queda idéntico", async () => {
    const target = await emptyTarget();
    await pointTo(target.url, target.dataDir);
    expect(await restoreCommand([archive, "--yes"])).toBe(0);

    // Todas las tablas, fila a fila: mismos recuentos y mismas sumas de comprobación.
    const restored = await snapshot(target.url);
    expect(Object.keys(restored)).toEqual(Object.keys(sourceSnapshot));
    expect(restored).toEqual(sourceSnapshot);
    expect(restored["core_household"]?.rows).toBe(2);
    // RF-NUC-161: ningún cursor anterior vale; el suelo queda en la revisión nueva y el registro, vacío.
    const revisions = await query<{ revision: number; floor: number }>(target.url, 'SELECT "syncRevision" AS revision, "syncFloorRevision" AS floor FROM "core_household"');
    for (const { revision, floor } of revisions) expect([revision > 1_000_000, floor]).toEqual([true, revision]);
    expect(await query(target.url, 'SELECT count(*)::int AS n FROM "core_sync_change"')).toEqual([{ n: 0 }]);
    expect(restored["core_attachment"]?.rows).toBe(2);
    // Una muestra, leída de verdad: el texto con tildes, emoji y comillas llega intacto.
    expect(await query(target.url, 'SELECT "name" FROM "core_household" WHERE "id" = $1', [home.householdId])).toEqual([
      { name: "Casa de Añá 🏠 «comillas» 'simples' \\ barra" },
    ]);
    expect(await query(target.url, `SELECT "value" FROM "core_instance_setting" WHERE "key" = 'prueba.ajuste'`)).toEqual([{ value: { lista: [1, 2, 3], texto: "línea\nnueva" } }]);

    // Los adjuntos, byte a byte; el área temporal no viaja en la copia.
    const expected = tree(path.join(dataDir, "attachments"));
    delete expected[".tmp/subida-a-medias"];
    expect(Object.keys(expected).length).toBe(3);
    expect(tree(path.join(target.dataDir, "attachments"))).toEqual(expected);
    // No queda la carpeta de trabajo de la restauración.
    expect(readdirSync(target.dataDir)).toEqual(["attachments"]);

    // Operativa: el esquema restaurado está al día, la versión queda anotada y la cola no viaja en la copia.
    expect(await query(target.url, `SELECT "value" FROM "core_instance_setting" WHERE "key" = 'server.version'`)).toEqual([{ value: SERVER_VERSION }]);
    expect(await query(target.url, "SELECT nspname FROM pg_namespace WHERE nspname = 'pgboss'")).toEqual([]);
    expect(output.join("\n")).toMatch(/Restauración terminada/);
    expect(leaksPassword(output.join("\n"))).toBe(false);
  }, 60_000);

  it("RF-NUC-131 (confirmación): restore no pisa una base con datos sin confirmación explícita, dice lo que va a hacer y con --overwrite la sustituye entera", async () => {
    const target = await emptyTarget();
    await pointTo(target.url, target.dataDir);
    // Sin terminal y sin --yes: no hace nada, ni sobre una base vacía.
    expect(await restoreCommand([archive])).toBe(3);
    expect(await snapshot(target.url)).toEqual({});
    expect(await restoreCommand([archive, "--yes"])).toBe(0);

    // Ahora el destino TIENE datos, distintos de los de la copia: un hogar menos y un adjunto propio.
    await query(target.url, 'DELETE FROM "core_household" WHERE "id" = $1', [other.householdId]);
    writeFileSync(path.join(target.dataDir, "attachments", "fichero-del-destino"), "no es de la copia");
    const modified = await snapshot(target.url);
    expect(modified).not.toEqual(sourceSnapshot);
    output.length = 0;

    // --yes solo NO basta: sale con error y no cambia NADA.
    expect(await restoreCommand([archive, "--yes"])).toBe(3);
    expect(await snapshot(target.url)).toEqual(modified);
    expect(existsSync(path.join(target.dataDir, "attachments", "fichero-del-destino"))).toBe(true);
    const refused = output.join("\n");
    expect(refused).toMatch(/TIENE DATOS: 2 usuarios y 1 hogares/);
    expect(refused).toMatch(/Se BORRARÁ todo el contenido actual/);
    expect(refused).toMatch(/No se ha restaurado nada: .*--overwrite/);
    // El destino se describe sin la contraseña.
    expect(refused).toContain(`${new URL(target.url).pathname.slice(1)} en ${new URL(target.url).hostname}`);
    expect(leaksPassword(refused)).toBe(false);

    // Con --yes --overwrite, sí: queda idéntica a la copia y los adjuntos anteriores se apartan, no se borran.
    expect(await restoreCommand([archive, "--yes", "--overwrite"])).toBe(0);
    expect(await snapshot(target.url)).toEqual(sourceSnapshot);
    const entries = readdirSync(target.dataDir).sort();
    expect(entries.length).toBe(2);
    expect(entries[0]).toBe("attachments");
    expect(entries[1]).toMatch(/^attachments\.antes-de-restaurar-\d{8}-\d{6}$/);
    expect(existsSync(path.join(target.dataDir, entries[1] as string, "fichero-del-destino"))).toBe(true);
    expect(existsSync(path.join(target.dataDir, "attachments", "fichero-del-destino"))).toBe(false);
  }, 90_000);

  it("una restauración sin adjuntos (.sql.gz) no toca los ficheros del volumen ni el esquema de la cola del destino", async () => {
    const target = await emptyTarget();
    mkdirSync(path.join(target.dataDir, "attachments"));
    writeFileSync(path.join(target.dataDir, "attachments", "previo"), "x");
    await query(target.url, 'CREATE SCHEMA "pgboss"');
    await query(target.url, 'CREATE TABLE "pgboss"."schedule" (name text)');
    await pointTo(target.url, target.dataDir);
    expect(await restoreCommand([dumpFile, "--yes"])).toBe(0);
    expect(await snapshot(target.url)).toEqual(sourceSnapshot);
    expect(tree(path.join(target.dataDir, "attachments"))).toEqual({ previo: "x" });
    expect(await query(target.url, "SELECT tablename FROM pg_tables WHERE schemaname = 'pgboss'")).toEqual([{ tablename: "schedule" }]);
    expect(output.join("\n")).toMatch(/La copia no lleva adjuntos/);
  }, 60_000);

  describe("RF-NUC-131 (rechazos): una copia corrupta o de una versión posterior se rechaza con un mensaje claro y sin tocar la base de datos", () => {
    let target: { url: string; dataDir: string };
    let before: Record<string, { rows: number; sum: string }>;
    let files: Record<string, string>;

    beforeAll(async () => {
      target = await emptyTarget();
      await pointTo(target.url, target.dataDir);
      expect(await restoreCommand([archive, "--yes"])).toBe(0);
      before = await snapshot(target.url);
      files = tree(target.dataDir);
      expect(Object.keys(files).length).toBe(3);
    });

    async function rejected(file: string, message: RegExp): Promise<void> {
      await pointTo(target.url, target.dataDir);
      output.length = 0;
      expect(await restoreCommand([file, "--yes", "--overwrite"])).toBe(1);
      expect(output.join("\n")).toMatch(message);
      expect(await snapshot(target.url)).toEqual(before);
      // Ni los adjuntos del destino ni restos de trabajo en el volumen.
      expect(tree(target.dataDir)).toEqual(files);
    }

    it("un volcado cortado a la mitad", async () => {
      const bytes = readFileSync(dumpFile);
      const file = path.join(root, "cortada.sql.gz");
      writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
      await rejected(file, /No se ha podido restaurar: la copia está corrupta/);
    });

    it("un .tar cortado a la mitad", async () => {
      const bytes = readFileSync(archive);
      const file = path.join(root, "cortada.tar");
      writeFileSync(file, bytes.subarray(0, 700));
      await rejected(file, /No se ha podido restaurar: la copia está (corrupta|incompleta)|no contiene database\.sql\.gz/);
    });

    it("un fichero que no es una copia de fogarr", async () => {
      const file = path.join(root, "ajena.sql.gz");
      writeFileSync(file, gzipSync("-- PostgreSQL database dump\nDROP TABLE core_user;\n"));
      await rejected(file, /no es una copia hecha por fogarr/);
      const text = path.join(root, "notas.txt");
      writeFileSync(text, "hola");
      await rejected(text, /se espera una copia de fogarr/);
      await rejected(path.join(root, "no-existe.sql.gz"), /no existe el fichero/);
    });

    it("una copia de una versión posterior del servidor", async () => {
      await rejected(forge("futura.sql.gz", (text) => withHeader(text, { version: "99.0.0" })), /No se restaura: la copia es de fogarr 99\.0\.0 y este servidor es el .*versión posterior/);
    });

    it("una copia cuyo esquema tiene migraciones que esta imagen no conoce", async () => {
      const file = forge("esquema-futuro.sql.gz", (text) => withHeader(text, { migrations: [...loadInstalledMigrations().map((migration) => migration.id), "core/9999_del_futuro"] }));
      await rejected(file, /migraciones que este servidor no conoce \(core\/9999_del_futuro\)/);
    });

    it("un volcado que falla a mitad de la carga: la transacción se deshace entera", async () => {
      const file = forge("rota.sql.gz", (text) => text.replace("CREATE TABLE public.core_household ", "SELECT 1/0;\nCREATE TABLE public.core_household "));
      await rejected(file, /psql terminó con código \d+; la base de datos no ha cambiado.*division by zero/s);
    });
  });

  describe("RF-NUC-130: copia automática con retención", () => {
    const at = (night: number) => new Date(Date.UTC(2027, 0, 1 + night, 3, 0, 0));

    it("tras 8 noches con la configuración por defecto hay exactamente 7 ficheros fogarr-<versión>-<fecha>.sql.gz; las copias manuales y previas no se tocan", async () => {
      const directory = path.join(dataDir, "backups");
      const others = readdirSync(directory).sort();
      writeFileSync(path.join(directory, backupFileName("pre-migrate", "0.0.9", at(-30))), "previa");
      writeFileSync(path.join(directory, "notas.txt"), "no es una copia");
      const job = await backupJob({ cron: "0 3 * * *", keep: 7, dataDir }).handler();
      for (let night = 0; night < 8; night += 1) {
        // El reloj lo pone quien ejecuta el trabajo: aquí, una noche cada vez.
        await job(null, { id: `noche-${night}`, attempt: 1, signal: new AbortController().signal, now: at(night) });
        const auto = readdirSync(directory).filter((name) => parseBackupFileName(name)?.kind === "auto");
        expect(auto.length).toBe(Math.min(night + 1, 7));
      }
      const auto = readdirSync(directory).filter((name) => parseBackupFileName(name)?.kind === "auto").sort();
      expect(auto).toEqual(Array.from({ length: 7 }, (_, index) => `fogarr-${SERVER_VERSION}-${backupFileName("auto", SERVER_VERSION, at(index + 1)).slice(-22)}`));
      expect(auto[0]).toBe(backupFileName("auto", SERVER_VERSION, at(1)));
      // Cada una es una copia íntegra y restaurable, con modo 600.
      for (const name of auto) {
        expect(mode(path.join(directory, name))).toBe("600");
        expect(await verifyDump(path.join(directory, name))).toMatchObject({ kind: "auto", version: SERVER_VERSION });
      }
      // Lo demás sigue exactamente igual.
      expect(readdirSync(directory).filter((name) => parseBackupFileName(name)?.kind !== "auto").sort()).toEqual(
        [...others, backupFileName("pre-migrate", "0.0.9", at(-30)), "notas.txt"].sort(),
      );
      expect(await readLastBackup()).toMatchObject({ status: "ok", kind: "auto", file: auto[6], at: at(7).toISOString() });
    }, 120_000);

    it("si pg_dump falla no se borra ninguna copia anterior, no queda ningún fichero nuevo y queda constancia del error", async () => {
      const directory = path.join(dataDir, "backups");
      const before = readdirSync(directory).sort();
      const broken = path.join(root, "pg_dump-roto");
      writeFileSync(broken, '#!/bin/sh\necho "CREATE TABLE a();"\necho "pg_dump: error: se ha perdido la conexión" >&2\nexit 1\n');
      chmodSync(broken, 0o755);
      await expect(runBackup({ kind: "auto", dataDir, now: at(8), keep: 7, pgDump: broken })).rejects.toThrow(/pg_dump terminó con código 1/);
      expect(readdirSync(directory).sort()).toEqual(before);
      const last = await readLastBackup();
      expect(last).toMatchObject({ status: "failed", kind: "auto", at: at(8).toISOString() });
      expect(last?.error).toMatch(/se ha perdido la conexión/);
      expect(leaksPassword(JSON.stringify(last))).toBe(false);
      // Y una retención más estricta tampoco se aplica si la copia falla.
      await expect(runBackup({ kind: "auto", dataDir, now: at(9), keep: 1, pgDump: broken })).rejects.toThrow();
      expect(readdirSync(directory).sort()).toEqual(before);
    }, 60_000);
  });

  describe("RF-NUC-132: copia previa a las migraciones", () => {
    const preMigrateFiles = (directory: string) => (existsSync(path.join(directory, "backups")) ? readdirSync(path.join(directory, "backups")).filter((name) => name.startsWith("pre-migrate-")).sort() : []);

    it("no se crea con el esquema al día ni con una base de datos vacía", async () => {
      const fresh = mkdtempSync(path.join(root, "previa-"));
      expect(await preMigrateCommand({ FOGARR_DATA_DIR: fresh })).toBe(0);
      expect(readdirSync(fresh)).toEqual([]);

      const empty = await emptyTarget();
      await pointTo(empty.url, empty.dataDir);
      expect(await preMigrateCommand({ FOGARR_DATA_DIR: empty.dataDir })).toBe(0);
      expect(readdirSync(empty.dataDir)).toEqual([]);
    }, 60_000);

    it("con datos y migraciones pendientes existe pre-migrate-<versiónAnterior>-<fecha>.sql.gz antes de migrar, y se conservan las 3 últimas", async () => {
      const target = await emptyTarget();
      await pointTo(target.url, target.dataDir);
      expect(await restoreCommand([dumpFile, "--yes"])).toBe(0);
      // La base de datos la dejó una versión anterior a la que le faltaba la última migración.
      const last = loadInstalledMigrations().at(-1);
      if (!last) throw new Error("no hay migraciones");
      await query(target.url, 'DELETE FROM "core_schema_migration" WHERE "owner" = $1 AND "name" = $2', [last.owner, last.name]);
      await query(target.url, `UPDATE "core_instance_setting" SET "value" = '"0.0.9"' WHERE "key" = 'server.version'`);
      const directory = path.join(target.dataDir, "backups");
      mkdirSync(directory, { recursive: true });
      const old = ["20260101-000000", "20260201-000000", "20260301-000000"].map((stamp) => `pre-migrate-0.0.8-${stamp}.sql.gz`);
      for (const name of old) writeFileSync(path.join(directory, name), "antigua");
      writeFileSync(path.join(directory, "fogarr-manual-0.0.8-20260101-000000.sql.gz"), "manual");
      output.length = 0;

      expect(await preMigrateCommand({ FOGARR_DATA_DIR: target.dataDir })).toBe(0);

      const files = preMigrateFiles(target.dataDir);
      expect(files.length).toBe(3);
      expect(files.slice(0, 2)).toEqual(old.slice(1));
      expect(files[2]).toMatch(/^pre-migrate-0\.0\.9-\d{8}-\d{6}\.sql\.gz$/);
      expect(existsSync(path.join(directory, "fogarr-manual-0.0.8-20260101-000000.sql.gz"))).toBe(true);
      const created = path.join(directory, files[2] as string);
      expect(mode(created)).toBe("600");
      expect(mode(directory)).toBe("700");
      // Es una copia restaurable del estado ANTERIOR a migrar: su cabecera no lleva la migración pendiente.
      const header = await verifyDump(created);
      expect(header).toMatchObject({ kind: "pre-migrate", version: "0.0.9" });
      expect(header.migrations).not.toContain(last.id);
      expect(header.migrations.length).toBe(loadInstalledMigrations().length - 1);
      expect(output.join("\n")).toMatch(new RegExp(`Migraciones pendientes: ${last.id}\\. Volcado previo`));
      expect(leaksPassword(output.join("\n"))).toBe(false);
    }, 60_000);
  });
});
