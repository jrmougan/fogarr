import { describe, expect, it } from "vitest";
import {
  backupFileName,
  checkRestorable,
  describeTarget,
  encodeBackupHeader,
  expiredBackups,
  libpqEnv,
  parseBackupFileName,
  parseBackupHeader,
  PRE_MIGRATE_KEEP,
  type BackupHeader,
} from "./format";

const NIGHT = 24 * 60 * 60_000;
const at = (night: number) => new Date(Date.UTC(2026, 11, 1 + night, 3, 0, 0));

describe("nombres de las copias", () => {
  it("automática, manual y previa a migrar, con la fecha en UTC", () => {
    const now = new Date("2026-12-08T04:05:06Z");
    expect(backupFileName("auto", "0.2.0", now)).toBe("fogarr-0.2.0-20261208-040506.sql.gz");
    expect(backupFileName("web", "0.2.0", now)).toBe("fogarr-web-0.2.0-20261208-040506.sql.gz");
    expect(backupFileName("manual", "0.2.0", now)).toBe("fogarr-manual-0.2.0-20261208-040506.sql.gz");
    expect(backupFileName("manual", "0.2.0", now, "tar")).toBe("fogarr-manual-0.2.0-20261208-040506.tar");
    expect(backupFileName("pre-migrate", "0.1.0-rc.1", now)).toBe("pre-migrate-0.1.0-rc.1-20261208-040506.sql.gz");
  });

  it("reconoce cada clase y nada más: un fichero a medias no es una copia", () => {
    expect(parseBackupFileName("fogarr-0.2.0-20261208-040506.sql.gz")).toMatchObject({ kind: "auto", version: "0.2.0" });
    expect(parseBackupFileName("fogarr-web-0.2.0-20261208-040506.sql.gz")).toMatchObject({ kind: "web", version: "0.2.0" });
    expect(parseBackupFileName("fogarr-manual-0.2.0-20261208-040506.tar")).toMatchObject({ kind: "manual", extension: "tar" });
    expect(parseBackupFileName("pre-migrate-0.1.0-20261208-040506.sql.gz")).toMatchObject({ kind: "pre-migrate" });
    for (const name of [
      "fogarr-0.2.0-20261208-040506.sql.gz.partial",
      "fogarr-0.2.0-20261208.sql.gz",
      "otra-cosa.sql.gz",
      "fogarr-0.2.0-20261208-040506.sql",
      "notas.txt",
    ]) {
      expect(parseBackupFileName(name), name).toBeNull();
    }
  });
});

describe("RF-NUC-130 (retención): tras 8 noches quedan exactamente las 7 últimas copias automáticas", () => {
  it("simula las noches con un reloj inyectado", () => {
    let files: string[] = ["fogarr-manual-0.1.0-20261101-120000.sql.gz", "pre-migrate-0.1.0-20261101-120000.sql.gz", "notas.txt"];
    for (let night = 0; night < 8; night += 1) {
      files.push(backupFileName("auto", "0.1.0", at(night)));
      const expired = expiredBackups(files, "auto", 7);
      files = files.filter((name) => !expired.includes(name));
      // Hasta la séptima noche no sobra ninguna.
      expect(expired.length).toBe(night < 7 ? 0 : 1);
    }
    const auto = files.filter((name) => parseBackupFileName(name)?.kind === "auto");
    expect(auto).toEqual(Array.from({ length: 7 }, (_, index) => backupFileName("auto", "0.1.0", at(index + 1))));
    // Lo que no es una copia automática no se toca nunca.
    expect(files).toContain("fogarr-manual-0.1.0-20261101-120000.sql.gz");
    expect(files).toContain("pre-migrate-0.1.0-20261101-120000.sql.gz");
    expect(files).toContain("notas.txt");
  });

  it("borra las más antiguas aunque cambie la versión, y respeta FOGARR_BACKUP_KEEP", () => {
    const files = [
      backupFileName("auto", "0.2.0", at(3)),
      backupFileName("auto", "0.1.0", at(1)),
      backupFileName("auto", "0.10.0", at(2)),
      backupFileName("auto", "0.2.0", at(4)),
    ];
    expect(expiredBackups(files, "auto", 2)).toEqual([backupFileName("auto", "0.1.0", at(1)), backupFileName("auto", "0.10.0", at(2))]);
    expect(expiredBackups(files, "auto", 10)).toEqual([]);
    expect(at(1).getTime() - at(0).getTime()).toBe(NIGHT);
  });
});

describe("RF-NUC-132 (retención): se conservan los 3 últimos volcados previos a migrar", () => {
  it("al cuarto volcado sobra el más antiguo, y las copias de otras clases no cuentan", () => {
    const files = [0, 1, 2, 3].map((night) => backupFileName("pre-migrate", `0.${night}.0`, at(night)));
    files.push(backupFileName("auto", "0.1.0", at(0)), backupFileName("manual", "0.1.0", at(0)));
    expect(expiredBackups(files, "pre-migrate", PRE_MIGRATE_KEEP)).toEqual([backupFileName("pre-migrate", "0.0.0", at(0))]);
  });
});

describe("cabecera de la copia", () => {
  const header: BackupHeader = { format: 1, kind: "manual", version: "0.1.0", createdAt: "2026-12-09T03:00:00.000Z", migrations: ["core/0001_init"] };

  it("es un comentario SQL de una línea y se lee de vuelta", () => {
    const line = encodeBackupHeader(header);
    expect(line.startsWith("-- fogarr-backup: ")).toBe(true);
    expect(line.endsWith("\n")).toBe(true);
    expect(parseBackupHeader(line.trimEnd())).toEqual(header);
  });

  it("lo que no es una cabecera de fogarr se rechaza", () => {
    for (const line of ["--", "-- PostgreSQL database dump", "-- fogarr-backup: {", '-- fogarr-backup: {"format":1}', ""]) {
      expect(parseBackupHeader(line), line).toBeNull();
    }
  });

  describe("RF-NUC-131 (versión posterior): rechaza un volcado de una versión posterior a la de la imagen", () => {
    const image = { version: "0.2.0", migrations: ["core/0001_init", "core/0002_x"] };

    it("acepta la misma versión y las anteriores", () => {
      expect(checkRestorable({ ...header, version: "0.2.0" }, image)).toEqual({ ok: true });
      expect(checkRestorable({ ...header, version: "0.1.0" }, image)).toEqual({ ok: true });
    });

    it("rechaza una versión posterior, con un mensaje que dice qué hacer", () => {
      const verdict = checkRestorable({ ...header, version: "0.3.0" }, image);
      expect(verdict.ok).toBe(false);
      expect((verdict as { reason: string }).reason).toMatch(/0\.3\.0.*0\.2\.0.*versión posterior/);
    });

    it("rechaza un esquema con migraciones que la imagen no conoce, aunque la versión no lo diga", () => {
      const verdict = checkRestorable({ ...header, version: "0.2.0", migrations: ["core/0001_init", "core/0009_futura"] }, image);
      expect(verdict.ok).toBe(false);
      expect((verdict as { reason: string }).reason).toMatch(/core\/0009_futura/);
    });

    it("rechaza un formato de copia más nuevo", () => {
      expect(checkRestorable({ ...header, format: 2 }, image).ok).toBe(false);
    });
  });
});

describe("conexión de las herramientas de PostgreSQL", () => {
  const url = "postgresql://fogarr:s3cr%40to@db.interna:5433/fogarr_casa?sslmode=require";

  it("la URL se reparte en variables de libpq, con la contraseña descodificada", () => {
    expect(libpqEnv(url)).toEqual({ PGHOST: "db.interna", PGPORT: "5433", PGDATABASE: "fogarr_casa", PGUSER: "fogarr", PGPASSWORD: "s3cr@to", PGSSLMODE: "require" });
  });

  it("el destino que se enseña al confirmar no lleva la contraseña ni el usuario", () => {
    expect(describeTarget(url)).toBe("fogarr_casa en db.interna:5433");
  });
});
