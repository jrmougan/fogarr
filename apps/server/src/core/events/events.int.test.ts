import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { EventDef, ModuleId } from "@fogarr/core/kernel";
import { tenantDb } from "@/core/db";
import { getPool, getRootDb } from "@/core/db/root";
import { createJobRunner, type JobRunner } from "@/core/jobs";
import type { EventDelivery } from "@/core/kernel";
import {
  createTestHousehold,
  integrationDatabaseAvailable,
  removeTestHouseholds,
  useFreshDatabase,
  type FreshDatabase,
  type TestHousehold,
} from "@/core/testing/integration";
import {
  configureEvents,
  dispatchPendingEvents,
  drainPendingEvents,
  emitFrom,
  eventJobName,
  eventJobs,
  eventsDispatchJob,
  EventError,
  type EventSource,
  type EventSubscriber,
} from "./index";

// El bus de eventos contra PostgreSQL REAL y pg-boss de verdad: lo que promete
// (02-arquitectura-modular.md, apartado 6.11) se comprueba mirando la base de datos.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`no ha ocurrido a tiempo: ${what}`);
    await sleep(100);
  }
}

/** Eventos de prueba, con la forma de los de un descriptor de módulo. */
const EVENTS: EventDef[] = [
  { name: "lists.list.created", schema: z.strictObject({ listId: z.string() }), audit: true },
  { name: "lists.item.checked", schema: z.strictObject({ itemId: z.string() }), audit: false },
];

describe.skipIf(!integrationDatabaseAvailable())("bus de eventos (PostgreSQL y pg-boss)", () => {
  let database: FreshDatabase;
  let home: TestHousehold;
  let other: TestHousehold;
  let runner: JobRunner | null = null;
  const logs: Array<{ level: string; payload: object; message: string }> = [];

  /** Configura el bus con estos suscriptores y, si se pide, arranca una cola real para ellos. */
  async function configure(subscribers: EventSubscriber[], options: { queue: boolean; disabledModules?: ModuleId[] }): Promise<void> {
    configureEvents({
      events: EVENTS,
      subscribers,
      // Sin cola en marcha, encolar devuelve `null` (lo mismo que `jobs.enqueue`).
      enqueue: async (job, payload) => (runner ? runner.enqueue(job, payload) : null),
      kickDelaysMs: [],
      disabledModules: options.disabledModules ?? [],
    });
    if (options.queue) await startQueue(subscribers);
  }

  async function startQueue(subscribers: EventSubscriber[]): Promise<void> {
    const log = (level: string) => (payload: object, message: string) => void logs.push({ level, payload, message });
    const started = createJobRunner({
      // Reintento inmediato: la prueba no espera los 30 s de producción.
      jobs: eventJobs(subscribers).map((job) => ({ ...job, retryDelaySeconds: 0 })),
      pool: () => ({ query: (text, values) => getPool().query(text, values) }),
      logger: { info: log("info"), warn: log("warn"), error: log("error") },
      pollingIntervalSeconds: 0.5,
      stopTimeoutMs: 2000,
    });
    await started.start();
    expect(started.status()).toBe("running");
    runner = started;
  }

  const source = (household: TestHousehold, db = tenantDb(getRootDb(), household.householdId)): EventSource => ({
    householdId: household.householdId,
    db,
    actor: { kind: "user", memberId: household.memberId },
    now: new Date(),
  });

  const activityOf = (household: TestHousehold) =>
    getRootDb().selectFrom("core_activity").selectAll().where("householdId", "=", household.householdId).orderBy("createdAt").orderBy("id").execute();
  const outboxOf = (household: TestHousehold) =>
    getRootDb().selectFrom("core_event_outbox").selectAll().where("householdId", "=", household.householdId).orderBy("consumer").execute();
  const nameOf = async (household: TestHousehold) =>
    (await getRootDb().selectFrom("core_member").select("displayName").where("id", "=", household.memberId).executeTakeFirstOrThrow()).displayName;
  const jobsOf = async (name: string) =>
    (await getPool().query<{ state: string; retry_count: number }>('SELECT state::text AS state, retry_count FROM "pgboss"."job" WHERE name = $1 ORDER BY created_on', [name])).rows;

  /** Una escritura cualquiera del hogar y, en la MISMA transacción, el evento. */
  async function renameAndEmit(household: TestHousehold, displayName: string, payload: unknown, fail = false): Promise<void> {
    await tenantDb(getRootDb(), household.householdId).transaction(async (tx) => {
      await tx.updateTable("core_member").set({ displayName }).where("id", "=", household.memberId).execute();
      await emitFrom(source(household, tx), "lists.list.created", payload, { ref: { moduleId: "lists", entityType: "list", entityId: String((payload as { listId?: unknown }).listId) } });
      if (fail) throw new Error("la escritura falla después de emitir");
    });
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_events");
  });

  // Cada prueba, con dos hogares nuevos: «home» (Listas y Gastos activos) y «other».
  const created: TestHousehold[] = [];
  async function households(): Promise<void> {
    home = await createTestHousehold({ modules: ["lists", "expenses"] });
    other = await createTestHousehold({ modules: ["lists", "expenses"] });
    created.push(home, other);
  }

  afterEach(async () => {
    await runner?.stop();
    runner = null;
    configureEvents({});
    await getRootDb().deleteFrom("core_event_outbox").execute();
    await removeTestHouseholds(created.splice(0));
    logs.length = 0;
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("RF-NUC-110: un evento emitido en una transacción que se deshace no deja actividad ni se entrega", async () => {
    await households();
    const received: EventDelivery[] = [];
    await configure([{ consumer: "expenses", event: "lists.list.created", mode: "job", handler: async () => async (delivery) => void received.push(delivery) }], { queue: true });

    await expect(renameAndEmit(home, "Cambiado", { listId: "lista_1" }, true)).rejects.toThrow("la escritura falla");
    expect(await nameOf(home)).toBe("Prueba");
    expect(await activityOf(home)).toEqual([]);
    expect(await outboxOf(home)).toEqual([]);

    // Ni el pase de entrega ni el trabajo de cada minuto encuentran nada que entregar.
    expect(await drainPendingEvents()).toBe(0);
    await (await eventsDispatchJob.handler())(null, { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date() });
    await sleep(1200);
    expect(received).toEqual([]);
    expect(await jobsOf(eventJobName("lists.list.created", "expenses"))).toEqual([]);
  }, 30_000);

  it("RF-NUC-110: un suscriptor que falla no rompe la escritura que emitió; se reintenta con la misma entrega y la actividad no se duplica", async () => {
    await households();
    const flaky: EventDelivery[] = [];
    const steady: EventDelivery[] = [];
    await configure(
      [
        {
          consumer: "expenses",
          event: "lists.list.created",
          mode: "job",
          handler: async () => async (delivery) => {
            flaky.push(delivery);
            if (flaky.length === 1) throw new Error("fallo del suscriptor");
          },
        },
        { consumer: "lists", event: "lists.list.created", mode: "job", handler: async () => async (delivery) => void steady.push(delivery) },
      ],
      { queue: true },
    );

    await renameAndEmit(home, "Cambiado", { listId: "lista_1" });
    // La escritura y su entrada de actividad existen ya, antes de entregar nada.
    expect(await nameOf(home)).toBe("Cambiado");
    expect((await activityOf(home)).map((row) => [row.event, row.actorMemberId, row.actorKind, row.refModule, row.refType, row.refId, row.summaryKey])).toEqual([
      ["lists.list.created", home.memberId, "user", "lists", "list", "lista_1", "lists.activity.list.created"],
    ]);
    const pending = await outboxOf(home);
    expect(pending.map((row) => row.consumer)).toEqual(["expenses", "lists"]);

    expect(await dispatchPendingEvents()).toEqual({ dispatched: 2, queueDown: false, more: false });
    expect(await outboxOf(home)).toEqual([]);
    await until(() => flaky.length === 2 && steady.length === 1, 20_000, "el reintento del suscriptor que falla");

    // El reintento es LA MISMA entrega (mismo identificador y payload) y el otro suscriptor recibe una sola.
    expect(flaky.map((delivery) => delivery.id)).toEqual([pending[0]?.id, pending[0]?.id]);
    expect(steady.map((delivery) => delivery.id)).toEqual([pending[1]?.id]);
    expect(flaky[1]).toMatchObject({ event: "lists.list.created", householdId: home.householdId, payload: { listId: "lista_1" }, actor: { kind: "user", memberId: home.memberId } });
    await until(async () => (await jobsOf(eventJobName("lists.list.created", "expenses")))[0]?.state === "completed", 10_000, "el trabajo reintentado termina");
    expect(await jobsOf(eventJobName("lists.list.created", "expenses"))).toEqual([{ state: "completed", retry_count: 1 }]);

    // Reintentar no vuelve a auditar ni a tocar la escritura.
    expect(await activityOf(home)).toHaveLength(1);
    expect(await nameOf(home)).toBe("Cambiado");
    // El registro del trabajo fallido lleva el nombre y el intento: nunca el payload.
    expect(JSON.stringify(logs)).not.toContain("lista_1");
  }, 40_000);

  it("RF-NUC-110 (`audit: false`): una emisión puede omitir la actividad de un evento auditado (una lista privada, docs/spec/03-listas.md 9.1); los suscriptores la reciben igual y sin suscriptores no deja nada", async () => {
    await households();
    const emitQuiet = (household: TestHousehold, listId: string) =>
      tenantDb(getRootDb(), household.householdId).transaction(async (tx) => {
        await emitFrom(source(household, tx), "lists.list.created", { listId }, { ref: { moduleId: "lists", entityType: "list", entityId: listId }, audit: false });
      });
    await configure([], { queue: false });
    await emitQuiet(home, "privada_1");
    expect(await activityOf(home)).toEqual([]);
    expect(await outboxOf(home)).toEqual([]);

    await configure([{ consumer: "expenses", event: "lists.list.created", mode: "job", handler: async () => async () => {} }], { queue: false });
    await emitQuiet(home, "privada_2");
    expect(await activityOf(home)).toEqual([]);
    expect((await outboxOf(home)).map((row) => row.consumer)).toEqual(["expenses"]);
    // Sin la opción, manda el descriptor.
    await renameAndEmit(home, "Cambiado", { listId: "lista_1" });
    expect((await activityOf(home)).map((row) => row.refId)).toEqual(["lista_1"]);
  });

  it("con la cola parada las entregas esperan en la tabla y salen cuando la cola vuelve; la actividad ya estaba escrita", async () => {
    await households();
    const received: EventDelivery[] = [];
    const subscribers: EventSubscriber[] = [{ consumer: "expenses", event: "lists.list.created", mode: "job", handler: async () => async (delivery) => void received.push(delivery) }];
    await configure(subscribers, { queue: false });

    await renameAndEmit(home, "Cambiado", { listId: "lista_1" });
    expect(await activityOf(home)).toHaveLength(1);
    expect(await dispatchPendingEvents()).toEqual({ dispatched: 0, queueDown: true, more: false });
    expect(await outboxOf(home)).toHaveLength(1);

    await startQueue(subscribers);
    // Lo recoge el trabajo `core.events.dispatch` (aquí, su manejador a mano).
    await (await eventsDispatchJob.handler())(null, { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date() });
    expect(await outboxOf(home)).toEqual([]);
    await until(() => received.length === 1, 15_000, "la entrega pendiente");
    expect(await activityOf(home)).toHaveLength(1);
  }, 40_000);

  it("un suscriptor `inline` que falla se registra, no se reintenta y no afecta a quien emitió", async () => {
    await households();
    let calls = 0;
    await configure(
      [
        {
          consumer: "expenses",
          event: "lists.item.checked",
          mode: "inline",
          handler: async () => async () => {
            calls += 1;
            throw new Error("fallo en línea");
          },
        },
      ],
      { queue: false },
    );
    await emitFrom(source(home), "lists.item.checked", { itemId: "item_1" });
    // Evento sin `audit`: no deja actividad, solo la entrega pendiente.
    expect(await activityOf(home)).toEqual([]);
    expect(await outboxOf(home)).toHaveLength(1);
    expect(await dispatchPendingEvents()).toEqual({ dispatched: 1, queueDown: false, more: false });
    expect(calls).toBe(1);
    expect(await drainPendingEvents()).toBe(0);
    expect(calls).toBe(1);
  });

  it("RNF-NUC-01 (entrega de eventos): el suscriptor recibe un cliente acotado al hogar del evento y no se ejecuta donde su módulo no está activo", async () => {
    await households();
    const seen: Array<{ householdId: string; members: string[] }> = [];
    const subscribers: EventSubscriber[] = [
      {
        consumer: "expenses",
        event: "lists.list.created",
        mode: "inline",
        handler: async () => async (delivery) => {
          const members = await delivery.db.selectFrom("core_member").select("id").execute();
          seen.push({ householdId: delivery.householdId, members: members.map((member) => member.id) });
        },
      },
      // «Mascotas» no está activo en estos hogares: su suscripción no se ejecuta.
      { consumer: "pets", event: "lists.list.created", mode: "inline", handler: async () => async () => void seen.push({ householdId: "pets", members: [] }) },
    ];
    await configure(subscribers, { queue: false });
    await renameAndEmit(home, "Uno", { listId: "lista_1" });
    await renameAndEmit(other, "Otro", { listId: "lista_2" });
    expect(await drainPendingEvents()).toBe(4);
    expect(seen).toEqual(
      expect.arrayContaining([
        { householdId: home.householdId, members: [home.memberId] },
        { householdId: other.householdId, members: [other.memberId] },
      ]),
    );
    expect(seen).toHaveLength(2);
    // La actividad de cada hogar solo tiene lo suyo.
    expect((await activityOf(home)).map((row) => row.refId)).toEqual(["lista_1"]);
    expect((await activityOf(other)).map((row) => row.refId)).toEqual(["lista_2"]);
  });

  it("RF-NUC-55, RF-NUC-58 (módulo retirado de la instancia): sus entregas esperan, también la que ya estaba en la cola, y salen una vez cuando el módulo vuelve; las de los demás no se detienen", async () => {
    await households();
    const seen: Array<[string, string]> = [];
    const received: EventDelivery[] = [];
    const subscriber = (consumer: ModuleId, mode: "job" | "inline"): EventSubscriber => ({
      consumer,
      event: "lists.list.created",
      mode,
      handler: async () => async (delivery) => {
        seen.push([consumer, (delivery.payload as { listId: string }).listId]);
        received.push(delivery);
      },
    });
    const subscribers = [subscriber("expenses", "job"), subscriber("lists", "inline")];
    await configure(subscribers, { queue: false, disabledModules: ["expenses"] });
    await renameAndEmit(home, "Uno", { listId: "lista_1" });
    // `other` tiene Gastos desactivado: al volver el módulo, esa entrega se descarta como siempre.
    await getRootDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", other.householdId).where("moduleId", "=", "expenses").execute();
    await renameAndEmit(other, "Otro", { listId: "lista_2" });
    expect(await dispatchPendingEvents()).toEqual({ dispatched: 2, queueDown: false, more: false });
    expect(seen.map(([consumer]) => consumer)).toEqual(["lists", "lists"]);
    expect((await outboxOf(home)).map((row) => row.consumer)).toEqual(["expenses"]);

    // Un trabajo encolado antes de retirarlo: vuelve a la tabla con la misma entrega, aunque se repita.
    const [queued] = eventJobs(subscribers);
    const data = { deliveryId: "entrega_antigua", householdId: home.householdId, event: "lists.list.created", payload: { listId: "lista_0" }, actorKind: "user", actorMemberId: home.memberId, occurredAt: "2026-12-01T10:00:00.000Z" };
    const run = { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date() };
    for (let times = 0; times < 2; times += 1) await (await queued!.handler())(data, run);
    await (await queued!.handler())({ ...data, deliveryId: "entrega_de_otro", householdId: other.householdId, actorMemberId: other.memberId }, run);
    expect((await outboxOf(home)).map((row) => row.id)).toContain("entrega_antigua");
    expect(await outboxOf(home)).toHaveLength(2);
    expect(seen).toHaveLength(2);

    seen.length = 0;
    received.length = 0;
    await configure(subscribers, { queue: true });
    await drainPendingEvents();
    await until(() => seen.length === 2, 15_000, "las entregas que esperaban");
    await sleep(700);
    expect(seen.map(([, listId]) => listId).sort()).toEqual(["lista_0", "lista_1"]);
    expect(received.find((delivery) => delivery.id === "entrega_antigua")).toMatchObject({ actor: { kind: "user", memberId: home.memberId }, occurredAt: new Date("2026-12-01T10:00:00.000Z") });
    expect([...(await outboxOf(home)), ...(await outboxOf(other))]).toEqual([]);
  }, 40_000);

  it("RF-NUC-110: un payload que no cumple su esquema (un campo de más) o un evento sin declarar lanzan, deshacen la escritura y no enseñan los valores", async () => {
    await households();
    await configure([], { queue: false });
    const secret = "tok_SECRETO_1234567890";
    const failure = await renameAndEmit(home, "Cambiado", { listId: "lista_1", token: secret }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EventError);
    expect(String((failure as Error).message)).not.toContain(secret);
    expect(await nameOf(home)).toBe("Prueba");
    expect(await activityOf(home)).toEqual([]);

    // Los eventos del núcleo son estrictos: una invitación no puede llevar su token.
    await expect(
      emitFrom(source(home), "core.invite.created", { inviteId: "inv_1", kind: "MEMBER", role: "MEMBER", token: secret } as never),
    ).rejects.toBeInstanceOf(EventError);
    await expect(emitFrom(source(home), "lists.nadie.loDeclaro", {})).rejects.toThrow("Evento no declarado");
    expect(await activityOf(home)).toEqual([]);
  });

  it("RF-NUC-110: el cliente acotado solo deja insertar en la actividad: ni `update` ni `delete`", async () => {
    await households();
    await configure([], { queue: false });
    await renameAndEmit(home, "Cambiado", { listId: "lista_1" });
    const db = tenantDb(getRootDb(), home.householdId);
    await expect(db.updateTable("core_activity").set({ summaryKey: "otra" }).execute()).rejects.toThrow("solo inserción");
    await expect(db.deleteFrom("core_activity").execute()).rejects.toThrow("solo inserción");
    expect((await activityOf(home)).map((row) => row.summaryKey)).toEqual(["lists.activity.list.created"]);
  });
});
