import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Chore } from "@fogarr/module-maintenance/contract";
import type { Asset, ContractSummary, Intervention, Issue, IssueSummary, Task, TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { withoutGenerated } from "@/core/testing/generated";

// Herramientas MCP de Mantenimiento (docs/spec/06-mantenimiento.md, RF-MAN-52, RF-MAN-65) de
// extremo a extremo contra PostgreSQL REAL, con el cliente del SDK.

type Args = Record<string, unknown>;
interface Ids {
  assetId: string;
  taskId: string;
  issueId: string;
}

const today = () => todayIn("Europe/Madrid", new Date());
const day = (days: number) => addToPlainDate(today(), { days });
const weekly = { unit: "WEEK", every: 1, anchor: "DUE" };

/**
 * Argumentos válidos de CADA herramienta (sin `householdId`), en un orden en el que todas funcionan
 * seguidas. Una herramienta nueva sin entrada aquí hace fallar las baterías.
 */
const VALID_ARGS: Record<string, (ids: Ids) => Args> = {
  maintenance_list_tasks: () => ({}),
  maintenance_create_task: ({ assetId }) => ({ title: "Limpiar filtros", dueDate: day(10), assetId, idempotencyKey: createId() }),
  maintenance_complete_task: ({ taskId }) => ({ taskId, occurrenceSeq: 0 }),
  maintenance_skip_task: ({ taskId }) => ({ taskId, occurrenceSeq: 1 }),
  maintenance_list_assets: () => ({}),
  maintenance_get_asset: ({ assetId }) => ({ assetId }),
  maintenance_create_asset: () => ({ name: "Lavadora", idempotencyKey: createId() }),
  maintenance_record_intervention: ({ assetId }) => ({ title: "Cambio de junta", assetId, idempotencyKey: createId() }),
  maintenance_report_issue: ({ assetId }) => ({ title: "Gotera", assetId, idempotencyKey: createId() }),
  maintenance_list_issues: () => ({}),
  maintenance_get_issue: ({ issueId }) => ({ issueId }),
  maintenance_update_issue: ({ issueId }) => ({ issueId, status: "IN_PROGRESS" }),
  maintenance_resolve_issue: ({ issueId }) => ({ issueId, intervention: {} }),
  maintenance_list_contracts: () => ({}),
  maintenance_list_chores: () => ({}),
  maintenance_create_chore: () => ({ title: "Basura", dueDate: today(), recurrence: weekly, idempotencyKey: createId() }),
};
const READS = ["maintenance_list_tasks", "maintenance_list_assets", "maintenance_get_asset", "maintenance_list_issues", "maintenance_get_issue", "maintenance_list_chores"];
/** Las que `LIMITED` puede usar además de leer. */
const LIMITED_WRITES = ["maintenance_complete_task", "maintenance_skip_task", "maintenance_report_issue"];

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: herramientas de Mantenimiento (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-maintenance-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_maintenance");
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

  const toolNames = () => deps.mcpToolNames.filter((name) => name.startsWith("maintenance_"));
  const argsOf = (name: string, ids: Ids): Args => {
    const build = VALID_ARGS[name];
    if (!build) throw new Error(`Falta ${name} en VALID_ARGS: añade sus argumentos válidos`);
    return build(ids);
  };

  /** Cliente con una clave propia: el límite de 120 peticiones por minuto es por clave. */
  const as = async (person: Pick<McpPerson, "userId" | "householdId">) => {
    const key = await mcp.createKey(person.userId);
    const { householdId } = person;
    return {
      ok: <T = Record<string, unknown>>(name: string, args: Args = {}) => mcp.ok<T>(key, name, { householdId, ...args }),
      call: (name: string, args: Args = {}) => mcp.callTool<{ error: { code: string; message: string } }>(key, name, { householdId, ...args }),
    };
  };

  /** Un hogar con Ana (OWNER), una vivienda, una caldera y una tarea anual que toca hoy. */
  const seeded = async () => {
    const ana = await mcp.household({ modules: ["expenses", "maintenance"] });
    const propertyId = createId();
    await integrationDb().insertInto("maintenance_property").values({ id: propertyId, householdId: ana.householdId, name: "Piso", isDefault: true }).execute();
    const client = await as(ana);
    const { id: assetId } = await client.ok<Asset>("maintenance_create_asset", { name: "Caldera", propertyId, idempotencyKey: createId() });
    const { id: taskId } = await client.ok<Task>("maintenance_create_task", { title: "Revisar la caldera", assetId, dueDate: today(), recurrence: { unit: "YEAR", every: 1, anchor: "DUE" }, idempotencyKey: createId() });
    const { id: issueId } = await client.ok<Issue>("maintenance_report_issue", { title: "Persiana atascada", idempotencyKey: createId() });
    return { ana, client, propertyId, ids: { assetId, taskId, issueId } };
  };

  /** Todo lo que una escritura del módulo podría dejar, de TODA la base de datos. */
  const dump = async () => ({
    assets: await integrationDb().selectFrom("maintenance_asset").selectAll().orderBy("id").execute(),
    tasks: await integrationDb().selectFrom("maintenance_task").selectAll().orderBy("id").execute(),
    issues: await integrationDb().selectFrom("maintenance_issue").selectAll().orderBy("id").execute(),
    contracts: await integrationDb().selectFrom("maintenance_contract").selectAll().orderBy("id").execute(),
    interventions: await integrationDb().selectFrom("maintenance_intervention").selectAll().orderBy("id").execute(),
    reminders: await integrationDb().selectFrom("core_reminder").selectAll().orderBy("id").execute(),
    activity: await integrationDb().selectFrom("core_activity").selectAll().orderBy("id").execute(),
  });

  it("RF-MAN-52: completar una tarea con su coste deja la intervención, el gasto y la fecha siguiente, con el importe ya escrito", async () => {
    const { ana, client, ids } = await seeded();
    const { items } = await client.ok<{ items: TaskSummary[] }>("maintenance_list_tasks", { withinDays: 0 });
    expect(items).toMatchObject([{ id: ids.taskId, assetName: "Caldera", nextDueDate: today(), occurrenceSeq: 0 }]);
    const done = await client.ok<{ intervention: Intervention & { costFormatted: string }; task: TaskSummary }>("maintenance_complete_task", { taskId: ids.taskId, occurrenceSeq: 0, cost: { amountCents: 9500 } });
    expect(done.intervention).toMatchObject({ costCents: 9500, costFormatted: "95,00\u00a0€", performedByMemberId: ana.memberId });
    expect(done.task.nextDueDate).toBe(addToPlainDate(today(), { years: 1 }));
    expect(await integrationDb().selectFrom("expenses_expense").select(["amountCents", "originId"]).where("householdId", "=", ana.householdId).execute()).toEqual([{ amountCents: 9500, originId: done.intervention.id }]);
    // Repetirla (respuesta perdida) devuelve la misma y no crea otro gasto.
    const again = await client.ok<{ intervention: Intervention }>("maintenance_complete_task", { taskId: ids.taskId, occurrenceSeq: 0, cost: { amountCents: 9500 } });
    expect(again.intervention.id).toBe(done.intervention.id);
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", ana.householdId).execute()).toHaveLength(1);
    const sheet = await client.ok<{ asset: Asset; recentHistory: Array<{ type: string; id: string }> }>("maintenance_get_asset", { assetId: ids.assetId });
    expect(sheet).toMatchObject({ asset: { name: "Caldera", costs: { totalCents: 9500 } }, recentHistory: [{ type: "INTERVENTION", id: done.intervention.id }] });
    expect(await client.ok("maintenance_list_tasks", { overdueOnly: true })).toMatchObject({ items: [] });
  });

  it("RF-MAN-52, RF-MAN-33: una avería se apunta con su visita, se lista por gravedad y se le anotan los trabajos, que salen en la ficha del elemento", async () => {
    const { client, ids } = await seeded();
    const contact = { contactId: createId() };
    expect((await client.call("maintenance_report_issue", { title: "Fuga", ...contact, idempotencyKey: createId() })).code).toBe("NOT_FOUND");
    const issue = await client.ok<Issue & { estimatedCostFormatted: string }>("maintenance_report_issue", { title: "No calienta", assetId: ids.assetId, severity: "HIGH", appointmentAt: `${day(5)}T10:30:00+01:00`, estimatedCostCents: 9500, idempotencyKey: createId() });
    expect(issue).toMatchObject({ status: "OPEN", severity: "HIGH", assetName: "Caldera", appointmentAt: `${day(5)}T09:30:00.000Z`, estimatedCostFormatted: "95,00\u00a0€" });
    await client.ok("maintenance_report_issue", { title: "Bombilla", severity: "LOW", idempotencyKey: createId() });
    const list = async (args: Args = {}) => (await client.ok<{ items: IssueSummary[] }>("maintenance_list_issues", args)).items.map((item) => item.title);
    expect(await list()).toEqual(["No calienta", "Persiana atascada", "Bombilla"]);
    expect(await list({ severity: "LOW" })).toEqual(["Bombilla"]);
    expect(await list({ status: "RESOLVED" })).toEqual([]);
    const visit = await client.ok<Intervention>("maintenance_record_intervention", { title: "Primera visita", issueId: issue.id, idempotencyKey: createId() });
    expect(visit).toMatchObject({ issueId: issue.id, issueTitle: "No calienta", assetId: ids.assetId });
    expect((await client.ok<{ recentHistory: unknown[] }>("maintenance_get_asset", { assetId: ids.assetId })).recentHistory).toMatchObject([
      { type: "INTERVENTION", id: visit.id, title: "Primera visita" },
      { type: "ISSUE", id: issue.id, title: "No calienta" },
    ]);
  });

  it("RF-MAN-52, RF-MAN-34, RF-MAN-36: por chat se sigue una avería, se resuelve con su trabajo y su coste una sola vez y se reabre", async () => {
    const { ana, client, ids } = await seeded();
    const bea = await mcp.join(ana.householdId, "MEMBER", "Bea");
    const { issueId } = ids;
    const expenses = async () => integrationDb().selectFrom("expenses_expense").select(["amountCents", "originId"]).where("householdId", "=", ana.householdId).execute();
    const notices = async () => (await integrationDb().selectFrom("core_notification").select("type").where("householdId", "=", ana.householdId).where("recipientMemberId", "=", bea.memberId).execute()).map(({ type }) => type);

    const change = { issueId, status: "WAITING", waitingFor: "El recambio", severity: "HIGH", description: "Se ha roto la cinta", assignedToMemberId: bea.memberId, appointmentAt: `${day(5)}T10:30:00+01:00` };
    expect(await client.ok<Issue>("maintenance_update_issue", change)).toMatchObject({ status: "WAITING", waitingFor: "El recambio", severity: "HIGH", assignedToMemberId: bea.memberId, appointmentAt: `${day(5)}T09:30:00.000Z` });
    expect(await notices()).toEqual(["maintenance.issue.assigned"]);
    // Repetirla no falla, ni vuelve a avisar, ni cambia nada.
    const updated = await client.ok<Issue>("maintenance_get_issue", { issueId });
    expect(updated).toMatchObject({ description: "Se ha roto la cinta", interventions: [] });
    expect(await client.ok("maintenance_update_issue", change)).toEqual(updated);
    expect(await notices()).toHaveLength(1);

    expect((await client.call("maintenance_update_issue", { issueId, waitingFor: "Otra cosa" })).code).toBe("VALIDATION_ERROR");

    const resolve = { issueId, resolution: "Cinta nueva", intervention: { title: "Cambio de la cinta", cost: { amountCents: 4500, paidByMemberId: bea.memberId } } };
    const done = await client.ok<{ issue: Issue; intervention: Intervention & { cost: { amountFormatted: string } } }>("maintenance_resolve_issue", resolve);
    expect(done.issue).toMatchObject({ status: "RESOLVED", resolvedOn: today(), resolution: "Cinta nueva", interventions: [{ id: done.intervention.id }] });
    expect(done.intervention).toMatchObject({ kind: "REPAIR", title: "Cambio de la cinta", costCents: 4500, issueId, performedByMemberId: ana.memberId });
    expect(await expenses()).toEqual([{ amountCents: 4500, originId: done.intervention.id }]);

    // Ya cerrada: ni otro trabajo ni otro gasto, y solo se puede reabrir.
    const closed = await dump();
    expect((await client.call("maintenance_resolve_issue", resolve)).code).toBe("INVALID_ISSUE_TRANSITION");
    expect((await client.call("maintenance_update_issue", { issueId, severity: "LOW", status: "IN_PROGRESS" })).code).toBe("INVALID_ISSUE_TRANSITION");
    expect(await dump()).toEqual(closed);
    expect(await expenses()).toHaveLength(1);

    // Al reabrirla con otra persona a cargo, esa persona recibe su aviso.
    await client.ok("maintenance_update_issue", { issueId, assignedToMemberId: null });
    const before = (await notices()).filter((type) => type === "maintenance.issue.assigned").length;
    expect(await client.ok("maintenance_update_issue", { issueId, status: "OPEN", assignedToMemberId: bea.memberId })).toMatchObject({ status: "OPEN", resolvedOn: null, assignedToMemberId: bea.memberId });
    expect((await notices()).filter((type) => type === "maintenance.issue.assigned")).toHaveLength(before + 1);
    // Sin trabajo ni coste también se cierra; y con la misma clave se repite la respuesta.
    const plain = { issueId, idempotencyKey: createId() };
    const first = await client.ok("maintenance_resolve_issue", plain);
    expect(first).toMatchObject({ issue: { status: "RESOLVED" }, intervention: null });
    expect(await client.ok("maintenance_resolve_issue", plain)).toEqual(first);
    expect(await expenses()).toHaveLength(1);
  });

  it("RF-MAN-52, RF-MAN-34 (permisos): LIMITED descarta y edita la que abrió, no la de otra persona, ni la reparte ni la resuelve", async () => {
    const { ana, ids } = await seeded();
    const nora = await mcp.join(ana.householdId, "LIMITED", "Nora");
    const limited = await as(nora);
    const own = await limited.ok<Issue>("maintenance_report_issue", { title: "Bombilla", idempotencyKey: createId() });
    const before = await dump();
    expect((await limited.call("maintenance_update_issue", { issueId: ids.issueId, severity: "LOW" })).code).toBe("FORBIDDEN");
    expect((await limited.call("maintenance_update_issue", { issueId: own.id, severity: "LOW", status: "IN_PROGRESS" })).code).toBe("FORBIDDEN");
    expect((await limited.call("maintenance_update_issue", { issueId: own.id, assignedToMemberId: ana.memberId })).code).toBe("FORBIDDEN");
    expect((await limited.call("maintenance_resolve_issue", { issueId: own.id })).code).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
    expect(await limited.ok("maintenance_update_issue", { issueId: own.id, description: "Ya iba bien", status: "DISCARDED" })).toMatchObject({ status: "DISCARDED", description: "Ya iba bien" });
    expect((await limited.call("maintenance_update_issue", { issueId: own.id, status: "OPEN" })).code).toBe("FORBIDDEN");
  });

  it("RF-MAN-52, RF-MAN-21: saltar una tarea programa la siguiente sin trabajo ni gasto; repetirlo no salta otra y una puntual queda terminada", async () => {
    const { client, ids } = await seeded();
    const skip = { taskId: ids.taskId, occurrenceSeq: 0, reason: "La revisó el casero" };
    const next = addToPlainDate(today(), { years: 1 });
    expect(await client.ok("maintenance_skip_task", skip)).toMatchObject({ status: "ACTIVE", occurrenceSeq: 1, nextDueDate: next });
    expect(await integrationDb().selectFrom("maintenance_intervention").select("id").where("taskId", "=", ids.taskId).execute()).toEqual([]);
    const before = await dump();
    const again = await client.call("maintenance_skip_task", skip);
    expect(again).toMatchObject({ code: "OCCURRENCE_ALREADY_CLOSED", data: { error: { data: { outcome: "SKIPPED" } } } });
    expect((await client.call("maintenance_complete_task", { taskId: ids.taskId, occurrenceSeq: 0 })).code).toBe("OCCURRENCE_ALREADY_CLOSED");
    expect(await dump()).toEqual(before);
    const once = await client.ok<Task>("maintenance_create_task", { title: "Pintar", dueDate: today(), idempotencyKey: createId() });
    expect(await client.ok("maintenance_skip_task", { taskId: once.id, occurrenceSeq: 0 })).toMatchObject({ status: "DONE", nextDueDate: null });
    expect((await client.call("maintenance_skip_task", { taskId: once.id, occurrenceSeq: 1 })).code).toBe("TASK_NOT_ACTIVE");
  });

  it("RF-MAN-52 (contratos): se listan con su renovación y el último día para cancelar; LIMITED no los ve", async () => {
    const { ana, client, propertyId } = await seeded();
    await integrationDb().insertInto("maintenance_contract").values({ id: createId(), householdId: ana.householdId, propertyId, kind: "HOME_INSURANCE", name: "Seguro", renewalDate: day(40), noticeDays: 30 }).execute();
    const { items } = await client.ok<{ items: ContractSummary[] }>("maintenance_list_contracts");
    expect(items).toMatchObject([{ name: "Seguro", renewalDate: day(40), cancelBy: day(10), expiresSoon: true }]);
    expect((await (await as(await mcp.join(ana.householdId, "LIMITED", "Nora"))).call("maintenance_list_contracts")).code).toBe("FORBIDDEN");
  });

  it("RF-MAN-65, RF-MAN-52: una tarea del hogar por turnos se crea, se lista y se marca con la herramienta de recordatorios del núcleo", async () => {
    const { ana, client } = await seeded();
    const bea = await mcp.join(ana.householdId, "MEMBER", "Bea");
    const chore = await client.ok<Chore>("maintenance_create_chore", { title: "Basura", dueDate: today(), recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [ana.memberId, bea.memberId] }, idempotencyKey: createId() });
    expect(chore.reminder).toMatchObject({ missedPolicy: "SKIP", showInCalendar: false, assigneeMemberIds: [ana.memberId] });
    await client.ok("core_complete_reminder", { reminderId: chore.reminder.id });
    expect(await client.ok("maintenance_list_chores")).toMatchObject({ items: [{ id: chore.id, lastCompletedOn: today(), lastCompletedByMemberId: ana.memberId, reminder: { dueDate: day(7), assigneeMemberIds: [bea.memberId] } }] });
  });

  it("RF-NUC-147, RF-MAN-52: repetir un alta con la misma `idempotencyKey` no la duplica, ni a la vez; con otros datos, CONFLICT", async () => {
    const { ana } = await seeded();
    for (const [name, table] of [["maintenance_create_task", "maintenance_task"], ["maintenance_create_asset", "maintenance_asset"], ["maintenance_record_intervention", "maintenance_intervention"], ["maintenance_report_issue", "maintenance_issue"], ["maintenance_create_chore", "core_reminder"]] as const) {
      // Una clave por herramienta: el límite de peticiones es por clave.
      const client = await as(ana);
      const count = async () => (await integrationDb().selectFrom(table).select("id").execute()).length;
      const args = argsOf(name, { assetId: "", taskId: "", issueId: "" });
      if ("assetId" in args) delete args["assetId"];
      const before = await count();
      const first = await client.ok<{ id: string }>(name, args);
      const created = (await count()) - before;
      expect(created, name).toBeGreaterThan(0);
      expect((await client.ok<{ id: string }>(name, args)).id, name).toBe(first.id);
      expect((await count()) - before, name).toBe(created);
      expect((await client.call(name, { ...args, [name === "maintenance_create_asset" ? "name" : "title"]: "Otra cosa" })).code, name).toBe("CONFLICT");
      await Promise.all([1, 2, 3].map(() => client.call(name, { ...args, idempotencyKey: `a-la-vez-${name}` })));
      expect((await count()) - before, `${name} a la vez`).toBe(created * 2);
      const { idempotencyKey: _omitted, ...without } = args;
      expect((await client.call(name, without)).isError, name).toBe(true);
    }
  });

  it("RF-MAN-52 (permisos): LIMITED lee y completa, sin ver importes, y abre incidencias; lo demás, FORBIDDEN y sin dejar nada", async () => {
    const { ana, client, ids } = await seeded();
    await client.ok("maintenance_record_intervention", { title: "Reparación", assetId: ids.assetId, cost: { amountCents: 7777 }, idempotencyKey: createId() });
    const limited = await as(await mcp.join(ana.householdId, "LIMITED", "Nora"));
    const before = await dump();
    for (const name of toolNames().filter((tool) => !READS.includes(tool) && !LIMITED_WRITES.includes(tool))) expect((await limited.call(name, argsOf(name, ids))).code, name).toBe("FORBIDDEN");
    expect((await limited.call("maintenance_complete_task", { taskId: ids.taskId, occurrenceSeq: 0, cost: { amountCents: 1 } })).code).toBe("FORBIDDEN");
    for (const name of READS) expect(withoutGenerated(JSON.stringify(await limited.ok(name, argsOf(name, ids)))), name).not.toContain("7777");
    expect(await dump()).toEqual(before);
    await limited.ok("maintenance_complete_task", { taskId: ids.taskId, occurrenceSeq: 0 });
  });

  it("RF-MAN-61 (permisos), RF-MAN-52: MEMBER no crea tareas del hogar por MCP; solo OWNER y ADMIN", async () => {
    const { ana } = await seeded();
    const member = await as(await mcp.join(ana.householdId, "MEMBER", "Bea"));
    const admin = await as(await mcp.join(ana.householdId, "ADMIN", "Carlos"));
    const before = await dump();
    expect((await member.call("maintenance_create_chore", argsOf("maintenance_create_chore", { assetId: "", taskId: "", issueId: "" }))).code).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
    await admin.ok("maintenance_create_chore", argsOf("maintenance_create_chore", { assetId: "", taskId: "", issueId: "" }));
  });

  it("RNF-NUC-01, RF-NUC-147 (Mantenimiento): con ids de otro hogar todas responden NOT_FOUND, y con el módulo desactivado MODULE_DISABLED; no escriben nada", async () => {
    const [home, other] = [await seeded(), await seeded()];
    // Otra clave: el límite de peticiones es por clave.
    const stranger = await as(home.ana);
    const before = await dump();
    for (const name of toolNames()) {
      const args = argsOf(name, other.ids);
      if ("assetId" in args || "taskId" in args || "issueId" in args) expect((await home.client.call(name, args)).code, name).toMatch(/^(NOT_FOUND|VALIDATION_ERROR)$/);
      expect((await stranger.call(name, { ...args, householdId: other.ana.householdId })).code, `${name} en otro hogar`).toBe("NOT_FOUND");
    }
    expect(JSON.stringify(await home.client.ok("maintenance_list_assets"))).not.toContain(other.ids.assetId);
    expect(JSON.stringify(await home.client.ok("maintenance_list_issues", { assetId: other.ids.assetId, status: "ALL" }))).not.toContain(other.ids.assetId);
    expect(JSON.stringify(await home.client.ok("maintenance_list_tasks"))).not.toContain(other.ids.taskId);
    await mcp.setModule(home.ana.householdId, "maintenance", false);
    const again = await as(home.ana);
    for (const name of toolNames()) expect((await again.call(name, argsOf(name, home.ids))).code, name).toBe("MODULE_DISABLED");
    expect(await dump()).toEqual(before);
  });

  it("RF-NUC-147: cada herramienta registrada de Mantenimiento se ha ejecutado de verdad en este fichero", async () => {
    const { client, ids } = await seeded();
    for (const name of toolNames()) await client.ok(name, argsOf(name, ids));
    expect(toolNames()).toHaveLength(16);
    expect(toolNames().filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
