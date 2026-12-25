import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import {
  createTestHousehold,
  integrationDatabaseAvailable,
  integrationDb,
  jobStates,
  sabotageJobsSchema,
  useFreshDatabase,
  type FreshDatabase,
  type TestHousehold,
} from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, coreJobs, type Bootstrapped } from "./bootstrap";

// Los trabajos REALES del núcleo, con el arranque de verdad (`bootstrap`), PostgreSQL real,
// pg-boss real y un disco real (una carpeta temporal como `FOGARR_DATA_DIR`).

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`no ha ocurrido a tiempo: ${what}`);
    await sleep(150);
  }
}

describe.skipIf(!integrationDatabaseAvailable())("trabajos del núcleo (bootstrap, pg-boss, PostgreSQL y disco)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let dataDir = "";
  let home: TestHousehold;
  let other: TestHousehold;

  const env = (overrides: Record<string, string> = {}) =>
    loadEnv({
      ...process.env,
      FOGARR_URL: "https://fogarr.test",
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_DATA_DIR: dataDir,
      ...overrides,
    });

  const attachmentsRoot = () => path.join(dataDir, "attachments");
  const fileOf = (key: string) => path.join(attachmentsRoot(), key);
  const thumbOf = (key: string) => key.replace(/\.webp$/, ".thumb.webp");

  /** Un adjunto con su fila y sus ficheros en disco, subido hace `ageMs`. */
  async function attachment(options: { household: TestHousehold; ageMs: number; kind?: "image" | "pdf"; deletedAgoMs?: number; linked?: boolean; files?: boolean }) {
    const id = createId();
    const kind = options.kind ?? "image";
    const createdAt = new Date(Date.now() - options.ageMs);
    const key = `${options.household.householdId}/${createdAt.getUTCFullYear()}/${String(createdAt.getUTCMonth() + 1).padStart(2, "0")}/${id}.${kind === "image" ? "webp" : "pdf"}`;
    await integrationDb()
      .insertInto("core_attachment")
      .values({
        id,
        householdId: options.household.householdId,
        uploadedByMemberId: options.household.memberId,
        storageKey: key,
        originalName: "fichero",
        mimeType: kind === "image" ? "image/webp" : "application/pdf",
        sizeBytes: 3,
        sha256: "0".repeat(64),
        createdAt,
        deletedAt: options.deletedAgoMs === undefined ? null : new Date(Date.now() - options.deletedAgoMs),
      })
      .execute();
    if (options.linked) {
      await integrationDb()
        .insertInto("core_attachment_link")
        .values({ id: createId(), householdId: options.household.householdId, attachmentId: id, refModule: "core", refType: "member", refId: options.household.memberId, role: "photo" })
        .execute();
    }
    if (options.files !== false) {
      mkdirSync(path.dirname(fileOf(key)), { recursive: true });
      writeFileSync(fileOf(key), "abc");
      if (kind === "image") writeFileSync(fileOf(thumbOf(key)), "abc");
    }
    return { id, key };
  }

  const attachmentIds = async () => (await integrationDb().selectFrom("core_attachment").select("id").execute()).map((row) => row.id).sort();
  const onDisk = () =>
    existsSync(attachmentsRoot())
      ? readdirSync(attachmentsRoot(), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.relative(attachmentsRoot(), path.join(entry.parentPath, entry.name)))
          .sort()
      : [];

  /** Encola un trabajo en la cola real y espera a que el trabajador lo termine. */
  async function runJob(name: string): Promise<void> {
    const before = (await jobStates(name)).length;
    expect(await deps.jobs.enqueue(name), `encolar ${name}`).toEqual(expect.any(String));
    await until(async () => {
      const states = await jobStates(name);
      return states.length > before && states.every((state) => state === "completed");
    }, 20_000, `${name} se completa`);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_corejobs");
    dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-jobs-"));
    deps = await bootstrap(registry, env());
    home = await createTestHousehold({ name: "Casa" });
    other = await createTestHousehold({ name: "Otra casa" });
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it("el arranque declara los trabajos del núcleo, con su programación, y los que traigan los manifiestos de los módulos", async () => {
    expect(deps.jobs.jobs.map((job) => [job.name, job.cron])).toEqual([
      ["core.attachments.purge", "30 4 * * *"],
      ["core.maintenance.cleanup", "17 * * * *"],
      ["core.events.dispatch", "* * * * *"],
      ["core.export.run", "* * * * *"],
      // Ficheros de los hogares borrados (RF-NUC-28).
      ["core.household.purgeFiles", "37 * * * *"],
      ["core.household.removeDue", "7 * * * *"],
      ["core.reminders.scan", "*/5 * * * *"],
      // Registro de cambios de la sincronización (RF-NUC-161).
      ["core.sync.prune", "50 4 * * *"],
      // Actividad antigua (RF-NUC-114).
      ["core.activity.prune", "10 5 * * *"],
      // Importes que un módulo desactivado o retirado no recibió (RF-NUC-128).
      ["core.costs.sync", "15 4 * * *"],
      ["core.backup.run", "0 3 * * *"],
      // Administración (RF-NUC-05 y RF-NUC-133): latido del trabajador y copia a petición.
      ["core.worker.heartbeat", "* * * * *"],
      ["core.backup.manual", undefined],
      // Avisos push (RF-NUC-91; FOGARR_PUSH=expo por defecto): entrega, recibos y aviso de prueba.
      ["core.notifications.deliver", "* * * * *"],
      ["core.notifications.receipts", "*/15 * * * *"],
      ["core.notifications.testPush", undefined],
      // Las entregas de los eventos que consumen los módulos: Gastos, su propia petición de leer
      // un ticket en segundo plano (RF-GAS-75 CA2) y el borrado de un adjunto (suelta el ticket),
      // Listas, `core.member.left` (RF-LIS-15 CA5), y Mantenimiento, lo que le pasa a sus
      // recordatorios, a sus costes y a sus miembros (docs/spec/06-mantenimiento.md, apartado 9).
      ["event.expenses.receiptScan.requested.expenses", undefined],
      ["event.core.attachment.deleted.expenses", undefined],
      // Gastos: tutores (RF-GAS-19 CA5) y propuestas al saldar cuentas (RF-GAS-42).
      ["event.core.member.left.expenses", undefined],
      ["event.core.member.joined.expenses", undefined],
      ["event.core.household.statusChanged.expenses", undefined],
      // Y lo que puede hacer que un presupuesto llegue a un umbral (RF-GAS-50 CA2).
      ["event.expenses.expense.created.expenses", undefined],
      ["event.expenses.expense.updated.expenses", undefined],
      ["event.expenses.import.completed.expenses", undefined],
      ["event.expenses.budget.changed.expenses", undefined],
      ["event.expenses.category.deleted.expenses", undefined],
      ["event.core.member.left.lists", undefined],
      // La tarea de una lista, al completar su recordatorio (RF-LIS-23).
      ["event.core.reminder.completed.lists", undefined],
      // Y suelta la foto de un elemento que se borra en el núcleo (RF-LIS-28).
      ["event.core.attachment.deleted.lists", undefined],
      ["event.core.reminder.completed.pets", undefined],
      ["event.core.reminder.skipped.pets", undefined],
      ["event.core.reminder.unconfirmed.pets", undefined],
      ["event.core.member.left.pets", undefined],
      ["event.core.reminder.completed.vehicles", undefined],
      ["event.core.cost.updated.vehicles", undefined],
      ["event.core.member.left.vehicles", undefined],
      ["event.core.reminder.completed.maintenance", undefined],
      ["event.core.reminder.skipped.maintenance", undefined],
      ["event.core.cost.updated.maintenance", undefined],
      ["event.core.member.left.maintenance", undefined],
      // De los módulos: Gastos materializa sus series recurrentes cada hora (RF-GAS-51).
      ["expenses.recurring.materialize", "5 * * * *"],
      // Borra las respuestas antiguas del lector de tickets (RF-GAS-30 CA1b) y repasa los presupuestos (RF-GAS-50 CA2).
      ["expenses.receiptScans.purge", "20 4 * * *"],
      ["expenses.budgets.sweep", "0 9 * * *"],
      // Listas: tope de artículos frecuentes (RF-LIS-20).
      ["lists.history.prune", "45 4 * * *"],
      ["lists.recurrence.run", "*/15 * * * *"],
      ["pets.medication.sweep", "30 3 * * *"],
      ["pets.supply.forecast", "0 4 * * *"],
      ["vehicles.reminders.sync", "30 4 * * *"],
      ["vehicles.odometer.nudge", "0 9 * * 1"],
      // Y Mantenimiento rehace los recordatorios que falten o sobren.
      ["maintenance.reminders.reconcile", "35 3 * * *"],
    ]);
    // FOGARR_BACKUP_CRON y `off`.
    expect(coreJobs(env({ FOGARR_BACKUP_CRON: "15 2 * * 0" })).find((job) => job.name === "core.backup.run")?.cron).toBe("15 2 * * 0");
    expect(coreJobs(env({ FOGARR_BACKUP_CRON: "off" })).find((job) => job.name === "core.backup.run")?.cron).toBeUndefined();

    // Un módulo declara los suyos en su manifiesto: el núcleo los recibe por el registro
    // (aquí se sustituyen los del primer módulo, Gastos, por uno de prueba).
    const [first, ...rest] = registry.manifests;
    if (!first) throw new Error("no hay módulos");
    const moduleJob = { name: `${first.descriptor.id}.demo.tick`, cron: "*/10 * * * *", handler: async () => async () => {} };
    const withModuleJob = await bootstrap({ ...registry, manifests: [{ ...first, jobs: [moduleJob] }, ...rest] }, env());
    expect(withModuleJob.jobs.jobs.map((job) => job.name)).toEqual(["core.attachments.purge", "core.maintenance.cleanup", "core.events.dispatch", "core.export.run", "core.household.purgeFiles", "core.household.removeDue", "core.reminders.scan", "core.sync.prune", "core.activity.prune", "core.costs.sync", "core.backup.run", "core.worker.heartbeat", "core.backup.manual", "core.notifications.deliver", "core.notifications.receipts", "core.notifications.testPush", "event.expenses.receiptScan.requested.expenses", "event.core.attachment.deleted.expenses", "event.core.member.left.expenses", "event.core.member.joined.expenses", "event.core.household.statusChanged.expenses", "event.expenses.expense.created.expenses", "event.expenses.expense.updated.expenses", "event.expenses.import.completed.expenses", "event.expenses.budget.changed.expenses", "event.expenses.category.deleted.expenses", "event.core.member.left.lists", "event.core.reminder.completed.lists", "event.core.attachment.deleted.lists", "event.core.reminder.completed.pets", "event.core.reminder.skipped.pets", "event.core.reminder.unconfirmed.pets", "event.core.member.left.pets", "event.core.reminder.completed.vehicles", "event.core.cost.updated.vehicles", "event.core.member.left.vehicles", "event.core.reminder.completed.maintenance", "event.core.reminder.skipped.maintenance", "event.core.cost.updated.maintenance", "event.core.member.left.maintenance", moduleJob.name, "lists.history.prune", "lists.recurrence.run", "pets.medication.sweep", "pets.supply.forecast", "vehicles.reminders.sync", "vehicles.odometer.nudge", "maintenance.reminders.reconcile"]);

    // Y una suscripción a un evento es un trabajo más: `event.<evento>.<módulo>`.
    const subscription = { event: "core.member.left", handler: async () => async () => {} };
    const withSubscription = await bootstrap({ ...registry, manifests: [{ ...first, consumes: [subscription] }, ...rest] }, env());
    expect(withSubscription.jobs.jobs.map((job) => job.name)).toContain(`event.core.member.left.${first.descriptor.id}`);
    // El arranque anterior dejó el bus configurado con esa suscripción: se restaura el real.
    await bootstrap(registry, env());
  });

  it("si la cola no puede arrancar, el servidor sigue atendiendo HTTP y la cola arranca cuando puede", async () => {
    await sabotageJobsSchema(true);
    const app = createApp(deps);
    await expect(deps.jobs.start()).resolves.toBeUndefined();
    expect(deps.jobs.status()).toBe("failed");
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", db: "ok" });
    expect((await app.request("/api/v1/meta")).status).toBe(200);
    // Con la cola caída, encolar no lanza: devuelve `null`.
    expect(await deps.jobs.enqueue("core.maintenance.cleanup")).toBeNull();

    // Arreglado el esquema, un arranque nuevo funciona (en el servidor lo hace el reintento periódico).
    await deps.jobs.stop();
    await sabotageJobsSchema(false);
    await deps.jobs.start();
    expect(deps.jobs.status()).toBe("running");
  }, 30_000);

  describe("RF-NUC-74: el trabajo core.attachments.purge elimina del disco y de la base de datos solo lo que toca", () => {
    it("purga huérfanos de más de 24 h y borrados de más de 30 días, con su miniatura; nunca un adjunto enlazado; y es idempotente", async () => {
      const linkedOld = await attachment({ household: home, ageMs: 400 * DAY, linked: true });
      const linkedPdf = await attachment({ household: other, ageMs: 90 * DAY, linked: true, kind: "pdf" });
      const orphanOld = await attachment({ household: home, ageMs: 25 * HOUR });
      const orphanOtherHome = await attachment({ household: other, ageMs: 3 * DAY, kind: "pdf" });
      const orphanFresh = await attachment({ household: home, ageMs: 23 * HOUR });
      const deletedOld = await attachment({ household: home, ageMs: 60 * DAY, deletedAgoMs: 31 * DAY, linked: true });
      const deletedRecent = await attachment({ household: home, ageMs: 60 * DAY, deletedAgoMs: 29 * DAY, linked: true });
      // Un huérfano cuyo fichero ya no está en disco: no rompe la purga.
      const orphanNoFile = await attachment({ household: home, ageMs: 2 * DAY, files: false });
      // Área temporal de subidas: un resto de hace dos horas y una subida en curso.
      const tmp = path.join(attachmentsRoot(), ".tmp");
      mkdirSync(tmp, { recursive: true });
      writeFileSync(path.join(tmp, "resto-viejo"), "x");
      utimesSync(path.join(tmp, "resto-viejo"), new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR));
      writeFileSync(path.join(tmp, "subida-en-curso"), "x");

      await runJob("core.attachments.purge");

      const kept = [linkedOld, linkedPdf, orphanFresh, deletedRecent];
      expect(await attachmentIds()).toEqual(kept.map((item) => item.id).sort());
      expect(onDisk()).toEqual(
        [".tmp/subida-en-curso", linkedOld.key, thumbOf(linkedOld.key), linkedPdf.key, orphanFresh.key, thumbOf(orphanFresh.key), deletedRecent.key, thumbOf(deletedRecent.key)].sort(),
      );
      for (const gone of [orphanOld, orphanOtherHome, deletedOld, orphanNoFile]) {
        expect(existsSync(fileOf(gone.key)), gone.key).toBe(false);
        expect(existsSync(fileOf(thumbOf(gone.key)))).toBe(false);
      }
      // El enlace del adjunto borrado se va con él; los de los adjuntos vivos siguen.
      const links = await integrationDb().selectFrom("core_attachment_link").select("attachmentId").execute();
      expect(links.map((row) => row.attachmentId).sort()).toEqual([linkedOld.id, linkedPdf.id, deletedRecent.id].sort());

      // Idempotente: repetirlo no borra nada más.
      const before = { rows: await attachmentIds(), files: onDisk() };
      await runJob("core.attachments.purge");
      expect({ rows: await attachmentIds(), files: onDisk() }).toEqual(before);
    }, 60_000);
  });

  describe("RF-NUC-160 (caducidad): core.maintenance.cleanup borra las filas caducadas y solo esas", () => {
    it("claves de idempotencia de más de 30 días, ventanas viejas del límite de peticiones y sesiones y verificaciones vencidas", async () => {
      const db = integrationDb();
      const now = Date.now();
      const ago = (ms: number) => new Date(now - ms);
      await db.deleteFrom("core_rate_limit").execute();
      await db
        .insertInto("core_idempotency_key")
        .values([
          { householdId: home.householdId, key: "vieja", route: "attachments.upload", responseStatus: 201, createdAt: ago(31 * DAY) },
          { householdId: home.householdId, key: "reciente", route: "attachments.upload", responseStatus: 201, createdAt: ago(29 * DAY) },
        ])
        .execute();
      await db
        .insertInto("core_rate_limit")
        .values([
          { key: "sign-in:vieja", windowStart: ago(49 * HOUR), count: 3 },
          { key: "sign-in:anterior", windowStart: ago(47 * HOUR), count: 3 },
          { key: "sign-in:actual", windowStart: ago(60_000), count: 1 },
        ])
        .execute();
      await db
        .insertInto("core_session")
        .values([
          { id: "s-vencida", userId: home.userId, token: `t-${createId()}`, expiresAt: ago(60_000) },
          { id: "s-viva", userId: home.userId, token: `t-${createId()}`, expiresAt: new Date(now + DAY) },
        ])
        .execute();
      await db
        .insertInto("core_verification")
        .values([
          { id: "v-vencida", identifier: "reset:a", value: home.userId, expiresAt: ago(60_000) },
          { id: "v-viva", identifier: "reset:b", value: home.userId, expiresAt: new Date(now + HOUR) },
        ])
        .execute();

      await runJob("core.maintenance.cleanup");

      expect((await db.selectFrom("core_idempotency_key").select("key").execute()).map((row) => row.key)).toEqual(["reciente"]);
      expect((await db.selectFrom("core_rate_limit").select("key").orderBy("key").execute()).map((row) => row.key)).toEqual(["sign-in:actual", "sign-in:anterior"]);
      expect((await db.selectFrom("core_session").select("id").execute()).map((row) => row.id)).toEqual(["s-viva"]);
      expect((await db.selectFrom("core_verification").select("id").execute()).map((row) => row.id)).toEqual(["v-viva"]);

      // Repetirlo no borra nada más.
      await runJob("core.maintenance.cleanup");
      expect((await db.selectFrom("core_session").select("id").execute()).map((row) => row.id)).toEqual(["s-viva"]);
      expect((await db.selectFrom("core_rate_limit").select("key").execute()).length).toBe(2);
    }, 60_000);
  });
});
