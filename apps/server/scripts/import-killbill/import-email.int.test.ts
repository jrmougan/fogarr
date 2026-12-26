// El correo de la cuenta al repetir la importación (docs/spec/07-migracion-desde-killbill.md, 8.3) contra
// PostgreSQL real. Los datos de killbill se dan ya leídos: a diferencia de `import-killbill.int.test.ts`,
// no hace falta MySQL.
import { defaultEnabledModules } from "@fogarr/core/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, withoutSyncGuard, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { LAST_MIGRATION, ledgerBalanceRows, TEST_NOW, testDataset } from "./fixtures/dataset";
import { parseImportOptions } from "./options";
import { createReceiptTarget } from "./receipts";
import { runImport, type ImportReport } from "./run";
import { toSnapshot } from "./source";
import { createPostgresTarget, type ImportTarget } from "./target";
import { EXIT, type ImportState } from "./types";

describe.skipIf(!integrationDatabaseAvailable())("import-killbill: el correo cambiado en fogarr (PostgreSQL)", () => {
  let database: FreshDatabase;
  /** Correos que ha cambiado killbill, por id de usuario. */
  let killbill: Record<string, string> = {};
  const db = () => integrationDb();
  const descriptors = registry.manifests.map((manifest) => manifest.descriptor);

  function importWith(target: ImportTarget = createPostgresTarget()): Promise<ImportReport> {
    const data = testDataset();
    data["User"] = (data["User"] ?? []).map((row) => ({ ...row, email: killbill[String(row["id"])] ?? row["email"] ?? null }));
    const counts = Object.fromEntries(Object.entries(data).map(([table, rows]) => [table, rows.length]));
    const snapshot = toSnapshot({ ...data, LedgerBalance: ledgerBalanceRows(data) }, { lastMigration: LAST_MIGRATION, counts, maxUpdatedAt: {} });
    return runImport(parseImportOptions(["--source", "mysql://nadie@127.0.0.1/nada", "--report-dir", "/nada", "--skip-uploads"]), {
      source: { read: async () => snapshot, close: async () => undefined },
      target,
      receipts: createReceiptTarget("/nada"),
      modulesFor: (type) => defaultEnabledModules(descriptors, type as never),
      fogarrVersion: "0.0.0-prueba",
      now: () => TEST_NOW,
    });
  }
  async function reimport(): Promise<string[]> {
    const report = await importWith();
    expect(report.exitCode, JSON.stringify([report.anomalies.filter((item) => item.severity === "blocker"), report.verification?.checks])).toBe(EXIT.OK);
    return (report.load?.keptFields ?? []).filter((item) => item.field === "email").map((item) => `${item.id}${item.known ? "" : "?"}`);
  }
  const account = (id: string) => db().selectFrom("core_user").select(["email", "emailVerified"]).where("id", "=", id).executeTakeFirstOrThrow();
  /** Lo que deja un cambio de correo completado. */
  const changeEmail = (id: string, email: string) => db().updateTable("core_user").set({ email, emailVerified: true, updatedAt: new Date(TEST_NOW.getTime() + 86_400_000) }).where("id", "=", id).execute();
  const signUp = (email: string) => db().insertInto("core_user").values({ id: "u_otra", name: "Otra", email }).execute();
  /** Como si lo hubiera importado una versión que no guardaba la huella del correo. */
  async function forgetEmailBaseline(): Promise<void> {
    const { value } = await db().selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow();
    const state = value as unknown as ImportState;
    expect(state.baseline?.["core_user"]?.["u_dani"]).toHaveProperty("email");
    for (const fields of Object.values(state.baseline?.["core_user"] ?? {})) delete fields["email"];
    await db().updateTable("core_instance_setting").set({ value: JSON.stringify(state) }).where("key", "=", "import.killbill").execute();
  }

  beforeEach(async () => {
    killbill = {};
    database = await useFreshDatabase("fogarr_kbemail");
    await withoutSyncGuard(["lists_list", "lists_item"]);
    for (const manifest of registry.manifests) if (manifest.seed) await (await manifest.seed())({ db: db() });
    expect(await reimport()).toEqual([]);
  });
  afterEach(() => database?.drop());

  it("RF-GAS-59 CA2 · RF-NUC-177: se queda el cambiado en fogarr, aunque el de killbill sea ya de otra cuenta; el que nadie ha tocado llega de killbill", async () => {
    await changeEmail("u_dani", "dani@fogarr.test");
    await signUp("dani@example.test");
    killbill = { u_fran: "fran.nueva@example.test" };
    // Repetirlo da lo mismo.
    for (let pass = 0; pass < 2; pass += 1) {
      expect(await reimport()).toEqual(["u_dani"]);
      expect(await account("u_dani")).toEqual({ email: "dani@fogarr.test", emailVerified: true });
      expect(await account("u_otra")).toMatchObject({ email: "dani@example.test" });
      expect(await account("u_fran")).toEqual({ email: "fran.nueva@example.test", emailVerified: true });
    }
  });

  it("RF-GAS-59 CA2 · RF-NUC-177 (B-TARGET-USER): si habría que escribir un correo que ya es de otra cuenta, no se importa nada", async () => {
    await signUp("fran.nueva@example.test");
    killbill = { u_fran: "fran.nueva@example.test", u_dani: "dani.nuevo@example.test" };
    const report = await importWith();
    expect(report.exitCode).toBe(EXIT.BLOCKERS);
    expect(report.anomalies.find((item) => item.code === "B-TARGET-USER")?.ids).toEqual(["u_fran"]);
    expect(await account("u_fran")).toMatchObject({ email: "fran@example.test" });
    expect(await account("u_dani")).toMatchObject({ email: "dani@example.test" });
  });

  it("RF-GAS-59 CA2 · RF-NUC-177 (a la vez): si alguien ocupa el correo entre el control previo y la carga, se pide relanzarla y no se escribe nada", async () => {
    killbill = { u_fran: "fran.nueva@example.test" };
    const target = createPostgresTarget();
    const run = importWith({
      ...target,
      facts: async () => {
        const facts = await target.facts();
        await signUp("fran.nueva@example.test");
        return facts;
      },
    });
    await expect(run).rejects.toThrow("vuelve a lanzarla");
    expect(await account("u_fran")).toMatchObject({ email: "fran@example.test" });
  });

  it("RF-GAS-59 CA2 · RF-NUC-177 (importado sin huella del correo): se queda el de la cuenta escrita en fogarr y llega el de la que nadie ha tocado", async () => {
    await forgetEmailBaseline();
    await changeEmail("u_dani", "dani@fogarr.test");
    await signUp("dani@example.test");
    killbill = { u_fran: "fran.nueva@example.test" };
    for (let pass = 0; pass < 2; pass += 1) {
      expect(await reimport()).toEqual(["u_dani?"]);
      expect(await account("u_dani")).toMatchObject({ email: "dani@fogarr.test" });
      expect(await account("u_fran")).toMatchObject({ email: "fran.nueva@example.test" });
    }
  });
});
