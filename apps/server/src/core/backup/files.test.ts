import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBackupDirectory } from "./files";

describe("readBackupDirectory", () => {
  let directory = "";
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "fogarr-files-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("RF-NUC-133 (lista): solo las copias terminadas, la más reciente primero; ni parciales, ni enlaces, ni otros ficheros", async () => {
    const put = (name: string, content = "12345") => writeFileSync(path.join(directory, name), content);
    put("fogarr-1.2.3-20261201-030000.sql.gz");
    put("fogarr-manual-1.2.3-20261203-101112.tar");
    put("pre-migrate-1.2.2-20261202-000000.sql.gz");
    put("fogarr-1.2.3-20261204-030000.sql.gz.partial");
    put("fogarr-1.2.3-99999999-999999.sql.gz");
    put("notas.txt");
    mkdirSync(path.join(directory, "fogarr-1.2.3-20261205-030000.sql.gz"));
    symlinkSync("/etc/hostname", path.join(directory, "fogarr-1.2.3-20261206-030000.sql.gz"));
    const { backups, totalBytes } = await readBackupDirectory(directory);
    expect(backups).toEqual([
      { file: "fogarr-manual-1.2.3-20261203-101112.tar", kind: "manual", version: "1.2.3", createdAt: new Date("2026-12-03T10:11:12Z"), sizeBytes: 5, includesAttachments: true },
      { file: "pre-migrate-1.2.2-20261202-000000.sql.gz", kind: "pre-migrate", version: "1.2.2", createdAt: new Date("2026-12-02T00:00:00Z"), sizeBytes: 5, includesAttachments: false },
      { file: "fogarr-1.2.3-20261201-030000.sql.gz", kind: "auto", version: "1.2.3", createdAt: new Date("2026-12-01T03:00:00Z"), sizeBytes: 5, includesAttachments: false },
    ]);
    expect(totalBytes).toBe(6 * 5);
  });

  it("RF-NUC-133 (lista): una carpeta que no existe está vacía; otro error se lanza", async () => {
    expect(await readBackupDirectory(path.join(directory, "no-existe"))).toEqual({ backups: [], totalBytes: 0 });
    const file = path.join(directory, "fichero");
    writeFileSync(file, "");
    await expect(readBackupDirectory(file)).rejects.toThrow(/ENOTDIR/);
  });
});
