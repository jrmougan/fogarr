import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { listActivity, pruneActivity } from "@/core/activity";
import { loadHouseholdContext, setHouseholdStatus } from "@/core/households";
import type { JobRun } from "@/core/kernel";
import { reminderPauses, scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createMedication } from "@/modules/pets/server/medications.service";
import { registry } from "@/modules/registry";
import { coreJobs } from "./bootstrap";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Retención de la actividad (docs/spec/01-nucleo.md, RF-NUC-114) contra PostgreSQL REAL, y lo que
// antes se deducía de ella: cuándo estuvo archivado un hogar (RF-NUC-169 m).

const DAY = 24 * 60 * 60_000;
const NOW = new Date("2030-06-15T05:10:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

describe.skipIf(!integrationDatabaseAvailable())("retención de la actividad (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_activity_prune");
  });
  afterAll(async () => h?.stop());

  type Entry = { at: Date; event?: string; ref?: { moduleId: string; entityType: string; entityId: string }; changes?: unknown; summaryParams?: unknown };
  /** Hogar nuevo sin la actividad de su alta. */
  async function emptyHome(): Promise<Home> {
    const home = await h.newHome();
    await integrationDb().deleteFrom("core_activity").where("householdId", "=", home.id).execute();
    return home;
  }
  async function add(home: Home, entries: readonly Entry[]): Promise<string[]> {
    const rows = entries.map(({ at, event, ref, changes, summaryParams }) => ({
      id: createId(),
      householdId: home.id,
      actorKind: "system",
      event: event ?? "core.household.updated",
      refModule: ref?.moduleId ?? null,
      refType: ref?.entityType ?? null,
      refId: ref?.entityId ?? null,
      summaryKey: "core.activity.household.updated",
      summaryParams: JSON.stringify(summaryParams ?? {}),
      changes: changes === undefined ? null : JSON.stringify(changes),
      createdAt: at,
    }));
    await integrationDb().insertInto("core_activity").values(rows).execute();
    return rows.map((row) => row.id);
  }
  const left = async (home: Home) => (await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", home.id).orderBy("createdAt").execute()).map((row) => row.id);
  async function visible(user: User, home: Home): Promise<string[]> {
    const { ctx, source } = await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
    const page = await listActivity(ctx, { limit: 100 } as Parameters<typeof listActivity>[1], { translate: h.t, locale: "es", moduleAccess: source.moduleAccess });
    return page.items.map((item) => item.id).reverse();
  }
  const prune = (options: Partial<Parameters<typeof pruneActivity>[0]> = {}) => pruneActivity({ now: NOW, retentionDays: 730, ...options });

  it("RF-NUC-114: borra lo de más de N días de todos los hogares, por lotes, y repetirlo no hace nada", async () => {
    const homes = [await emptyHome(), await emptyHome()];
    const kept: string[][] = [];
    for (const home of homes) {
      await add(home, Array.from({ length: 7 }, (_, index) => ({ at: daysAgo(731 + index) })));
      // Justo en el límite se conserva: «más antiguas que».
      kept.push(await add(home, [{ at: daysAgo(730) }, { at: daysAgo(729) }, { at: NOW }]));
    }
    expect((await prune({ batchSize: 3 })).deleted).toBeGreaterThanOrEqual(14);
    for (const [index, home] of homes.entries()) expect(await left(home)).toEqual(kept[index]);
    expect(await prune({ batchSize: 3 })).toEqual({ deleted: 0 });
    // Un múltiplo exacto del lote también termina.
    await add(homes[0]!, Array.from({ length: 6 }, () => ({ at: daysAgo(800) })));
    expect(await prune({ batchSize: 3 })).toEqual({ deleted: 6 });
  });

  it("RF-NUC-114: interrumpido, ha borrado lo más antiguo y el siguiente pase termina", async () => {
    const home = await emptyHome();
    const ids = await add(home, Array.from({ length: 6 }, (_, index) => ({ at: daysAgo(900 - index) })));
    // La purga mira la señal antes de cada lote. Los hogares anteriores no tienen nada antiguo: una
    // consulta cada uno; en este, se deja pasar un lote y se corta en el segundo.
    const before = await integrationDb().selectFrom("core_household").select("id").where("id", "<", home.id).execute();
    let checks = 0;
    const signal = Object.defineProperty({}, "aborted", { get: () => (checks += 1) > before.length + 1 }) as AbortSignal;
    expect(await prune({ batchSize: 2, signal })).toEqual({ deleted: 2 });
    expect(await left(home)).toEqual(ids.slice(2));
    expect(await prune({ batchSize: 2 })).toEqual({ deleted: 4 });
  });

  it("RF-NUC-114: el trabajo `core.activity.prune` lee los días del entorno", async () => {
    const home = await emptyHome();
    const [, recent] = await add(home, [{ at: daysAgo(11) }, { at: daysAgo(9) }]);
    const job = coreJobs({ FOGARR_ACTIVITY_RETENTION_DAYS: 10, FOGARR_BACKUP_CRON: "off", FOGARR_BACKUP_KEEP: 7, FOGARR_DATA_DIR: "/tmp", FOGARR_PUSH: "off" }).find(({ name }) => name === "core.activity.prune");
    expect(job?.cron).toBe("10 5 * * *");
    await (await job!.handler())({}, { now: NOW, signal: new AbortController().signal } as JobRun);
    expect(await left(home)).toEqual([recent]);
  });

  it("RF-NUC-110, RF-NUC-114: purgar no destapa lo de una lista o un documento borrados: nadie ve nada que no viera antes", async () => {
    const home = await emptyHome();
    const list = (entityId: string) => ({ moduleId: "lists", entityType: "list", entityId });
    const document = (entityId: string) => ({ moduleId: "core", entityType: "document", entityId });
    const deletion = (subject: unknown) => ({ kind: { from: "deed", to: null }, subject: { from: subject, to: null } });
    const [open, secret, deed, policy] = [createId(), createId(), createId(), createId()];
    await add(home, [
      // Una lista borrada a la vista de todos y otra que se borró siendo privada (sin entrada).
      { at: daysAgo(740), event: "lists.list.created", ref: list(open) },
      { at: daysAgo(739), event: "lists.list.created", ref: list(secret) },
      // Un documento que podía leer cualquiera y otro de un seguro de mascota, que Eva no ve.
      { at: daysAgo(738), event: "core.document.created", ref: document(deed) },
      { at: daysAgo(737), event: "core.document.created", ref: document(policy) },
      { at: daysAgo(736), event: "lists.list.updated", ref: list(open) },
      { at: daysAgo(735), event: "lists.list.deleted", ref: list(open) },
      { at: daysAgo(734), event: "core.document.deleted", ref: document(deed), changes: deletion(null) },
      { at: daysAgo(733), event: "core.document.deleted", ref: document(policy), changes: deletion({ moduleId: "pets", entityType: "insurancePolicy", entityId: createId() }) },
    ]);
    const before = { ana: await visible(h.ana, home), eva: await visible(h.eva, home) };
    expect([before.ana.length, before.eva.length]).toEqual([7, 5]);
    // Día a día, incluidos los que dejan la entrada del borrado sola y los que la quitan.
    for (let days = 740; days >= 732; days -= 1) {
      await prune({ retentionDays: days, batchSize: 1 });
      const remaining = new Set(await left(home));
      expect(await visible(h.ana, home), `Ana, ${days}`).toEqual(before.ana.filter((id) => remaining.has(id)));
      expect(await visible(h.eva, home), `Eva, ${days}`).toEqual(before.eva.filter((id) => remaining.has(id)));
    }
    expect(await left(home)).toEqual([]);

    // Aunque la entrada del borrado faltara antes que las demás, lo demás se oculta.
    await add(home, [
      { at: daysAgo(3), event: "lists.list.created", ref: list(open) },
      { at: daysAgo(2), event: "core.document.created", ref: document(deed) },
    ]);
    expect(await visible(h.ana, home)).toEqual([]);
  });

  it("RF-NUC-114: el importador de killbill, relanzado tras la purga, repone su entrada una sola vez y no choca con nada", async () => {
    const home = await emptyHome();
    const imported = (at: Date) =>
      integrationDb()
        .insertInto("core_activity")
        .values({ id: `act_kb_${home.id}`, householdId: home.id, actorKind: "system", event: "core.household.imported", summaryKey: "core.activity.household.importedFromKillbill", createdAt: at })
        .onConflict((conflict) => conflict.column("id").doNothing())
        .execute();
    await imported(daysAgo(800));
    await prune();
    expect(await left(home)).toEqual([]);
    await imported(NOW);
    await imported(NOW);
    expect(await left(home)).toEqual([`act_kb_${home.id}`]);
  });

  // ---------------------------------------------------------------- Pausas por archivado

  const contextOf = (home: Home, at: string) => h.contextOf(h.ana, home, new Date(at));

  it("RF-NUC-169 m, RF-NUC-114: un hogar archivado más de dos años y reabierto no crea de golpe las tomas de ese tiempo, con la actividad ya purgada", async () => {
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("type", "<>", "PERSONAL").execute();
    const home = await emptyHome();
    const petId = await h.newPet(home);
    const own = await createMedication(await contextOf(home, "2027-01-11T09:00:00Z"), { householdId: home.id, petId, name: "Pastilla A", schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" }, h.t);
    await setHouseholdStatus(await contextOf(home, "2027-01-11T20:00:00Z"), { status: "ARCHIVED" });
    await pruneActivity({ now: new Date("2029-06-01T05:10:00Z"), retentionDays: 730 });
    expect(await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", home.id).where("event", "=", "core.household.statusChanged").execute()).toEqual([]);

    await setHouseholdStatus(await contextOf(home, "2029-06-10T10:00:00Z"), { status: "ACTIVE" });
    await integrationDb().deleteFrom("core_activity").where("householdId", "=", home.id).execute();
    const now = new Date("2029-06-10T10:05:00Z");
    for (let step = 0; step < 10; step += 1) {
      await scanReminders({ now });
      if ((await h.deliver(home, now)) === 0) break;
    }
    const doses = (await h.reminders("medication", own.id)).filter((row) => row.status !== "CANCELLED").map((row) => row.status);
    // La de antes de archivar, sin confirmar, y la vigente.
    expect(doses.sort()).toEqual(["PENDING", "UNCONFIRMED"]);
  });

  it("RF-NUC-25, RF-NUC-169 m: reabrir guarda la última pausa, y saldar cuentas no la toca", async () => {
    const home = await emptyHome();
    const pauses = async () => (await reminderPauses((await contextOf(home, "2028-01-01T00:00:00Z")).db, "pets")).map(({ from, to }) => [from.toISOString(), to.toISOString()]);
    const change = async (at: string, status: "ACTIVE" | "SETTLING" | "ARCHIVED") => setHouseholdStatus(await contextOf(home, at), { status });
    expect(await pauses()).toEqual([]);
    await change("2028-01-01T10:00:00Z", "ARCHIVED");
    // Archivado todavía: no ha terminado ninguna.
    expect(await pauses()).toEqual([]);
    await change("2028-01-03T10:00:00Z", "ACTIVE");
    const first = [["2028-01-01T10:00:00.000Z", "2028-01-03T10:00:00.000Z"]];
    expect(await pauses()).toEqual(first);
    await change("2028-01-04T10:00:00Z", "SETTLING");
    expect(await pauses()).toEqual(first);
    await change("2028-01-05T10:00:00Z", "ACTIVE");
    expect(await pauses()).toEqual(first);
    await change("2028-02-01T10:00:00Z", "ARCHIVED");
    expect(await pauses()).toEqual(first);
    await change("2028-02-09T10:00:00Z", "ACTIVE");
    expect(await pauses()).toEqual([["2028-02-01T10:00:00.000Z", "2028-02-09T10:00:00.000Z"]]);
    // Las dos fechas van juntas y en orden.
    const broken = (patch: { lastArchivedAt: Date | null }) => integrationDb().updateTable("core_household").set(patch).where("id", "=", home.id).execute();
    await expect(broken({ lastArchivedAt: null })).rejects.toThrow(/core_household_last_archive_check/);
    await expect(broken({ lastArchivedAt: new Date("2029-01-01T00:00:00Z") })).rejects.toThrow(/core_household_last_archive_check/);
  });
});
