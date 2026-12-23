import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { Asset, Intervention, Property, Task } from "@fogarr/module-maintenance/domain/types";
import { followCostUpdated } from "@/core/costs";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import type { ExportSink } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { withoutGenerated } from "@/core/testing/generated";

// Intervenciones, su coste, el inicio, la agenda y la exportación de Mantenimiento contra
// PostgreSQL REAL (docs/spec/06-mantenimiento.md, apartado 3.8 y siguientes). Cada persona entra por
// la API con su clave; cada prueba trabaja en un hogar nuevo, con Gastos activo salvo que se diga.

const TZ = "Europe/Madrid";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

type Out = InferContractRouterOutputs<typeof maintenanceContract>;
type InterventionDetail = Out["interventions"]["get"];
type CompleteTaskOutput = Out["tasks"]["complete"];
type Overview = Out["overview"]["get"];

interface Reply<T = Record<string, unknown>> {
  status: number;
  json: T;
}
type Page = { items: Intervention[]; nextCursor: string | null; totalCostCents: number | null; currency: string };

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: intervenciones y costes (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-maintenance-interventions-"));
  const people = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_man_interventions");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const today = () => todayIn(TZ, new Date());
  const day = (days: number) => addToPlainDate(today(), { days });

  async function send<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown, householdId = person.householdId): Promise<Reply<T>> {
    const form = body instanceof FormData;
    const response = await app.request(`/api/v1/households/${householdId}${rest}`, {
      method,
      headers: { authorization: `Bearer ${person.key}`, ...(body === undefined || form ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as T };
  }
  async function ok<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown): Promise<T> {
    const reply = await send<T>(person, method, rest, body);
    expect(reply.status, `${method} ${rest}: ${JSON.stringify(reply.json)}`).toBeLessThan(300);
    return reply.json;
  }
  const M = (rest: string) => `/maintenance${rest}`;

  /** Hogar con Ana (OWNER), una vivienda y una caldera. */
  async function newHome(modules: readonly string[] = ["expenses", "maintenance"]) {
    const ana = await people.household({ modules });
    const property = await ok<Property>(ana, "POST", M("/properties"), { name: "Piso" });
    const asset = await ok<Asset>(ana, "POST", M("/assets"), { name: "Caldera", propertyId: property.id });
    const join = (role: MemberRole) => people.join(ana.householdId, role, role);
    return { ana, property, asset, join, homeId: ana.householdId };
  }
  const record = (person: McpPerson, body: Record<string, unknown>) => ok<InterventionDetail>(person, "POST", M("/interventions"), { title: "Cambio del vaso", ...body });
  const read = (person: McpPerson, id: string) => ok<InterventionDetail>(person, "GET", M(`/interventions/${id}`));

  async function upload(person: McpPerson, name = "factura.pdf"): Promise<string> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PDF)], name, { type: "application/pdf" }));
    return String((await ok(person, "POST", "/attachments", form))["id"]);
  }

  const costRow = (id: string) => integrationDb().selectFrom("core_cost").selectAll().where("sourceId", "=", id).executeTakeFirst();
  const expensesFrom = (id: string) => integrationDb().selectFrom("expenses_expense").selectAll().where("originId", "=", id).execute();
  const activity = async (homeId: string) =>
    (await integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", homeId).where("event", "like", "maintenance.intervention.%").orderBy("createdAt").execute());
  /** Entrega de `core.cost.updated` tal como la haría el bus: la cola no está en marcha. */
  const deliverCost = (homeId: string, interventionId: string, amountCents: number) =>
    followCostUpdated("maintenance")({
      id: "entrega",
      event: "core.cost.updated",
      householdId: homeId,
      payload: { source: { moduleId: "maintenance", entityType: "intervention", entityId: interventionId }, amountCents, origin: "PROVIDER" },
      actor: { kind: "user", memberId: null },
      occurredAt: new Date(),
      db: tenantDb(integrationDb(), homeId),
      now: new Date(),
    });

  it("RF-MAN-20, RF-MAN-39, RF-MAN-41 (criterio de salida, con Gastos): una tarea periódica genera su recordatorio, se completa y deja intervención y coste enlazado a un gasto", async () => {
    const { ana, asset, homeId } = await newHome();
    const task = await ok<Task>(ana, "POST", M("/tasks"), { title: "Revisar la caldera", assetId: asset.id, dueDate: today(), recurrence: { unit: "YEAR", every: 1, anchor: "DUE" } });
    const reminders = () => ok<{ items: Array<{ id: string; dueDate: string }> }>(ana, "GET", `/reminders?refModule=maintenance&refType=task&refId=${task.id}`);
    const [reminder] = (await reminders()).items;
    expect(reminder).toMatchObject({ dueDate: today() });

    const done = await ok<CompleteTaskOutput>(ana, "POST", M(`/tasks/${task.id}/complete`), { occurrenceSeq: task.occurrenceSeq, cost: { amountCents: 9500 } });
    expect(done.intervention).toMatchObject({ kind: "TASK_COMPLETION", title: "Revisar la caldera", assetId: asset.id, taskId: task.id, performedOn: today(), performedByMemberId: ana.memberId, costCents: 9500 });
    const next = addToPlainDate(today(), { years: 1 });
    expect(done.task.nextDueDate).toBe(next);

    // El recordatorio visto está hecho y hay UNO nuevo, para el año que viene.
    const old = await integrationDb().selectFrom("core_reminder").select(["status", "completedOn"]).where("id", "=", reminder?.id ?? "").executeTakeFirstOrThrow();
    expect(old).toEqual({ status: "DONE", completedOn: today() });
    expect((await reminders()).items.map((item) => item.dueDate)).toEqual([next]);

    // El coste está enlazado y el gasto dice de dónde viene, con la categoría Hogar.
    const cost = await costRow(done.intervention.id);
    expect(cost).toMatchObject({ amountCents: 9500, status: "LINKED", subjectType: "asset", subjectId: asset.id, categoryHint: "home", paidByMemberId: ana.memberId });
    const [expense] = await expensesFrom(done.intervention.id);
    expect(expense).toMatchObject({ id: cost?.providerRefId, amountCents: 9500, date: today(), originModule: "maintenance", originType: "intervention" });
    const category = await integrationDb().selectFrom("expenses_category").select("key").where("id", "=", expense?.categoryId ?? "").executeTakeFirstOrThrow();
    expect(category.key).toBe("home");
    expect(await verifyHouseholdLedger(integrationDb(), homeId)).toEqual([]);

    // Y la ficha del elemento lo cuenta: en el historial y en lo gastado.
    const history = await ok<{ items: Array<{ type: string; intervention: Intervention }> }>(ana, "GET", M(`/assets/${asset.id}/history`));
    expect(history.items.map((entry) => [entry.type, entry.intervention.id])).toEqual([["INTERVENTION", done.intervention.id]]);
    expect((await ok<Asset>(ana, "GET", M(`/assets/${asset.id}`))).costs).toMatchObject({ totalCents: 9500 });
  });

  it("RF-MAN-39: sin más datos es de hoy, de la vivienda por defecto y la hizo quien la apunta; con un contacto, nadie del hogar", async () => {
    const { ana, property, homeId } = await newHome();
    const plain = await record(ana, { title: "Pintar" });
    expect(plain).toMatchObject({ propertyId: property.id, assetId: null, kind: "OTHER", performedOn: today(), performedByMemberId: ana.memberId, costCents: null, cost: null, contactId: null });
    const contact = await ok(ana, "POST", "/contacts", { name: "Fontanería Ruiz", kinds: ["plumber"] });
    const pro = await record(ana, { title: "Fuga", kind: "REPAIR", contactId: contact["id"] });
    expect(pro).toMatchObject({ performedByMemberId: null, contact: { name: "Fontanería Ruiz" } });
    expect((await activity(homeId)).map((row) => row.event)).toEqual(["maintenance.intervention.recorded", "maintenance.intervention.recorded"]);
  });

  it("RF-MAN-39 (validación): una fecha futura, un tipo reservado o un elemento de otra vivienda no se admiten; un elemento retirado, sí", async () => {
    const { ana, asset } = await newHome();
    const other = await ok<Property>(ana, "POST", M("/properties"), { name: "Pueblo" });
    const attempt = async (body: Record<string, unknown>) => (await send(ana, "POST", M("/interventions"), { title: "x", ...body })).status;
    expect(await attempt({ performedOn: day(3) })).toBe(422);
    expect(await attempt({ kind: "TASK_COMPLETION" })).toBe(400);
    expect(await attempt({ assetId: asset.id, propertyId: other.id })).toBe(422);
    expect(await attempt({ performedByMemberId: createId() })).toBe(422);
    await ok(ana, "POST", M(`/assets/${asset.id}/retire`), { retiredOn: today() });
    expect((await record(ana, { assetId: asset.id, performedOn: day(-40) })).assetId).toBe(asset.id);
    // En una vivienda archivada no se apunta nada, y se dice por qué.
    await ok(ana, "POST", M(`/properties/${other.id}/archive`), {});
    const archived = await send(ana, "POST", M("/interventions"), { title: "x", propertyId: other.id });
    expect([archived.status, archived.json["code"]]).toEqual([409, "PROPERTY_ARCHIVED"]);
  });

  it("RF-MAN-39, RF-MAN-40: la lista va de lo último a lo más antiguo, pagina, filtra y su total es el del filtro entero", async () => {
    const { ana, asset } = await newHome();
    for (let index = 0; index < 5; index += 1) await record(ana, { title: `Trabajo ${index}`, performedOn: day(-index), ...(index < 3 ? { assetId: asset.id } : { kind: "REPAIR" }), cost: { amountCents: 1000 + index, createExpense: false } });
    const first = await ok<Page>(ana, "GET", M("/interventions?limit=2"));
    expect(first.items.map((item) => item.title)).toEqual(["Trabajo 0", "Trabajo 1"]);
    expect(first.totalCostCents).toBe(5010);
    const second = await ok<Page>(ana, "GET", M(`/interventions?limit=2&cursor=${first.nextCursor}`));
    expect(second.items.map((item) => item.title)).toEqual(["Trabajo 2", "Trabajo 3"]);
    expect(await ok<Page>(ana, "GET", M("/interventions?kind=REPAIR"))).toMatchObject({ totalCostCents: 2007, items: [{ title: "Trabajo 3" }, { title: "Trabajo 4" }] });
    expect(await ok<Page>(ana, "GET", M(`/interventions?assetId=${asset.id}&from=${day(-1)}&to=${day(-1)}`))).toMatchObject({ totalCostCents: 1001, items: [{ title: "Trabajo 1" }], nextCursor: null });
    expect(await ok<Page>(ana, "GET", M(`/interventions?taskId=${createId()}`))).toMatchObject({ items: [], totalCostCents: 0 });
    const history = await ok<{ items: unknown[]; nextCursor: string | null }>(ana, "GET", M(`/assets/${asset.id}/history?limit=2`));
    expect(history.items).toHaveLength(2);
    const rest = await ok<{ items: unknown[]; nextCursor: string | null }>(ana, "GET", M(`/assets/${asset.id}/history?limit=2&cursor=${history.nextCursor}`));
    expect(rest).toMatchObject({ items: [{ intervention: { title: "Trabajo 2" } }], nextCursor: null });
  });

  it("RF-MAN-41 (a): el coste sin gasto, con `createExpense: false` o sin Gastos, queda desenlazado", async () => {
    const { ana, property } = await newHome();
    const loose = await record(ana, { cost: { amountCents: 500, createExpense: false } });
    expect(await costRow(loose.id)).toMatchObject({ status: "UNLINKED", subjectType: "property", subjectId: property.id });
    expect(await expensesFrom(loose.id)).toEqual([]);
    const alone = await newHome(["maintenance"]);
    const created = await record(alone.ana, { cost: { amountCents: 700 } });
    expect(created).toMatchObject({ costCents: 700, cost: { amountCents: 700 } });
    expect(await expensesFrom(created.id)).toEqual([]);
  });

  it("RF-MAN-41 (b): editar el importe, la fecha o el título aquí cambia el gasto; `null` quita el coste y su gasto", async () => {
    const { ana, homeId } = await newHome();
    const { id } = await record(ana, { cost: { amountCents: 4000 } });
    const edit = (body: Record<string, unknown>) => ok<InterventionDetail>(ana, "PATCH", M(`/interventions/${id}`), body);
    expect(await edit({ title: "Vaso nuevo", cost: { amountCents: 4500, date: day(-2) } })).toMatchObject({ title: "Vaso nuevo", costCents: 4500 });
    expect(await expensesFrom(id)).toMatchObject([{ amountCents: 4500, date: day(-2) }]);
    expect((await costRow(id))?.description).toBe("Vaso nuevo");
    // Solo el título: el coste lo sigue y el importe no se toca.
    await edit({ title: "Vaso de expansión" });
    expect(await costRow(id)).toMatchObject({ description: "Vaso de expansión", amountCents: 4500 });
    // Lo que no cambia nada no deja rastro en la actividad.
    const before = (await activity(homeId)).length;
    await edit({ title: "Vaso de expansión" });
    expect((await activity(homeId)).length).toBe(before);
    expect(await edit({ cost: null })).toMatchObject({ costCents: null, cost: null });
    expect(await costRow(id)).toBeUndefined();
    expect(await expensesFrom(id)).toEqual([]);
    // Y se le puede volver a poner.
    expect((await edit({ cost: { amountCents: 100 } })).costCents).toBe(100);
    expect(await expensesFrom(id)).toHaveLength(1);
    // La actividad no lleva importes: la ve también quien no puede ver costes.
    expect(withoutGenerated(JSON.stringify((await activity(homeId)).map((row) => [row.changes, row.summaryParams])))).not.toMatch(/4500|cost/i);
    expect(await verifyHouseholdLedger(integrationDb(), homeId)).toEqual([]);
  });

  it("RF-MAN-41 (c): cambiar el gasto actualiza el coste, y la copia del trabajo lo sigue aunque el evento llegue atrasado o repetido", async () => {
    const { ana, homeId } = await newHome();
    const { id } = await record(ana, { cost: { amountCents: 4000 } });
    const [expense] = await expensesFrom(id);
    await ok(ana, "PATCH", `/expenses/expenses/${expense?.id}`, { amountCents: 5200 });
    const pending = await integrationDb().selectFrom("core_event_outbox").select("payload").where("householdId", "=", homeId).where("consumer", "=", "maintenance").where("event", "=", "core.cost.updated").execute();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.payload).toMatchObject({ amountCents: 5200, source: { entityId: id } });
    const stored = () => integrationDb().selectFrom("maintenance_intervention").select("costCents").where("id", "=", id).executeTakeFirstOrThrow();
    // Un evento viejo, con otro importe: manda el coste actual.
    await deliverCost(homeId, id, 1);
    expect((await stored()).costCents).toBe(5200);
    await deliverCost(homeId, id, 5200);
    expect((await stored()).costCents).toBe(5200);
    expect((await read(ana, id)).costCents).toBe(5200);
    // Entregado en otro hogar, no toca nada.
    const other = await newHome();
    await integrationDb().updateTable("maintenance_intervention").set({ costCents: 1 }).where("id", "=", id).execute();
    await deliverCost(other.homeId, id, 5200);
    expect((await stored()).costCents).toBe(1);
  });

  it("RF-MAN-41 (d): borrar el trabajo borra su coste y su gasto; con `deleteExpense: false`, el gasto se queda", async () => {
    const { ana, homeId } = await newHome();
    const first = await record(ana, { cost: { amountCents: 100 } });
    const second = await record(ana, { cost: { amountCents: 200 } });
    expect(await ok(ana, "DELETE", M(`/interventions/${first.id}`))).toEqual({ id: first.id, deleted: true });
    expect(await costRow(first.id)).toBeUndefined();
    const left = async () => (await integrationDb().selectFrom("expenses_expense").select("amountCents").where("householdId", "=", homeId).execute()).map((row) => row.amountCents);
    expect(await left()).toEqual([200]);
    await ok(ana, "DELETE", M(`/interventions/${second.id}`), { deleteExpense: false });
    expect(await costRow(second.id)).toBeUndefined();
    expect(await left()).toEqual([200]);
    expect((await send(ana, "DELETE", M(`/interventions/${second.id}`))).status).toBe(404);
    expect(await verifyHouseholdLedger(integrationDb(), homeId)).toEqual([]);
  });

  it("RF-MAN-41 (apartado 8.5, regla 7): un importe que el gasto ya no admite se rechaza y no se guarda nada", async () => {
    const { ana, homeId } = await newHome();
    const { id } = await record(ana, { cost: { amountCents: 4000 } });
    await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", homeId).execute();
    const reply = await send(ana, "PATCH", M(`/interventions/${id}`), { title: "Otro título", cost: { amountCents: 1 } });
    expect(reply.status).toBe(409);
    await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", homeId).execute();
    expect(await read(ana, id)).toMatchObject({ title: "Cambio del vaso", costCents: 4000 });
    expect(await expensesFrom(id)).toMatchObject([{ amountCents: 4000 }]);
  });

  it("RF-MAN-39 (adjuntos): lo enviado sustituye a lo de su papel, el otro papel se queda y al borrar se sueltan", async () => {
    const { ana } = await newHome();
    const [invoice, photo, newer] = [await upload(ana), await upload(ana, "foto.pdf"), await upload(ana, "nueva.pdf")];
    const created = await record(ana, { invoiceAttachmentIds: [invoice], photoAttachmentIds: [photo, invoice] });
    const links = async () =>
      (await integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role"]).where("refId", "=", created.id).execute()).map((row) => `${row.role}:${row.attachmentId}`).sort();
    expect(await links()).toEqual([`invoice:${invoice}`, `photo:${invoice}`, `photo:${photo}`].sort());
    await ok(ana, "PATCH", M(`/interventions/${created.id}`), { invoiceAttachmentIds: [newer] });
    expect(await links()).toEqual([`invoice:${newer}`, `photo:${invoice}`, `photo:${photo}`].sort());
    await ok(ana, "PATCH", M(`/interventions/${created.id}`), { photoAttachmentIds: [] });
    expect(await links()).toEqual([`invoice:${newer}`]);
    await ok(ana, "DELETE", M(`/interventions/${created.id}`));
    expect(await links()).toEqual([]);
  });

  it("RF-MAN-39, RF-MAN-41 (permisos): LIMITED ve los trabajos sin importes y no los apunta; MEMBER no los borra; ADMIN, sí", async () => {
    const { ana, asset, join, property } = await newHome();
    const [admin, member, limited] = [await join("ADMIN"), await join("MEMBER"), await join("LIMITED")];
    const { id } = await record(ana, { assetId: asset.id, cost: { amountCents: 4000 } });
    const seen = await read(limited, id);
    expect(seen).toMatchObject({ costCents: null, cost: null });
    expect(await ok<Page>(limited, "GET", M("/interventions"))).toMatchObject({ totalCostCents: null, items: [{ costCents: null }] });
    expect(withoutGenerated(JSON.stringify(await ok(limited, "GET", M(`/assets/${asset.id}/history`))))).not.toContain("4000");
    const calendar = `/calendar?from=${today()}&to=${today()}`;
    expect(withoutGenerated(JSON.stringify(await ok(limited, "GET", calendar)))).not.toContain("4000");
    expect((await send(limited, "POST", M("/interventions"), { title: "x" })).status).toBe(403);
    expect((await send(limited, "PATCH", M(`/interventions/${id}`), { title: "x" })).status).toBe(403);
    await record(member, { propertyId: property.id, cost: { amountCents: 1 } });
    expect((await send(member, "DELETE", M(`/interventions/${id}`))).status).toBe(403);
    await ok(admin, "DELETE", M(`/interventions/${id}`));
  });

  it("RNF-NUC-01 (intervenciones): lo de otro hogar responde 404, igual que lo que no existe, y no se puede enlazar", async () => {
    const [home, other] = [await newHome(), await newHome()];
    const { id } = await record(other.ana, { cost: { amountCents: 4000 } });
    const missing = await send(home.ana, "GET", M(`/interventions/${createId()}`));
    expect(missing.status).toBe(404);
    for (const [method, rest, body] of [["GET", id], ["PATCH", id, { title: "x" }], ["DELETE", id]] as const) {
      expect(await send(home.ana, method, M(`/interventions/${rest}`), body), method).toEqual(missing);
    }
    expect((await send(home.ana, "GET", M(`/interventions/${id}`), undefined, other.homeId)).status).toBe(404);
    expect((await send(home.ana, "GET", M(`/assets/${other.asset.id}/history`))).status).toBe(404);
    for (const body of [{ assetId: other.asset.id }, { propertyId: other.property.id }, { performedByMemberId: other.ana.memberId }, { invoiceAttachmentIds: [await upload(other.ana)] }]) {
      expect([404, 422], JSON.stringify(body)).toContain((await send(home.ana, "POST", M("/interventions"), { title: "x", ...body })).status);
    }
    expect((await ok<Page>(home.ana, "GET", M("/interventions"))).items).toEqual([]);
    expect(await costRow(id)).toMatchObject({ amountCents: 4000 });
  });

  it("RF-MAN-41 (a la vez): dos ediciones del importe dejan el trabajo, el coste y el gasto iguales", async () => {
    const { ana, homeId } = await newHome();
    const { id } = await record(ana, { cost: { amountCents: 100 } });
    const replies = await Promise.all([201, 202, 203].map((amountCents) => send(ana, "PATCH", M(`/interventions/${id}`), { cost: { amountCents } })));
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    const amounts = [(await read(ana, id)).costCents, (await costRow(id))?.amountCents, (await expensesFrom(id))[0]?.amountCents];
    expect(new Set(amounts).size).toBe(1);
    expect(await verifyHouseholdLedger(integrationDb(), homeId)).toEqual([]);
  });

  it("RF-MAN-49: el inicio separa lo atrasado de lo próximo (30 días), con bloques de 5 y su total, garantías y recuentos", async () => {
    const { ana, asset, property } = await newHome();
    const task = (title: string, dueDate: string) => ok<Task>(ana, "POST", M("/tasks"), { title, dueDate, propertyId: property.id });
    for (let index = 1; index <= 6; index += 1) await task(`Atrasada ${index}`, day(-index));
    await task("Hoy", today());
    await task("Límite", day(30));
    await task("Lejos", day(31));
    await ok(ana, "POST", M(`/assets/${asset.id}/warranties`), { startDate: day(-300), endDate: day(10) });
    for (const [title, dueDate] of [["Basura", today()], ["Cristales", day(1)]] as const) await ok(ana, "POST", M("/chores"), { title, dueDate, recurrence: { unit: "WEEK", every: 1, anchor: "DUE" } });
    const overview = await ok<Overview>(ana, "GET", M("/overview"));
    expect(overview.overdueTasks.total).toBe(6);
    expect(overview.overdueTasks.items.map((item) => item.title)).toEqual([6, 5, 4, 3, 2].map((index) => `Atrasada ${index}`));
    expect(overview.upcomingTasks).toMatchObject({ total: 2, items: [{ title: "Hoy" }, { title: "Límite" }] });
    expect(overview.chores).toMatchObject({ total: 1, items: [{ reminder: { title: "Basura" } }] });
    expect(overview.expiringWarranties).toMatchObject({ total: 1 });
    expect(overview.counts).toEqual({ properties: 1, assets: 1, tasks: 9 });
    // Otra vivienda: nada suyo, salvo las tareas del hogar, que no son de ninguna.
    const empty = await ok<Property>(ana, "POST", M("/properties"), { name: "Pueblo" });
    expect(await ok<Overview>(ana, "GET", M(`/overview?propertyId=${empty.id}`))).toMatchObject({ overdueTasks: { total: 0, items: [] }, chores: { total: 1 }, counts: { properties: 2, assets: 0, tasks: 0 } });
    expect((await send(ana, "GET", M(`/overview?propertyId=${createId()}`))).status).toBe(404);
  });

  it("RF-MAN-39, RF-NUC-100 (agenda): los trabajos hechos en el rango salen en la agenda del hogar, con su importe", async () => {
    const { ana } = await newHome();
    const inside = await record(ana, { title: "Dentro", performedOn: day(-3), cost: { amountCents: 4000 } });
    await record(ana, { title: "Fuera", performedOn: day(-20) });
    const calendar = await ok<{ items: Array<Record<string, unknown>>; errors: unknown[] }>(ana, "GET", `/calendar?from=${day(-10)}&to=${today()}`);
    expect(calendar.errors).toEqual([]);
    expect(calendar.items).toHaveLength(1);
    expect(calendar.items[0]).toMatchObject({ title: "Dentro", done: true, kind: "maintenance.intervention", date: day(-3), memberIds: [ana.memberId], amount: { cents: 4000, currency: "EUR" }, ref: { entityId: inside.id } });
  });

  it("RF-MAN-53, RF-MAN-65, RNF-NUC-01 (exportación): sale todo lo del hogar y solo eso, con sus tareas del hogar como entidades", async () => {
    const [home, other] = [await newHome(), await newHome()];
    const made = [];
    for (const { ana, asset, property } of [home, other]) {
      const warranty = await ok(ana, "POST", M(`/assets/${asset.id}/warranties`), { startDate: day(-300), endDate: day(300) });
      const task = await ok<Task>(ana, "POST", M("/tasks"), { title: "Purgar", dueDate: day(5), propertyId: property.id, assigneeMode: "FIXED", assigneeMemberIds: [ana.memberId] });
      const intervention = await record(ana, { cost: { amountCents: 4000 } });
      const chore = await ok(ana, "POST", M("/chores"), { title: "Basura", dueDate: day(1), recurrence: { unit: "DAY", every: 1, anchor: "DUE" } });
      await ok(ana, "POST", M(`/properties/${property.id}/rooms`), { name: "Cocina" });
      await ok(ana, "POST", M("/templates"), { fromTaskId: task.id });
      const issue = String((await ok(ana, "POST", M("/issues"), { title: "Gotera", propertyId: property.id }))["id"]);
      await ok(ana, "POST", M(`/issues/${issue}/comments`), { body: "Llamado el seguro" });
      await integrationDb().updateTable("maintenance_intervention").set({ issueId: issue }).where("id", "=", intervention.id).execute();
      const contract = String((await ok(ana, "POST", M("/contracts"), { kind: "GAS", name: "Gas", propertyId: property.id, contractNumber: "C-1", details: { tariff: "RL.1" } }))["id"]);
      const contractBill = String((await ok(ana, "POST", M(`/contracts/${contract}/bills`), { issuedOn: today(), amountCents: 5000, consumptionMilli: 1500, consumptionUnit: "m3" }))["id"]);
      made.push({ issue, contract, contractBill, property: property.id, asset: asset.id, warranty: String(warranty["id"]), task: task.id, intervention: intervention.id, chore: String(chore["id"]) });
    }
    const exporter = await registry.manifests.find((manifest) => manifest.descriptor.id === "maintenance")?.providers?.export?.();
    const collections: Record<string, Array<Record<string, unknown>>> = {};
    const entities: Record<string, string[]> = {};
    const sink: ExportSink = {
      async collection(name, rows) {
        const target: Array<Record<string, unknown>> = (collections[name] = []);
        for await (const row of rows) target.push(row as Record<string, unknown>);
      },
      entities: (type, ids) => void (entities[type] ??= []).push(...ids),
    };
    const household = await integrationDb().selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).where("id", "=", home.homeId).executeTakeFirstOrThrow();
    await exporter?.export({ householdId: home.homeId, household, memberId: home.ana.memberId, db: tenantDb(integrationDb(), home.homeId), now: new Date() }, sink);
    expect(entities).toEqual(Object.fromEntries(Object.entries(made[0] ?? {}).map(([type, id]) => [type, [id]])));
    expect(Object.fromEntries(Object.entries(collections).map(([name, rows]) => [name, rows.length]))).toEqual({
      properties: 1, rooms: 1, assets: 1, warranties: 1, tasks: 1, taskAssignees: 1, taskTemplates: 1, interventions: 1, issues: 1, issueComments: 1, contracts: 1, contractBills: 1,
    });
    expect(collections["interventions"]?.[0]).toMatchObject({ costCents: 4000, issueId: made[0]?.issue });
    expect(collections["issueComments"]?.[0]).toMatchObject({ issueId: made[0]?.issue, body: "Llamado el seguro", authorMemberId: home.ana.memberId });
    expect(collections["contracts"]?.[0]).toMatchObject({ contractNumber: "C-1", details: { tariff: "RL.1" } });
    expect(collections["contractBills"]?.[0]).toMatchObject({ contractId: made[0]?.contract, amountCents: 5000, consumptionMilli: 1500, consumptionUnit: "m3" });
    const text = JSON.stringify({ collections, entities });
    for (const id of [...Object.values(made[1] ?? {}), other.homeId]) expect(text).not.toContain(id);
  });
});
