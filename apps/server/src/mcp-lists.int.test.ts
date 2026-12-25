import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import type { List, ListItem, ListSnapshot, TemplateSummary } from "@fogarr/module-lists/domain/types";
import { loadEnv } from "@/core/config";
import { deterministicId } from "@/core/mcp/define";
import { integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Herramientas MCP de Listas (docs/spec/03-listas.md, RF-LIS-31) de extremo a extremo contra
// PostgreSQL REAL, con el cliente del SDK. El protocolo y la credencial, en `mcp.int.test.ts`.

type Args = Record<string, unknown>;

/**
 * Argumentos válidos de CADA herramienta (sin `householdId`), en un orden en el que todas
 * funcionan seguidas. Una herramienta nueva sin entrada aquí hace fallar las baterías.
 */
interface Ids {
  listId: string;
  itemId: string;
  /** Solo hace falta para que aplicarla funcione: que la lista no se vea se decide antes. */
  templateId?: string;
}
const VALID_ARGS: Record<string, (ids: Ids) => Args> = {
  lists_list_lists: () => ({}),
  lists_get_list: ({ listId }) => ({ listId }),
  lists_create_list: () => ({ name: "Nueva", idempotencyKey: createId() }),
  lists_add_item: ({ listId }) => ({ listId, name: "Leche", idempotencyKey: createId() }),
  lists_add_items: ({ listId }) => ({ listId, items: [{ name: "Pan" }, { name: "Huevos", quantity: 12 }], idempotencyKey: createId() }),
  lists_update_item: ({ listId, itemId }) => ({ listId, itemId, note: "Otra nota" }),
  lists_check_item: ({ listId, itemId }) => ({ listId, itemId, checked: true }),
  lists_delete_item: ({ listId, itemId }) => ({ listId, itemId }),
  lists_clear_checked: ({ listId }) => ({ listId }),
  lists_list_templates: () => ({}),
  lists_apply_template: ({ listId, templateId = "no-existe" }) => ({ listId, templateId, idempotencyKey: createId() }),
};
const READS = ["lists_list_lists", "lists_get_list", "lists_list_templates"];
/** Las que escriben dentro de una lista que ya existe. */
const LIST_WRITES = ["lists_add_item", "lists_add_items", "lists_update_item", "lists_check_item", "lists_delete_item", "lists_clear_checked", "lists_apply_template"];

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: herramientas de Listas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-lists-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_lists");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const toolNames = () => deps.mcpToolNames.filter((name) => name.startsWith("lists_"));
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
      call: (name: string, args: Args = {}) => mcp.callTool<{ error: { code: string; message: string; data?: Record<string, unknown> } }>(key, name, { householdId, ...args }),
      newList: (args: Args = {}) => mcp.ok<List>(key, "lists_create_list", { householdId, name: "Compra", idempotencyKey: createId(), ...args }),
      addItem: async (listId: string, args: Args) => (await mcp.ok<{ item: ListItem }>(key, "lists_add_item", { householdId, listId, idempotencyKey: createId(), ...args })).item,
      items: async (listId: string) => (await mcp.ok<ListSnapshot>(key, "lists_get_list", { householdId, listId })).items,
    };
  };

  /** Todo lo que una escritura de Listas podría dejar, de TODA la base de datos. */
  const dump = async () => ({
    lists: await integrationDb().selectFrom("lists_list").selectAll().orderBy("id").execute(),
    items: await integrationDb().selectFrom("lists_item").selectAll().orderBy("id").execute(),
    templates: await integrationDb().selectFrom("lists_template").selectAll().orderBy("id").execute(),
    activity: await integrationDb().selectFrom("core_activity").selectAll().orderBy("id").execute(),
    keys: await integrationDb().selectFrom("core_idempotency_key").selectAll().orderBy("householdId").orderBy("key").orderBy("route").execute(),
  });

  /** Una plantilla del hogar: ninguna herramienta las crea. */
  const template = async (householdId: string, name: string, items: string[], type: "SHOPPING" | "TODO" = "SHOPPING") => {
    const id = createId();
    await integrationDb().insertInto("lists_template").values({ id, householdId, type, name }).execute();
    await integrationDb().insertInto("lists_template_item").values(items.map((item, index) => ({ id: createId(), householdId, templateId: id, name: item, sortOrder: index + 1 }))).execute();
    return id;
  };

  /** Un hogar con Ana (OWNER), una lista del hogar, un elemento sin marcar y una plantilla. */
  const seeded = async (listArgs: Args = {}) => {
    const ana = await mcp.household();
    const client = await as(ana);
    const list = await client.newList(listArgs);
    const item = await client.addItem(list.id, { name: "Tomates" });
    return { ana, client, listId: list.id, itemId: item.id, templateId: await template(ana.householdId, "Básicos", ["Aceite"]) };
  };
  const joinAs = async (householdId: string, person: McpPerson, role: "MEMBER" | "LIMITED" = "MEMBER") => {
    await integrationDb().insertInto("core_member").values({ id: createId(), householdId, userId: person.userId, displayName: "Ana", role }).execute();
  };

  // -------------------------------------------------------------------------------------
  // Cada herramienta, con su efecto real

  it("RF-LIS-31 (CA2): crear una lista y verla: tipo, descripción, privada y filtros de lists_list_lists", async () => {
    const ana = await mcp.household();
    const client = await as(ana);
    const shopping = await client.newList();
    expect(shopping).toMatchObject({ name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD", itemCount: 0 });
    const trip = await client.newList({ name: "Viaje", type: "PACKING", description: "Agosto", private: true });
    expect(trip).toMatchObject({ type: "PACKING", description: "Agosto", visibility: "PRIVATE", ownerMemberId: ana.memberId });
    await client.addItem(shopping.id, { name: "Leche", assignedToMemberId: ana.memberId });

    const ids = async (args: Args = {}) => (await client.ok<{ items: List[] }>("lists_list_lists", args)).items.map((list) => list.id);
    const all = await client.ok<{ items: List[] }>("lists_list_lists");
    expect(all.items.map((list) => [list.id, list.itemCount, list.checkedCount, list.myPendingCount])).toEqual([
      [shopping.id, 1, 0, 1],
      [trip.id, 0, 0, 0],
    ]);
    expect(await ids({ type: "PACKING" })).toEqual([trip.id]);
    await seedReplicated([ana.householdId], (trx) => trx.updateTable("lists_list").set({ archivedAt: new Date() }).where("id", "=", trip.id).execute());
    expect(await ids()).toEqual([shopping.id]);
    expect(await ids({ archived: false })).toEqual([shopping.id]);
    expect(await ids({ archived: true })).toEqual([trip.id]);
  });

  it("RF-LIS-31 (CA2): añadir, editar, marcar, desmarcar, borrar y vaciar, releyendo la lista", async () => {
    const ana = await mcp.household();
    const client = await as(ana);
    const { id: listId } = await client.newList();
    const milk = await client.addItem(listId, { name: "Leche", quantity: 1.5, unit: "l", note: "Entera", assignedToMemberId: ana.memberId });
    const bulk = await client.ok<{ items: ListItem[]; revision: number }>("lists_add_items", {
      listId,
      idempotencyKey: createId(),
      items: [{ name: "Tornillos", aisleKey: "household_hygiene" }, { name: "Pan" }, { name: "Cosa rara", aisleKey: null, quantity: 2 }],
    });
    expect(bulk.items.map((item) => item.name)).toEqual(["Tornillos", "Pan", "Cosa rara"]);
    let items = await client.items(listId);
    expect(items.map((item) => [item.name, item.quantity, item.unit, item.note, item.aisleKey, item.assignedToMemberId, item.sortOrder])).toEqual([
      ["Leche", "1.5", "l", "Entera", "dairy_eggs", ana.memberId, 1],
      ["Tornillos", null, null, null, "household_hygiene", null, 2],
      ["Pan", null, null, null, "bakery", null, 3],
      ["Cosa rara", "2", null, null, null, null, 4],
    ]);
    expect((await client.ok<ListSnapshot>("lists_get_list", { listId })).revision).toBe(bulk.revision);

    await client.ok("lists_update_item", { listId, itemId: milk.id, quantity: 2.25, note: null, assignedToMemberId: null });
    items = await client.items(listId);
    expect(items[0]).toMatchObject({ name: "Leche", quantity: "2.25", unit: "l", note: null, aisleKey: "dairy_eggs", assignedToMemberId: null });
    expect((await client.call("lists_update_item", { listId, itemId: milk.id })).code).toBe("NOTHING_TO_UPDATE");

    const breadId = bulk.items[1]?.id ?? "";
    const check = (itemId: string, checked: boolean) => client.ok("lists_check_item", { listId, itemId, checked });
    expect(await check(milk.id, true)).toMatchObject({ changed: true, isChecked: true });
    expect(await check(milk.id, true)).toMatchObject({ changed: false, isChecked: true });
    expect((await client.items(listId))[0]).toMatchObject({ isChecked: true, checkedByMemberId: ana.memberId });
    expect(await check(breadId, true)).toMatchObject({ changed: true });
    expect(await check(breadId, false)).toMatchObject({ changed: true, isChecked: false });

    expect(await client.ok("lists_delete_item", { listId, itemId: bulk.items[0]?.id })).toMatchObject({ deleted: true });
    expect((await client.call("lists_delete_item", { listId, itemId: bulk.items[0]?.id })).code).toBe("ITEM_NOT_FOUND");
    expect(await client.ok("lists_clear_checked", { listId })).toMatchObject({ cleared: 1 });
    expect((await client.items(listId)).map((item) => item.name)).toEqual(["Pan", "Cosa rara"]);
  });

  it("RF-LIS-31, RF-LIS-24, RF-LIS-25: la sección, el enlace y el precio estimado van por las herramientas de siempre, con las mismas reglas que en la web", async () => {
    const ana = await mcp.household();
    const client = await as(ana);
    const trip = await client.newList({ name: "Viaje", type: "PACKING" });
    const sectionId = createId();
    await seedReplicated([ana.householdId], (trx) => trx.insertInto("lists_section").values({ id: sectionId, householdId: ana.householdId, listId: trip.id, name: "Aseo", sortOrder: 1 }).execute());
    expect((await client.ok<ListSnapshot>("lists_get_list", { listId: trip.id })).sections).toEqual([{ id: sectionId, name: "Aseo", sortOrder: 1 }]);
    const brush = await client.addItem(trip.id, { name: "Cepillo", sectionId });
    await client.ok("lists_add_items", { listId: trip.id, idempotencyKey: createId(), items: [{ name: "Peine", sectionId }, { name: "Mapa" }] });
    expect((await client.items(trip.id)).map((item) => [item.name, item.sectionId])).toEqual([["Cepillo", sectionId], ["Peine", sectionId], ["Mapa", null]]);
    await client.ok("lists_update_item", { listId: trip.id, itemId: brush.id, sectionId: null });
    expect((await client.items(trip.id))[0]?.sectionId).toBeNull();

    const wishes = await client.newList({ name: "Deseos", type: "WISHLIST" });
    const bike = await client.addItem(wishes.id, { name: "Bici", url: "https://tienda.example/bici", estimatedPriceCents: 125_050 });
    await client.ok("lists_add_items", { listId: wishes.id, idempotencyKey: createId(), items: [{ name: "Casco", estimatedPriceCents: 3_000 }] });
    const view = await client.ok<{ items: Array<ListItem & { estimatedPriceFormatted?: string }> }>("lists_get_list", { listId: wishes.id });
    expect(view.items.map((item) => [item.name, item.url, item.estimatedPriceCents, item.estimatedPriceFormatted?.replace(/\s/g, " ")])).toEqual([
      ["Bici", "https://tienda.example/bici", 125_050, "1250,50 €"],
      ["Casco", null, 3_000, "30,00 €"],
    ]);
    await client.ok("lists_update_item", { listId: wishes.id, itemId: bike.id, url: null, estimatedPriceCents: null });
    expect((await client.items(wishes.id))[0]).toMatchObject({ url: null, estimatedPriceCents: null });

    for (const [label, values, code] of [["javascript:", { url: "javascript:alert(1)" }, "VALIDATION_ERROR"], ["precio negativo", { estimatedPriceCents: -1 }, "VALIDATION_ERROR"], ["en euros", { estimatedPriceCents: 12.5 }, "VALIDATION_ERROR"], ["sección en deseos", { sectionId }, "FIELD_NOT_ALLOWED_FOR_TYPE"]] as const) {
      expect((await client.call("lists_add_item", { listId: wishes.id, name: "Trampa", idempotencyKey: createId(), ...values })).code, label).toBe(code);
      expect((await client.call("lists_update_item", { listId: wishes.id, itemId: bike.id, ...values })).code, label).toBe(code);
    }
    expect((await client.call("lists_add_item", { listId: trip.id, name: "Trampa", idempotencyKey: createId(), url: "https://tienda.example" })).code).toBe("FIELD_NOT_ALLOWED_FOR_TYPE");
    expect(await client.items(wishes.id)).toHaveLength(2);
  });

  it("RF-LIS-31, RF-LIS-21: ver las plantillas, aplicar una a una lista y crear otra con ella; aplicarla otra vez no duplica", async () => {
    const { ana, client, listId, templateId } = await seeded();
    const other = await seeded();
    const basics = await template(ana.householdId, "Compra semanal", ["Pan", "tomates", "Arroz"]);
    const chores = await template(ana.householdId, "Limpieza", ["Fregar"], "TODO");
    const { items } = await client.ok<{ items: TemplateSummary[] }>("lists_list_templates");
    expect(items.map((item) => [item.id, item.name, item.type, item.itemCount])).toEqual([
      [templateId, "Básicos", "SHOPPING", 1],
      [basics, "Compra semanal", "SHOPPING", 3],
      [chores, "Limpieza", "TODO", 1],
    ]);

    // «Tomates» ya estaba pendiente.
    expect(await client.ok("lists_apply_template", { listId, templateId: basics, idempotencyKey: createId() })).toMatchObject({ added: 2, skipped: 1 });
    expect(await client.ok("lists_apply_template", { listId, templateId: basics, idempotencyKey: createId() })).toMatchObject({ added: 0, skipped: 3 });
    expect((await client.items(listId)).map((item) => item.name)).toEqual(["Tomates", "Pan", "Arroz"]);

    const born = await client.newList({ name: "La de la semana", templateId: chores });
    expect(born).toMatchObject({ type: "TODO", itemCount: 1 });
    expect((await client.items(born.id)).map((item) => item.name)).toEqual(["Fregar"]);

    const before = await dump();
    const apply = async (id: string) => (await client.call("lists_apply_template", { listId, templateId: id, idempotencyKey: createId() })).code;
    expect([await apply(chores), await apply(other.templateId), await apply("no-existe")]).toEqual(["TEMPLATE_TYPE_MISMATCH", "TEMPLATE_NOT_FOUND", "TEMPLATE_NOT_FOUND"]);
    expect(await dump()).toEqual(before);
  });

  it("RF-LIS-31, RF-LIS-23: la fecha de una tarea se pone, se cambia y se quita; en otro tipo de lista no existe", async () => {
    const { client, listId } = await seeded();
    const chores = await client.newList({ name: "Tareas", type: "TODO" });
    const task = await client.addItem(chores.id, { name: "Llamar al seguro", dueDate: "2099-03-01" });
    expect((await client.items(chores.id))[0]?.dueDate).toBe("2099-03-01");
    await client.ok("lists_update_item", { listId: chores.id, itemId: task.id, dueDate: null });
    expect((await client.items(chores.id))[0]?.dueDate).toBeNull();
    const add = async (id: string, dueDate: string) => (await client.call("lists_add_item", { listId: id, name: "Trampa", dueDate, idempotencyKey: createId() })).code;
    expect([await add(listId, "2099-03-01"), await add(chores.id, "1/3/2099")]).toEqual(["FIELD_NOT_ALLOWED_FOR_TYPE", "VALIDATION_ERROR"]);
  });

  it("RF-LIS-31: tools/list: lectura, destructivas y clave obligatoria donde repetir duplicaría", async () => {
    const ana = await mcp.household();
    const client = await mcp.connect(ana.key);
    const tools = (await client.listTools()).tools.filter((tool) => tool.name.startsWith("lists_"));
    await client.close();
    const names = (filter: (tool: (typeof tools)[number]) => unknown) => tools.filter(filter).map((tool) => tool.name).sort();
    expect(names((tool) => tool.annotations?.readOnlyHint)).toEqual([...READS].sort());
    expect(names((tool) => tool.annotations?.destructiveHint)).toEqual(["lists_clear_checked", "lists_delete_item"]);
    expect(names((tool) => tool.inputSchema.required?.includes("idempotencyKey"))).toEqual(["lists_add_item", "lists_add_items", "lists_apply_template", "lists_create_list"]);
    // Cada parámetro se explica a quien lo usa.
    for (const tool of tools) {
      for (const [field, schema] of Object.entries(tool.inputSchema.properties ?? {})) expect((schema as { description?: string }).description, `${tool.name}.${field}`).toBeTruthy();
    }
  });

  // -------------------------------------------------------------------------------------
  // Quién puede y dónde

  it("RF-LIS-31, RF-NUC-144: TODAS: un hogar ajeno o fuera del límite de la clave es el mismo NOT_FOUND que uno inexistente; con el módulo desactivado, MODULE_DISABLED; y ninguna escribe", async () => {
    const { ana, client, listId, itemId, templateId } = await seeded();
    const stranger = await mcp.household();
    const elsewhere = await mcp.household();
    await joinAs(elsewhere.householdId, ana);
    const scoped = await mcp.createKey(ana.userId, { householdId: elsewhere.householdId });
    const missingClient = await as({ ...stranger, householdId: "no-existe" });
    const strangerClient = await as({ ...stranger, householdId: ana.householdId });
    const disabledClient = await as(ana);
    const before = await dump();
    const each = async (check: (name: string, args: Args) => Promise<void>) => {
      for (const name of toolNames()) await check(name, argsOf(name, { listId, itemId, templateId }));
    };

    const missing = new Map<string, unknown>();
    await each(async (name, args) => {
      const reply = await missingClient.call(name, args);
      expect(reply.code, name).toBe("NOT_FOUND");
      missing.set(name, reply);
    });
    await each(async (name, args) => {
      expect(await strangerClient.call(name, args), `${name}: hogar ajeno`).toEqual(missing.get(name));
      expect(await mcp.callTool(scoped, name, { householdId: ana.householdId, ...args }), `${name}: clave limitada`).toEqual(missing.get(name));
    });
    await mcp.setModule(ana.householdId, "lists", false);
    await each(async (name, args) => expect((await disabledClient.call(name, args)).code, name).toBe("MODULE_DISABLED"));
    expect(await dump()).toEqual(before);

    // Control: con esos mismos argumentos y el módulo activo, todas funcionan.
    await mcp.setModule(ana.householdId, "lists", true);
    expect([...toolNames()].sort()).toEqual(Object.keys(VALID_ARGS).sort());
    for (const name of Object.keys(VALID_ARGS)) await client.ok(name, argsOf(name, { listId, itemId, templateId }));
  });

  it("RF-LIS-31, RF-NUC-144: LIMITED lee, añade y marca, pero ni crea listas, ni edita, ni borra, ni asigna (tampoco en bloque)", async () => {
    const { ana, listId, itemId, templateId } = await seeded();
    const luis = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const client = await as(luis);
    const before = await dump();
    for (const name of ["lists_create_list", "lists_update_item", "lists_delete_item", "lists_clear_checked"]) {
      expect((await client.call(name, argsOf(name, { listId, itemId, templateId }))).code, name).toBe("FORBIDDEN");
    }
    expect((await client.call("lists_add_item", { listId, name: "Leche", assignedToMemberId: luis.memberId, idempotencyKey: createId() })).code).toBe("FORBIDDEN");
    const bulk = await client.call("lists_add_items", { listId, items: [{ name: "Pan" }, { name: "Leche", assignedToMemberId: luis.memberId }], idempotencyKey: createId() });
    expect(bulk.data.error).toMatchObject({ code: "FORBIDDEN", data: { index: 1 } });
    expect(await dump()).toEqual(before);
    for (const name of [...READS, "lists_add_item", "lists_add_items", "lists_check_item", "lists_apply_template"]) await client.ok(name, argsOf(name, { listId, itemId, templateId }));
  });

  it("RF-LIS-31, RF-NUC-144: TODAS: un miembro sin acceso al módulo recibe FORBIDDEN y no escribe nada", async () => {
    const { ana, listId, itemId, templateId } = await seeded();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    await integrationDb().insertInto("core_member_module_access").values({ householdId: ana.householdId, memberId: luis.memberId, moduleId: "lists", access: "NONE" }).execute();
    const client = await as(luis);
    const before = await dump();
    for (const name of toolNames()) expect((await client.call(name, argsOf(name, { listId, itemId, templateId }))).code, name).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
  });

  it("RF-LIS-32, RF-LIS-31: hogar archivado → HOUSEHOLD_NOT_WRITABLE; lista archivada → LIST_ARCHIVED; las dos se siguen leyendo; «Saldando cuentas» deja escribir", async () => {
    const { ana, client, listId, itemId, templateId } = await seeded();
    const before = await dump();
    const tools = await as(ana);
    await mcp.setStatus(ana.householdId, "ARCHIVED");
    for (const name of toolNames()) expect((await tools.call(name, argsOf(name, { listId, itemId, templateId }))).code, name).toBe(READS.includes(name) ? null : "HOUSEHOLD_NOT_WRITABLE");
    expect(await dump()).toEqual(before);

    await mcp.setStatus(ana.householdId, "SETTLING");
    await seedReplicated([ana.householdId], (trx) => trx.updateTable("lists_list").set({ archivedAt: new Date() }).where("id", "=", listId).execute());
    const archived = await dump();
    for (const name of LIST_WRITES) expect((await client.call(name, argsOf(name, { listId, itemId, templateId }))).code, name).toBe("LIST_ARCHIVED");
    expect(await dump()).toEqual(archived);
    await client.ok("lists_get_list", { listId });

    await seedReplicated([ana.householdId], (trx) => trx.updateTable("lists_list").set({ archivedAt: null }).where("id", "=", listId).execute());
    const settling = await as(ana);
    for (const name of Object.keys(VALID_ARGS)) await settling.ok(name, argsOf(name, { listId, itemId, templateId }));
  });

  it("RF-LIS-02, RF-LIS-31: la lista privada de otro miembro no existe para ninguna herramienta, tampoco siendo OWNER", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const owner = await as(ana);
    const author = await as(luis);
    const { id: listId } = await author.newList({ name: "Regalo sorpresa", private: true });
    const { id: itemId } = await author.addItem(listId, { name: "Bicicleta" });
    const before = await dump();
    const missing = (await owner.call("lists_get_list", { listId: "no-existe" })).data;
    expect(missing.error.code).toBe("LIST_NOT_FOUND");
    for (const name of ["lists_get_list", ...LIST_WRITES]) expect((await owner.call(name, argsOf(name, { listId, itemId }))).data, name).toEqual(missing);
    for (const archived of [false, true]) {
      await seedReplicated([ana.householdId], (trx) => trx.updateTable("lists_list").set({ archivedAt: archived ? new Date() : null }).where("id", "=", listId).execute());
      expect(await owner.ok("lists_list_lists", { archived })).toMatchObject({ items: [] });
      expect((await author.ok<{ items: List[] }>("lists_list_lists", { archived })).items).toHaveLength(1);
    }
    await seedReplicated([ana.householdId], (trx) => trx.updateTable("lists_list").set({ archivedAt: null }).where("id", "=", listId).execute());
    expect(await dump()).toEqual(before);

    // En la lista privada solo se puede asignar a su propietario.
    const reply = await author.call("lists_update_item", { listId, itemId, assignedToMemberId: ana.memberId });
    expect(reply.code).toBe("ASSIGNEE_NOT_ALLOWED");
    expect((await author.items(listId)).map((item) => item.name)).toEqual(["Bicicleta"]);
  });

  it("RF-LIS-31: los identificadores de lista, elemento o miembro de otro hogar (también mío) no valen en éste", async () => {
    const here = await seeded();
    const there = await seeded();
    await joinAs(there.ana.householdId, here.ana);
    const client = await as(here.ana);
    const { id: secondList } = await client.newList({ name: "Segunda" });
    const before = await dump();
    for (const name of ["lists_get_list", ...LIST_WRITES]) expect((await client.call(name, argsOf(name, there))).code, name).toBe("LIST_NOT_FOUND");
    for (const name of ["lists_update_item", "lists_check_item", "lists_delete_item"]) {
      expect((await client.call(name, argsOf(name, { listId: here.listId, itemId: there.itemId }))).code, `${name}: de otro hogar`).toBe("ITEM_NOT_FOUND");
      expect((await client.call(name, argsOf(name, { listId: secondList, itemId: here.itemId }))).code, `${name}: de otra lista`).toBe("ITEM_NOT_FOUND");
    }
    const assign = await client.call("lists_add_items", { listId: here.listId, idempotencyKey: createId(), items: [{ name: "Pan", assignedToMemberId: there.ana.memberId }] });
    expect(assign.data.error).toMatchObject({ code: "ASSIGNEE_NOT_ALLOWED", data: { index: 0, field: "assignedToMemberId" } });
    expect(await dump()).toEqual(before);
  });

  // -------------------------------------------------------------------------------------
  // Reintentos

  it("RF-LIS-31 (idempotencia): misma clave y datos → el mismo resultado sin duplicar, también a la vez; con otros datos, CONFLICT", async () => {
    const { ana, client, listId } = await seeded();
    const cases: Array<{ name: string; args: Args; other: Args }> = [
      { name: "lists_create_list", args: { name: "Única" }, other: { name: "Distinta" } },
      { name: "lists_add_item", args: { listId, name: "Leche", quantity: 2 }, other: { listId, name: "Leche", quantity: 3 } },
      { name: "lists_add_items", args: { listId, items: [{ name: "Pan" }, { name: "Pan" }] }, other: { listId, items: [{ name: "Pan" }] } },
    ];
    for (const { name, args, other } of cases) {
      const parallel = await as(ana);
      const idempotencyKey = createId();
      const replies = await Promise.all(Array.from({ length: 5 }, () => parallel.ok(name, { ...args, idempotencyKey })));
      replies.push(await parallel.ok(name, { ...args, idempotencyKey }));
      for (const reply of replies) expect(reply, name).toEqual(replies[0]);
      expect((await parallel.call(name, { ...other, idempotencyKey })).code, name).toBe("CONFLICT");
    }
    expect((await client.items(listId)).map((item) => item.name)).toEqual(["Tomates", "Leche", "Pan", "Pan"]);
    const { items } = await client.ok<{ items: List[] }>("lists_list_lists");
    expect(items.map((list) => list.name)).toEqual(["Compra", "Única"]);
  });

  it("RF-LIS-31 (idempotencia): si el proceso cae antes de guardar la respuesta, repetir un alta no duplica", async () => {
    const { ana, client, listId } = await seeded();
    const cases: Array<{ name: string; args: Args; other: Args }> = [
      { name: "lists_create_list", args: { name: "Única", private: true }, other: { name: "Única" } },
      { name: "lists_add_item", args: { listId, name: "Leche" }, other: { listId, name: "Queso" } },
      { name: "lists_add_items", args: { listId, items: [{ name: "Pan" }, { name: "Huevos", quantity: 12 }] }, other: { listId, items: [{ name: "Pan" }, { name: "Queso" }] } },
    ];
    const forget = () => integrationDb().deleteFrom("core_idempotency_key").where("householdId", "=", ana.householdId).execute();
    for (const { name, args, other } of cases) {
      const idempotencyKey = createId();
      const first = await client.ok(name, { ...args, idempotencyKey });
      const before = await client.items(listId);
      await forget();
      expect(await client.ok(name, { ...args, idempotencyKey }), name).toEqual(first);
      // Sin la respuesta guardada y con otros datos, el propio elemento delata la clave repetida.
      await forget();
      expect((await client.call(name, { ...other, idempotencyKey })).code, name).toBe("ID_CONFLICT");
      expect(await client.items(listId), name).toEqual(before);
    }
    const { items } = await client.ok<{ items: List[] }>("lists_list_lists");
    expect(items.map((list) => list.name)).toEqual(["Compra", "Única"]);
  });

  // -------------------------------------------------------------------------------------
  // Alta en bloque

  it("RF-LIS-31: lists_add_items entra entera o no entra, y el error dice qué elemento falla sin repetir su texto", async () => {
    const { client, listId } = await seeded();
    const before = await dump();
    const add = (items: unknown[]) => client.call("lists_add_items", { listId, items, idempotencyKey: createId() });
    const bad: Array<[Args, string, Args]> = [
      [{ name: "   " }, "VALIDATION_ERROR", { index: 1, field: "name" }],
      [{ name: "Secreto", aisleKey: "pasillo_inventado" }, "INVALID_AISLE", { index: 1 }],
      [{ name: "Secreto", quantity: 1.2345 }, "VALIDATION_ERROR", { index: 1, field: "quantity" }],
      [{ name: "Secreto", note: "x".repeat(501) }, "VALIDATION_ERROR", { index: 1, field: "note" }],
    ];
    for (const [item, code, data] of bad) {
      const reply = await add([{ name: "Pan" }, item, { name: "Huevos" }]);
      expect(reply.data.error, JSON.stringify(item)).toMatchObject({ code, data });
      expect(JSON.stringify(reply.data)).not.toContain("Secreto");
    }
    const unknown = await add([{ name: "Pan" }, { name: "Leche", id: createId() }]);
    expect(unknown.data.error).toMatchObject({ code: "VALIDATION_ERROR", data: { issues: [{ path: "items.1" }] } });
    for (const size of [0, 51]) expect((await add(Array.from({ length: size }, (_, index) => ({ name: `Cosa ${index}` })))).code, String(size)).toBe("VALIDATION_ERROR");
    expect((await client.call("lists_add_items", { listId: "no-existe", items: [{ name: "Pan" }], idempotencyKey: createId() })).data.error.data).toBeUndefined();
    expect(await dump()).toEqual(before);

    const names = Array.from({ length: 50 }, (_, index) => `Cosa ${index}`);
    await client.ok("lists_add_items", { listId, items: names.map((name) => ({ name })), idempotencyKey: createId() });
    expect((await client.items(listId)).map((item) => item.name)).toEqual(["Tomates", ...names]);
  });

  it("RF-LIS-31: lists_add_items respeta el máximo de 500 elementos de la lista, sin añadir los que sí cabían", async () => {
    const { ana, client, listId } = await seeded();
    await seedReplicated([ana.householdId], (trx) =>
      trx.insertInto("lists_item")
      .values(Array.from({ length: 497 }, (_, index) => ({ id: createId(), householdId: ana.householdId, listId, name: `Relleno ${index}`, sortOrder: index + 2, updatedAt: new Date() })))
      .execute(),
    );
    const add = (count: number) => client.call("lists_add_items", { listId, items: Array.from({ length: count }, () => ({ name: "Pan" })), idempotencyKey: createId() });
    const full = await add(3);
    expect(full.data.error).toMatchObject({ code: "ITEM_LIMIT_REACHED", data: { index: 2, max: 500 } });
    expect(await client.items(listId)).toHaveLength(498);
    expect((await add(2)).isError).toBe(false);
    expect((await client.call("lists_add_item", { listId, name: "Pan", idempotencyKey: createId() })).code).toBe("ITEM_LIMIT_REACHED");
    expect(await client.items(listId)).toHaveLength(500);
  });

  it("RF-LIS-31: un id de elemento ya usado en otro hogar es ID_CONFLICT con su índice, y no entra ninguno", async () => {
    const { ana, client, listId } = await seeded();
    const other = await seeded();
    const idempotencyKey = createId();
    const taken = deterministicId([ana.householdId, ana.userId, "lists_add_items", idempotencyKey, "1"]);
    await seedReplicated([other.ana.householdId], (trx) => trx.insertInto("lists_item").values({ id: taken, householdId: other.ana.householdId, listId: other.listId, name: "Pan", sortOrder: 2, updatedAt: new Date() }).execute());
    const before = await dump();
    const reply = await client.call("lists_add_items", { listId, idempotencyKey, items: [{ name: "Leche" }, { name: "Pan" }, { name: "Huevos" }] });
    expect(reply.data.error).toMatchObject({ code: "ID_CONFLICT", data: { index: 1 } });
    expect(await dump()).toEqual(before);
  });

  it("RF-LIS-08, RF-LIS-31: la cantidad es un número positivo; un texto, cero o una clave inventada → VALIDATION_ERROR sin escribir", async () => {
    const { client, listId, itemId } = await seeded();
    const before = await dump();
    for (const extra of [{ quantity: "1.5" }, { quantity: 0 }, { quantity: -1 }, { quantity: 100_001 }, { cantidad: 2 }]) {
      const label = JSON.stringify(extra);
      expect((await client.call("lists_add_item", { listId, name: "Leche", idempotencyKey: createId(), ...extra })).code, label).toBe("VALIDATION_ERROR");
      expect((await client.call("lists_update_item", { listId, itemId, ...extra })).code, label).toBe("VALIDATION_ERROR");
    }
    expect((await client.call("lists_add_item", { listId, name: "Leche" })).code).toBe("VALIDATION_ERROR");
    expect(await dump()).toEqual(before);
    await client.addItem(listId, { name: "Leche", quantity: 1.5 });
    expect((await client.items(listId)).at(-1)).toMatchObject({ name: "Leche", quantity: "1.5" });
  });

  // -------------------------------------------------------------------------------------
  // Actividad

  it("RF-NUC-148 (actividad): crear y vaciar una lista quedan como hechos por la API en nombre de la persona; de una privada no se anota nada", async () => {
    const ana = await mcp.household();
    const client = await as(ana);
    const activity = () => integrationDb().selectFrom("core_activity").select(["event", "actorKind", "actorMemberId", "refId"]).where("householdId", "=", ana.householdId).orderBy("createdAt").orderBy("id").execute();
    const useAll = async (args: Args) => {
      const { id: listId } = await client.newList(args);
      const { id: itemId } = await client.addItem(listId, { name: "Leche" });
      await client.ok("lists_check_item", { listId, itemId, checked: true });
      expect(await client.ok("lists_clear_checked", { listId })).toMatchObject({ cleared: 1 });
      return listId;
    };
    await useAll({ private: true });
    expect(await activity()).toEqual([]);
    const listId = await useAll({});
    const anotado = { actorKind: "api", actorMemberId: ana.memberId, refId: listId };
    expect(await activity()).toEqual([
      { event: "lists.list.created", ...anotado },
      { event: "lists.list.checkedCleared", ...anotado },
    ]);
  });

  it("RF-NUC-147: cada herramienta registrada de Listas se ha ejecutado de verdad en este fichero", () => {
    expect(toolNames()).toHaveLength(11);
    expect(toolNames().filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
