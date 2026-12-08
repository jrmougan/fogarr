import { describe, expect, it } from "vitest";
import { backupFileName, compareVersions, pendingMigrations, planStartup } from "./plan";

describe("compareVersions", () => {
  it("ordena versiones SemVer", () => {
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
  });
});

describe("planStartup", () => {
  const disk = ["core/0001_init", "expenses/0001_init"];

  it("una base de datos vacía se migra sin volcado", () => {
    expect(
      planStartup({ imageVersion: "0.1.0", storedVersion: null, appliedMigrations: null, migrationsOnDisk: disk }),
    ).toEqual({ action: "migrate", backup: false, pending: disk });
  });

  it("al día: nada pendiente y sin volcado", () => {
    expect(
      planStartup({ imageVersion: "0.1.0", storedVersion: "0.1.0", appliedMigrations: disk, migrationsOnDisk: disk }),
    ).toEqual({ action: "migrate", backup: false, pending: [] });
  });

  it("con datos y migraciones pendientes hace volcado previo", () => {
    expect(
      planStartup({
        imageVersion: "0.2.0",
        storedVersion: "0.1.0",
        appliedMigrations: [disk[0] as string],
        migrationsOnDisk: disk,
      }),
    ).toEqual({ action: "migrate", backup: true, pending: ["expenses/0001_init"] });
  });

  it("aborta si la base de datos es de una versión más nueva que la imagen", () => {
    expect(
      planStartup({ imageVersion: "1.0.0", storedVersion: "1.1.0", appliedMigrations: disk, migrationsOnDisk: disk }),
    ).toEqual({ action: "abort", storedVersion: "1.1.0" });
  });
});

describe("auxiliares", () => {
  it("calcula las migraciones pendientes y el nombre del volcado", () => {
    expect(pendingMigrations(["core/0001_init", "core/0002_x", "lists/0001_init"], ["core/0001_init"])).toEqual([
      "core/0002_x",
      "lists/0001_init",
    ]);
    expect(backupFileName("0.2.0", new Date("2026-12-08T04:05:06Z"))).toBe("pre-migrate-0.2.0-20261208-040506.sql.gz");
  });
});
