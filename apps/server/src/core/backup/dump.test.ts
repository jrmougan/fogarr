import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupError, dumpDatabase, removeStalePartials, verifyDump } from "./dump";
import { BACKUP_TRAILER, encodeBackupHeader, type BackupHeader } from "./format";

// El volcado con un `pg_dump` DE MENTIRA (un guion de shell): sin base de datos se comprueba
// lo que pasa alrededor de la herramienta. El ciclo con el `pg_dump` real está en
// `src/backup.int.test.ts`.

const PASSWORD = "contraseña-muy-secreta-123";
const URL = `postgresql://fogarr:${encodeURIComponent(PASSWORD)}@db.prueba:5432/fogarr`;
const header: BackupHeader = { format: 1, kind: "manual", version: "0.1.0", createdAt: "2026-12-09T03:00:00.000Z", migrations: ["core/0001_init"] };
const mode = (file: string) => (statSync(file).mode & 0o777).toString(8);

describe("volcado de la base de datos (pg_dump simulado)", () => {
  let root = "";
  let directory = "";

  /** Crea un ejecutable de shell que hace de `pg_dump`. */
  function fakePgDump(script: string): string {
    const file = path.join(root, `pg_dump-${Math.random().toString(36).slice(2)}`);
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "fogarr-dump-"));
    directory = path.join(root, "backups");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("RF-NUC-131 (permisos): el fichero se crea con modo 600 en una carpeta 700, también si la carpeta ya existía más abierta", async () => {
    mkdirSync(directory, { mode: 0o755 });
    chmodSync(directory, 0o755);
    const result = await dumpDatabase({ directory, fileName: "copia.sql.gz", header, databaseUrl: URL, pgDump: fakePgDump('echo "SELECT 1;"') });
    expect(mode(directory)).toBe("700");
    expect(mode(result.path)).toBe("600");
    expect(readdirSync(directory)).toEqual(["copia.sql.gz"]);
    const text = gunzipSync(readFileSync(result.path)).toString("utf8");
    expect(text).toBe(`${encodeBackupHeader(header)}SELECT 1;\n\n${BACKUP_TRAILER}\n`);
    expect(await verifyDump(result.path)).toEqual(header);
  });

  it("RF-NUC-131 (contraseña): la contraseña y la URL van por el entorno, nunca en los argumentos de pg_dump", async () => {
    const seen = path.join(root, "visto.txt");
    const pgDump = fakePgDump(`printf '%s\\n' "ARGS:$*" "PGPASSWORD:$PGPASSWORD" "PGHOST:$PGHOST" "PGUSER:$PGUSER" "PGDATABASE:$PGDATABASE" > "${seen}"`);
    await dumpDatabase({ directory, fileName: "copia.sql.gz", header, databaseUrl: URL, pgDump });
    const lines = readFileSync(seen, "utf8").trim().split("\n");
    const args = lines[0] as string;
    expect(args).toBe("ARGS:--no-owner --no-privileges --exclude-schema=pgboss");
    expect(args).not.toContain(PASSWORD);
    expect(args).not.toContain("postgresql://");
    expect(args).not.toContain("db.prueba");
    expect(lines.slice(1)).toEqual([`PGPASSWORD:${PASSWORD}`, "PGHOST:db.prueba", "PGUSER:fogarr", "PGDATABASE:fogarr"]);
  });

  it("RF-NUC-130 (fallo): si pg_dump falla a medias no queda ningún fichero, ni con nombre válido ni a medias", async () => {
    // Escribe bastante salida (más que un búfer) y termina con error.
    const pgDump = fakePgDump('i=0; while [ $i -lt 20000 ]; do echo "INSERT INTO t VALUES ($i, \'relleno relleno relleno\');"; i=$((i+1)); done; echo "pg_dump: error: conexión perdida" >&2; exit 1');
    const failure = await dumpDatabase({ directory, fileName: "copia.sql.gz", header, databaseUrl: URL, pgDump }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect((failure as Error).message).toMatch(/pg_dump terminó con código 1: pg_dump: error: conexión perdida/);
    // El mensaje nunca lleva la contraseña.
    expect((failure as Error).message).not.toContain(PASSWORD);
    expect(readdirSync(directory)).toEqual([]);
  });

  it("RF-NUC-130 (fallo): sin pg_dump en el sistema el error lo dice y no queda nada", async () => {
    const failure = await dumpDatabase({ directory, fileName: "copia.sql.gz", header, databaseUrl: URL, pgDump: path.join(root, "no-existe") }).catch((error: unknown) => error);
    expect((failure as Error).message).toMatch(/no se encuentra pg_dump/);
    expect(readdirSync(directory)).toEqual([]);
  });

  it("una copia interrumpida (señal de parada) no deja ningún fichero", async () => {
    const controller = new AbortController();
    const pgDump = fakePgDump('echo "SELECT 1;"; sleep 30');
    const pending = dumpDatabase({ directory, fileName: "copia.sql.gz", header, databaseUrl: URL, pgDump, signal: controller.signal }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(readdirSync(directory)).toEqual(["copia.sql.gz.partial"]);
    controller.abort();
    expect(await pending).toBeInstanceOf(BackupError);
    expect(readdirSync(directory)).toEqual([]);
  });

  describe("RF-NUC-131 (copia corrupta): una copia corrupta, truncada o ajena se rechaza antes de tocar nada", () => {
    const good = () => gzipSync(`${encodeBackupHeader(header)}SELECT 1;\n\n${BACKUP_TRAILER}\n`);
    const file = () => path.join(root, "copia.sql.gz");

    it("la copia íntegra se acepta", async () => {
      writeFileSync(file(), good());
      expect(await verifyDump(file())).toEqual(header);
    });

    it("un fichero cortado a la mitad", async () => {
      const bytes = good();
      writeFileSync(file(), bytes.subarray(0, Math.floor(bytes.length / 2)));
      await expect(verifyDump(file())).rejects.toThrow(/corrupta/);
    });

    it("un byte cambiado (falla la suma de comprobación de gzip)", async () => {
      const bytes = Buffer.from(good());
      bytes[Math.floor(bytes.length / 2)] = (bytes[Math.floor(bytes.length / 2)] as number) ^ 0xff;
      writeFileSync(file(), bytes);
      await expect(verifyDump(file())).rejects.toThrow(/corrupta/);
    });

    it("algo que no es gzip", async () => {
      writeFileSync(file(), "SELECT 1;\n");
      await expect(verifyDump(file())).rejects.toThrow(/corrupta o no es un volcado comprimido/);
    });

    it("un volcado sin la cabecera de fogarr (un pg_dump cualquiera)", async () => {
      writeFileSync(file(), gzipSync("-- PostgreSQL database dump\nSELECT 1;\n"));
      await expect(verifyDump(file())).rejects.toThrow(/no es una copia hecha por fogarr/);
    });

    it("un volcado bien comprimido pero sin la marca de fin (pg_dump no terminó)", async () => {
      writeFileSync(file(), gzipSync(`${encodeBackupHeader(header)}SELECT 1;\n`));
      await expect(verifyDump(file())).rejects.toThrow(/incompleta/);
    });
  });

  it("los restos de copias interrumpidas se borran pasada una hora; las copias, nunca", async () => {
    mkdirSync(directory);
    for (const name of ["a.sql.gz.partial", "fogarr-0.1.0-20261208-030000.sql.gz"]) writeFileSync(path.join(directory, name), "x");
    mkdirSync(path.join(directory, ".work-abc"));
    const now = new Date();
    expect(await removeStalePartials(directory, now)).toBe(0);
    expect(await removeStalePartials(directory, new Date(now.getTime() + 2 * 60 * 60_000))).toBe(2);
    expect(readdirSync(directory)).toEqual(["fogarr-0.1.0-20261208-030000.sql.gz"]);
    expect(existsSync(path.join(directory, ".work-abc"))).toBe(false);
  });
});
