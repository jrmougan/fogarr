import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SyncPage } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { List, ListItem, ListSection } from "@fogarr/module-lists/domain/types";
import { runExports } from "@/core/export";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { readZip } from "@/core/testing/zip";
import { listsListTarget } from "@/modules/lists/server/list-target";
import { H, type Person, type Reply } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Listas compartidas con algunas personas (docs/spec/03-listas.md, RF-LIS-26) contra PostgreSQL REAL. Ana
// crea una con Carlos; Dani (ADMIN) y Mario se quedan fuera, y no se enteran por ninguna vía. Lo que cuelga
// de un recordatorio, en `entity-visibility.int.test.ts`; la réplica entera, en `lists-sync.int.test.ts`.

const LIST = "Aniversario sorpresa de Mario";
const PENDING = "Reservar el restaurante giratorio";
const CHECKED = "Encargar la tarta de violetas";
const SECTION = "Preparativos del aniversario";
const NOTE = "Que no se entere nadie más";
const SECRETS = [LIST, PENDING, CHECKED, SECTION, NOTE, "giratorio", "violetas"];
const TOMORROW = addToPlainDate(todayIn("Europe/Madrid", new Date()), { days: 1 });

describe.skipIf(!integrationDatabaseAvailable())("listas compartidas con algunas personas (PostgreSQL)", () => {
  let s: ListsServer;
  let picture: Buffer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_restr");
    picture = await s.image();
  });
  beforeEach(() => s.forgetRateLimits());
  afterAll(async () => {
    await s?.stop();
  });
  const mcp = createMcpHarness(() => s.app);

  const rowOf = (listId: string) => integrationDb().selectFrom("lists_list").selectAll().where("id", "=", listId).executeTakeFirstOrThrow();
  const noticesOf = async (at: Home, listId: string) =>
    (await integrationDb().selectFrom("core_notification").select("recipientMemberId").where("householdId", "=", at.id).where("type", "=", "lists.list.shared").where("refId", "=", listId).orderBy("createdAt").execute()).map((row) => row.recipientMemberId);
  const secretless = (text: string, where: string) => {
    for (const secret of SECRETS) expect(text, where).not.toContain(secret);
  };
  const patch = (at: Home, user: Person, listId: string, body: Record<string, unknown>) => user.send("PATCH", s.L(at, `/lists/${listId}`), body);

  interface Secret {
    list: List;
    item: ListItem;
    checked: ListItem;
    section: ListSection;
    photo: string;
  }
  async function secret(at: Home, type = "TODO"): Promise<Secret> {
    const list = await s.newList(at, s.ana, { name: LIST, type, visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos] });
    const section = await s.addSection(at, s.ana, list.id, { name: SECTION });
    const item = await s.addItem(at, s.ana, list.id, { name: PENDING, note: NOTE, sectionId: section.id, assignedToMemberId: at.carlos, dueDate: TOMORROW });
    const checked = await s.addItem(at, s.carlos, list.id, { name: CHECKED });
    await s.check(at, s.carlos, checked);
    const photo = await s.upload(at.id, s.ana, picture);
    await s.editItem(at, s.ana, item, { photoAttachmentId: photo });
    return { list, item, checked, section, photo };
  }

  describe("quién la ve (CA1)", () => {
    it("RF-LIS-26 CA1: quien no está incluido recibe, en cada ruta que lleva su id, el mismo 404 que por una que no existe, y nada cambia", async () => {
      const at = await s.home();
      const { list, item, section } = await secret(at);
      const calls: ReadonlyArray<[string, (ids: { list: string; item: string; section: string }) => string, unknown?]> = [
        ["GET", (ids) => `/lists/${ids.list}`],
        ["PATCH", (ids) => `/lists/${ids.list}`, { name: "Mía" }],
        ["PATCH", (ids) => `/lists/${ids.list}`, { visibility: "HOUSEHOLD", sharedWithMemberIds: [] }],
        ["PATCH", (ids) => `/lists/${ids.list}`, { visibility: "HOUSEHOLD" }],
        ["PUT", (ids) => `/lists/${ids.list}/members`, { memberIds: [at.mario] }],
        ["DELETE", (ids) => `/lists/${ids.list}`],
        ["POST", (ids) => `/lists/${ids.list}/archive`],
        ["POST", (ids) => `/lists/${ids.list}/restore`],
        ["POST", (ids) => `/lists/${ids.list}/clear-checked`],
        ["POST", (ids) => `/lists/${ids.list}/reset`],
        ["POST", (ids) => `/lists/${ids.list}/apply-template`, { templateId: createId() }],
        ["GET", (ids) => `/lists/${ids.list}/recurrence`],
        ["PUT", (ids) => `/lists/${ids.list}/recurrence`, { mode: "RESET", unit: "WEEK", every: 1, anchorDate: TOMORROW }],
        ["DELETE", (ids) => `/lists/${ids.list}/recurrence`],
        ["POST", (ids) => `/lists/${ids.list}/items`, { name: "Colado" }],
        ["PUT", (ids) => `/lists/${ids.list}/items/order`, { order: [item.id] }],
        ["PATCH", (ids) => `/lists/${ids.list}/items/${ids.item}`, { name: "Otro" }],
        ["DELETE", (ids) => `/lists/${ids.list}/items/${ids.item}`],
        ["POST", (ids) => `/lists/${ids.list}/items/${ids.item}/check`],
        ["POST", (ids) => `/lists/${ids.list}/items/${ids.item}/uncheck`],
        ["POST", (ids) => `/lists/${ids.list}/sections`, { name: "Colada" }],
        ["PUT", (ids) => `/lists/${ids.list}/sections/order`, { order: [section.id] }],
        ["PATCH", (ids) => `/lists/${ids.list}/sections/${ids.section}`, { name: "Otra" }],
        ["DELETE", (ids) => `/lists/${ids.list}/sections/${ids.section}`],
      ];
      const before = await rowOf(list.id);
      for (const [method, path, body] of calls) {
        const real = { list: list.id, item: item.id, section: section.id };
        const [hidden, missing] = [await s.dani.send(method, s.L(at, path(real)), body), await s.dani.send(method, s.L(at, path({ list: createId(), item: createId(), section: createId() })), body)];
        const label = `${method} ${path({ list: ":list", item: ":item", section: ":section" })}`;
        expect([hidden.status, hidden.code], label).toEqual([404, "LIST_NOT_FOUND"]);
        const blur = (reply: Reply) => JSON.parse(reply.text.replaceAll(/"requestId":"[^"]*"/g, '"requestId":""')) as unknown;
        expect(blur(hidden), label).toEqual(blur(missing));
        expect((await s.mario.send(method, s.L(at, path(real)), body)).status, label).toBe(404);
      }
      // Meter un elemento suyo en una lista propia tampoco funciona.
      const own = await s.newList(at, s.mario, { name: "De Mario", type: "TODO" });
      expect((await s.mario.send("PATCH", s.L(at, `/lists/${own.id}/items/${item.id}`), { name: "x" })).code).toBe("ITEM_NOT_FOUND");
      expect(await rowOf(list.id)).toEqual(before);
    });

    it("RF-LIS-26 CA1: ni el índice, ni la búsqueda, ni la actividad, ni las entidades, ni las fotos, ni las sugerencias, ni los destinos, ni MCP, ni /sync la enseñan a quien no está incluido", { timeout: 60_000 }, async () => {
      const at = await s.home();
      const { list, item, checked, section, photo } = await secret(at);
      const shopping = await s.newList(at, s.ana, { name: LIST, type: "SHOPPING", visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos] });
      await s.addItem(at, s.ana, shopping.id, { name: PENDING });
      const ids = [list.id, item.id, checked.id, section.id, shopping.id, photo];

      const ref = (entityType: string, entityId: string) => ({ moduleId: "lists", entityType, entityId });
      const targets = async (user: Person) => (await listsListTarget.listTargets(await s.contextOf(at, user))).map((target) => target.listId);
      const reads = async (user: Person): Promise<Record<string, string>> => {
        const key = await mcp.createKey(user.id, { householdId: at.id });
        const text = async (path: string) => {
          const reply = await user.send("GET", H(at.id, path));
          expect(reply.status, path).toBe(200);
          return reply.text;
        };
        return {
          index: await text("/lists/lists"),
          archived: await text("/lists/lists?archived=true"),
          search: await text(`/search?q=${encodeURIComponent("sorpresa")}`),
          searchItem: await text(`/search?q=${encodeURIComponent("giratorio")}`),
          activity: await text("/activity?limit=100"),
          suggestions: await text("/lists/suggestions?type=SHOPPING"),
          sync: await text("/sync?scope=lists"),
          resolved: (await user.send("POST", H(at.id, "/entities/resolve"), { refs: [ref("list", list.id), ref("listItem", item.id), ref("listItem", checked.id)] })).text,
          mcpLists: JSON.stringify(await mcp.ok(key, "lists_list_lists", { householdId: at.id })),
          mcpSearch: JSON.stringify(await mcp.ok(key, "core_search", { householdId: at.id, query: "sorpresa" })),
        };
      };
      for (const user of [s.dani, s.mario, s.eva]) {
        for (const [where, text] of Object.entries(await reads(user))) {
          secretless(text, `${user.name}: ${where}`);
          for (const id of ids) expect(text, `${user.name}: ${where}`).not.toContain(id);
        }
        expect(await targets(user), user.name).toEqual([at.shopping]);
        const itemsOf = await user.send("GET", H(at.id, `/activity?refModule=lists&refType=list&refId=${list.id}`));
        expect(itemsOf.json["items"] ?? [], user.name).toEqual([]);
        for (const path of [`/attachments/${photo}/content`, `/attachments/${photo}/content?variant=thumb`, `/attachments?refModule=lists&refType=listItem&refId=${item.id}`]) {
          expect((await s.raw(user, "GET", H(at.id, path))).status, `${user.name}: ${path}`).toBe(404);
        }
        const key = await mcp.createKey(user.id, { householdId: at.id });
        const denied = await mcp.callTool(key, "lists_get_list", { householdId: at.id, listId: list.id });
        const missing = await mcp.callTool(key, "lists_get_list", { householdId: at.id, listId: createId() });
        expect(denied, user.name).toEqual(missing);
        expect(denied.isError).toBe(true);
        await expect(listsListTarget.addItem(await s.contextOf(at, user), { listId: shopping.id, text: "Colado", quantity: null, note: null } as Parameters<typeof listsListTarget.addItem>[1])).rejects.toMatchObject({ status: 404 });
      }
      // Que lo anterior no pase por mirar donde no es: quien está incluido sí la encuentra en cada sitio.
      const mine = await reads(s.carlos);
      for (const where of ["index", "search", "sync", "resolved", "mcpLists", "mcpSearch"]) expect(mine[where], where).toContain(LIST);
      expect(mine["searchItem"]).toContain(PENDING);
      // Lo que se escribe en ella no se anota en el hogar ni se recuerda como sugerencia, tampoco para los suyos.
      secretless(String(mine["activity"]) + String(mine["suggestions"]), "actividad y sugerencias de Carlos");
      expect((await targets(s.carlos)).sort()).toEqual([at.shopping, shopping.id].sort());
      expect((await s.raw(s.carlos, "GET", H(at.id, `/attachments/${photo}/content`))).status).toBe(200);
    });

    it("RF-LIS-26 CA1, RF-LIS-34 (exportación): la de un propietario que no está incluido no lleva la lista, y la de quien la creó, sí", async () => {
      const at = await s.home();
      // Carlos la comparte con Mario; quien exporta es Ana, la propietaria del hogar.
      const list = await s.newList(at, s.carlos, { name: LIST, type: "TODO", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario] });
      const section = await s.addSection(at, s.carlos, list.id, { name: SECTION });
      const item = await s.addItem(at, s.carlos, list.id, { name: PENDING, sectionId: section.id, dueDate: TOMORROW });
      const exported = async () => {
        await integrationDb().deleteFrom("core_household_export").where("householdId", "=", at.id).execute();
        await s.ok(s.ana.send("POST", H(at.id, "/exports")));
        await runExports({ now: new Date(), signal: new AbortController().signal });
        const current = (await s.ok<{ export: { id: string; status: string } }>(s.ana.send("GET", H(at.id, "/exports/current")))).export;
        const zip = await s.raw(s.ana, "GET", H(at.id, `/exports/${current.id}/download`));
        expect(zip.status, JSON.stringify(current)).toBe(200);
        return [...readZip(zip.bytes).values()].map(String).join("\n");
      };
      const without = await exported();
      secretless(without, "exportación");
      for (const id of [list.id, section.id, item.id]) expect(without).not.toContain(id);
      await s.ok(s.setMembers(at, s.carlos, list.id, [at.mario, at.ana]));
      expect(await exported()).toContain(PENDING);
    });

    it("RF-LIS-26, RF-LIS-15 CA2: las personas incluidas la editan como cualquiera, y solo se asigna a quien la ve", async () => {
      const at = await s.home();
      const { list, item } = await secret(at);
      await s.editItem(at, s.carlos, item, { note: "Para dos", assignedToMemberId: at.ana });
      await s.check(at, s.carlos, item);
      expect((await patch(at, s.carlos, list.id, { name: "Aniversario" })).status).toBe(200);
      for (const memberId of [at.mario, at.dani]) {
        expect((await s.ana.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "x", assignedToMemberId: memberId })).code).toBe("ASSIGNEE_NOT_ALLOWED");
      }
    });
  });

  describe("quién decide con quién se comparte (CA2 y CA3)", () => {
    it("RF-LIS-26 CA2, CA3: solo quien la creó cambia las personas o la visibilidad; a los demás incluidos, 403; a quien no la ve, 404", async () => {
      const at = await s.home();
      const { list } = await secret(at);
      expect((await s.setMembers(at, s.carlos, list.id, [at.carlos, at.eva])).status).toBe(403);
      for (const body of [{ sharedWithMemberIds: [at.eva] }, { visibility: "PRIVATE" }, { visibility: "HOUSEHOLD", sharedWithMemberIds: [] }]) expect((await patch(at, s.carlos, list.id, body)).status, JSON.stringify(body)).toBe(403);
      expect((await s.setMembers(at, s.dani, list.id, [at.dani])).status).toBe(404);
      expect((await rowOf(list.id)).sharedWithMemberIds).toEqual([at.carlos]);
      // Una del hogar tampoco la restringe quien no la creó, ni siendo ADMIN u OWNER.
      const shared = await s.newList(at, s.carlos, { name: "De Carlos" });
      for (const user of [s.ana, s.dani, s.mario]) expect((await patch(at, user, shared.id, { visibility: "RESTRICTED" })).status, user.name).toBe(403);
      expect((await rowOf(shared.id)).visibility).toBe("HOUSEHOLD");
    });

    it("RF-LIS-26 CA2: se guarda sin repetidos y sin quien la creó; repetir lo mismo no cambia nada ni avisa", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.ana, { name: LIST, visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos, at.ana, at.carlos] });
      expect(list.sharedWithMemberIds).toEqual([at.carlos]);
      const before = await rowOf(list.id);
      for (const memberIds of [[at.carlos], [at.ana, at.carlos, at.carlos]]) expect(await s.ok(s.setMembers(at, s.ana, list.id, memberIds))).toMatchObject({ revision: before.revision });
      expect((await patch(at, s.ana, list.id, { visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos] })).status).toBe(200);
      // Cambiarle el nombre sin decir nada de las personas las conserva.
      await s.ok(patch(at, s.ana, list.id, { visibility: "RESTRICTED", name: "Otro nombre" }));
      expect(await rowOf(list.id)).toMatchObject({ sharedWithMemberIds: [at.carlos], revision: before.revision + 1, name: "Otro nombre" });
      expect(await noticesOf(at, list.id)).toEqual([at.carlos]);
    });

    it("RF-LIS-26: personas que no valen responden lo mismo sean de otro hogar, hayan salido o no existan; y fuera de RESTRICTED no se eligen", async () => {
      const at = await s.home();
      const other = await s.home("Otra casa");
      const gone = await s.join(at.id, null, "MEMBER", "Se fue");
      await integrationDb().updateTable("core_member").set({ status: "REMOVED", leftAt: new Date() }).where("id", "=", gone).execute();
      const list = await s.newList(at, s.ana, { name: LIST, visibility: "RESTRICTED" });
      const answers = new Set<string>();
      for (const id of [other.mario, gone, createId()]) {
        for (const reply of [
          await s.setMembers(at, s.ana, list.id, [at.carlos, id]),
          await patch(at, s.ana, list.id, { name: "No llega a cambiar", sharedWithMemberIds: [id] }),
          await s.ana.send("POST", s.L(at, "/lists"), { name: "Nueva", visibility: "RESTRICTED", sharedWithMemberIds: [id] }),
        ]) {
          expect([reply.status, reply.code]).toEqual([422, "INVALID_MEMBERS"]);
          expect(reply.text).not.toContain(id);
          answers.add(reply.text.replaceAll(/"requestId":"[^"]*"/g, ""));
        }
      }
      expect(answers.size).toBe(1);
      expect(await rowOf(list.id)).toMatchObject({ name: LIST, sharedWithMemberIds: [] });

      const open = await s.newList(at, s.ana, { name: "Abierta" });
      const refused = [
        await s.setMembers(at, s.ana, open.id, [at.carlos]),
        await s.setMembers(at, s.ana, open.id, []),
        await patch(at, s.ana, open.id, { sharedWithMemberIds: [at.carlos] }),
        await patch(at, s.ana, open.id, { visibility: "PRIVATE", sharedWithMemberIds: [at.carlos] }),
        await s.ana.send("POST", s.L(at, "/lists"), { name: "Nueva", sharedWithMemberIds: [at.carlos] }),
      ];
      expect(refused.map((reply) => [reply.status, reply.code])).toEqual(refused.map(() => [422, "NOT_RESTRICTED"]));
      // Vacía vale: la mandan los clientes al dejar de restringirla.
      expect((await patch(at, s.ana, open.id, { visibility: "PRIVATE", sharedWithMemberIds: [] })).status).toBe(200);
      expect((await s.ana.send("POST", s.L(at, "/lists"), { name: "Nueva", sharedWithMemberIds: [] })).status).toBe(201);
    });

    it("RF-LIS-26: una aplicación anterior que la renombra diciendo «del hogar» no la abre: 422 y no cambia ni el nombre", async () => {
      const at = await s.home();
      const { list } = await secret(at);
      const before = await rowOf(list.id);
      const reply = await patch(at, s.ana, list.id, { name: "Renombrada", visibility: "HOUSEHOLD" });
      expect([reply.status, reply.code]).toEqual([422, "VALIDATION_ERROR"]);
      expect(reply.json["data"]).toMatchObject({ field: "sharedWithMemberIds" });
      expect(await rowOf(list.id)).toEqual(before);
      const opened = await s.ok<List>(patch(at, s.ana, list.id, { visibility: "HOUSEHOLD", sharedWithMemberIds: [] }));
      expect(opened).toMatchObject({ visibility: "HOUSEHOLD", sharedWithMemberIds: [] });
    });

    it("RF-LIS-26 CA2: sin quien la creó, cualquiera de los incluidos cambia las personas; puede quitarse si queda alguien que la vea", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: LIST, visibility: "RESTRICTED", sharedWithMemberIds: [at.mario, at.dani] });
      await s.ok(s.ana.send("DELETE", H(at.id, `/members/${at.carlos}`)));
      await s.deliver(at);
      expect((await rowOf(list.id)).archivedAt).toBeNull();
      expect(await s.ok(s.setMembers(at, s.mario, list.id, [at.mario, at.eva]))).toMatchObject({ sharedWithMemberIds: [at.mario, at.eva].sort() });
      expect((await s.dani.send("GET", s.L(at, `/lists/${list.id}`))).status).toBe(404);
      const emptied = await s.setMembers(at, s.mario, list.id, []);
      expect([emptied.status, emptied.code]).toEqual([422, "INVALID_MEMBERS"]);
      await s.ok(s.setMembers(at, s.mario, list.id, [at.eva]));
      expect((await s.mario.send("GET", s.L(at, `/lists/${list.id}`))).status).toBe(404);
      // La que queda no se puede quitar.
      expect((await s.setMembers(at, s.eva, list.id, [])).status).toBeGreaterThanOrEqual(400);
      expect((await rowOf(list.id)).sharedWithMemberIds).toEqual([at.eva]);
    });

    it("RF-LIS-26 CA3: abrirla al hogar no puede hacerlo un incluido mientras quien la creó está; si se va, sí, y si vuelve, otra vez no", async () => {
      const at = await s.home();
      const open = { visibility: "HOUSEHOLD", sharedWithMemberIds: [] };
      const newSecret = () => s.newList(at, s.carlos, { name: LIST, type: "TODO", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario, at.dani] });
      const [first, second] = [await newSecret(), await newSecret()];
      const task = await s.addItem(at, s.carlos, first.id, { name: PENDING, dueDate: TOMORROW });
      await s.check(at, s.carlos, task);
      await s.editItem(at, s.carlos, task, { name: "Recado del sábado" });
      await s.ok(patch(at, s.carlos, first.id, { name: "Cena del sábado" }));
      const refused = async (listId: string, user: Person, body: object, status: number) => {
        const before = await rowOf(listId);
        expect((await patch(at, user, listId, { ...body })).status, `${user.name} ${JSON.stringify(body)}`).toBe(status);
        expect(await rowOf(listId)).toEqual(before);
      };

      // Está: ni un miembro ni un ADMIN incluidos; la propietaria del hogar, que no la ve, ni sabe que existe.
      await refused(first.id, s.mario, open, 403);
      await refused(first.id, s.dani, open, 403);
      await refused(first.id, s.ana, open, 404);

      // Se va.
      await s.ok(s.ana.send("DELETE", H(at.id, `/members/${at.carlos}`)));
      await s.deliver(at);
      await refused(first.id, s.ana, open, 404);
      await refused(first.id, s.mario, { visibility: "PRIVATE" }, 403);
      await refused(first.id, s.dani, { visibility: "PRIVATE" }, 403);
      // Sin decir que se sabe que es restringida, sigue sin abrirse.
      await refused(first.id, s.mario, { visibility: "HOUSEHOLD" }, 422);
      expect(await s.ok<List>(patch(at, s.mario, first.id, open))).toMatchObject({ visibility: "HOUSEHOLD", ownerMemberId: null, sharedWithMemberIds: [] });
      // Quien empieza a verla recibe lo que hay, sin rastro de cómo se llamaba.
      expect((await s.snapshot(at, s.eva, first.id)).items.map((item) => item.name)).toEqual(["Recado del sábado"]);
      expect((await integrationDb().selectFrom("core_sync_change").select("entityId").where("householdId", "=", at.id).where("entityId", "in", [first.id, task.id]).where("audience", "is", null).execute()).map((row) => row.entityId).sort()).toEqual([first.id, task.id].sort());
      for (const path of ["/activity?limit=100", "/reminders?status=CLOSED"]) {
        const { status, text } = await s.eva.send("GET", H(at.id, path));
        expect(status, path).toBe(200);
        secretless(text, path);
      }

      // Vuelve, con la otra aún restringida: manda otra vez.
      const { token } = await s.ok<{ token: string }>(s.ana.send("POST", H(at.id, "/invites"), { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }));
      await s.ok(s.carlos.send("POST", "/api/v1/invites/claim", { token }));
      expect(await s.memberOf(at.id, s.carlos)).toMatchObject({ id: at.carlos, status: "ACTIVE" });
      await refused(second.id, s.mario, open, 403);
      expect((await s.setMembers(at, s.mario, second.id, [at.mario, at.eva])).status).toBe(403);
      expect(await s.ok<List>(patch(at, s.carlos, second.id, open))).toMatchObject({ visibility: "HOUSEHOLD" });
    });
  });

  describe("avisos y actividad", () => {
    it("RF-LIS-26 CA2: se avisa a quien se añade y no la veía, nunca a quien lo hace ni a quien ya la veía", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.ana, { name: LIST, visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos] });
      expect(await noticesOf(at, list.id)).toEqual([at.carlos]);
      const inbox = await s.carlos.send("GET", H(at.id, "/notifications"));
      expect((inbox.json["items"] as unknown[])[0]).toMatchObject({ type: "lists.list.shared", title: LIST, body: "Ana te ha añadido a esta lista", path: `/h/${at.id}/lists/${list.id}` });
      await s.ok(s.setMembers(at, s.ana, list.id, [at.carlos, at.mario]));
      expect(await noticesOf(at, list.id)).toEqual([at.carlos, at.mario]);
      // Quitar a alguien no le avisa, y su aviso anterior deja de verse.
      await s.ok(s.setMembers(at, s.ana, list.id, [at.mario]));
      secretless((await s.carlos.send("GET", H(at.id, "/notifications"))).text, "bandeja de Carlos");
      expect((await s.carlos.send("GET", H(at.id, "/notifications/unread-count"))).json).toMatchObject({ count: 0 });
      // Volver a incluirlo es otro aviso.
      await s.ok(s.setMembers(at, s.ana, list.id, [at.mario, at.carlos]));
      expect(await noticesOf(at, list.id)).toEqual([at.carlos, at.mario, at.carlos]);
      // De todo el hogar a algunas personas: ya la veían.
      const open = await s.newList(at, s.ana, { name: "Abierta" });
      await s.restrict(at, s.ana, open.id, [at.carlos]);
      expect(await noticesOf(at, open.id)).toEqual([]);
    });

    it("RF-LIS-26, RF-LIS-02 CA1: lo hecho mientras era de algunas personas no aparece en la actividad al pasarla al hogar", async () => {
      const at = await s.home();
      const { list } = await secret(at);
      await s.ok(patch(at, s.ana, list.id, { name: "Cena del sábado", description: NOTE }));
      await s.ok(patch(at, s.ana, list.id, { visibility: "HOUSEHOLD", sharedWithMemberIds: [] }));
      const { text } = await s.mario.send("GET", H(at.id, `/activity?refModule=lists&refType=list&refId=${list.id}`));
      expect(text).toContain("Cena del sábado");
      for (const hidden of [LIST, NOTE]) expect(text).not.toContain(hidden);
      expect(text).not.toContain(at.carlos);
    });

    it("RF-LIS-26, RF-LIS-20: al restringir una del hogar se olvida lo que solo se aprendió en ella", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.ana, { name: "Compra de la fiesta" });
      const [secretItem] = [await s.addItem(at, s.ana, list.id, { name: "Champán rosado de reserva" }), await s.addItem(at, s.ana, at.shopping, { name: "Pan de centeno integral" })];
      expect(secretItem?.name).toBe("Champán rosado de reserva");
      expect(await s.suggested(at, s.mario, { type: "SHOPPING" })).toContain("Champán rosado de reserva");
      await s.restrict(at, s.ana, list.id, [at.carlos]);
      expect(await s.suggested(at, s.mario, { type: "SHOPPING" })).toEqual(["Pan de centeno integral"]);
    });
  });

  describe("bajas (CA4)", () => {
    const remove = async (at: Home, memberId: string) => {
      await s.ok(s.ana.send("DELETE", H(at.id, `/members/${memberId}`)));
      await s.deliver(at, { times: 2 });
    };

    it("RF-LIS-26, apartado 9.2: quien sale deja de estar incluido en todas, también archivadas; la que ya no ve nadie se archiva, y la que ve alguien más sigue", async () => {
      const at = await s.home();
      const make = (user: Person, name: string, sharedWithMemberIds: string[]) => s.newList(at, user, { name, visibility: "RESTRICTED", sharedWithMemberIds });
      const [followed, alone, included, archived, onlyHim] = [
        await make(s.mario, "La creó y la ve Carlos", [at.carlos]),
        await make(s.mario, "La creó y solo la ve él", []),
        await make(s.ana, "Está incluido", [at.mario, at.carlos]),
        await make(s.ana, "Está incluido y archivada", [at.mario]),
        await make(s.dani, "Solo él, con Dani fuera", [at.mario]),
      ];
      await s.ok(s.ana.send("POST", s.L(at, `/lists/${archived.id}/archive`)));
      await remove(at, at.dani);
      expect((await rowOf(onlyHim.id)).archivedAt).toBeNull();
      const revision = (await rowOf(included.id)).revision;
      await remove(at, at.mario);
      const state = async (list: List) => {
        const row = await rowOf(list.id);
        return [row.sharedWithMemberIds, row.archivedAt !== null];
      };
      expect(await Promise.all([followed, alone, included, archived, onlyHim].map(state))).toEqual([[[at.carlos], false], [[], true], [[at.carlos], false], [[], true], [[], true]]);
      expect((await rowOf(included.id)).revision).toBe(revision + 1);
      expect((await s.carlos.send("GET", s.L(at, `/lists/${followed.id}`))).status).toBe(200);
    });

    it("RF-LIS-26, RF-LIS-06 CA5: una baja con el módulo desactivado se aplica al reactivarlo", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.ana, { name: LIST, type: "TODO", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario] });
      const item = await s.addItem(at, s.ana, list.id, { name: PENDING, dueDate: TOMORROW, assignedToMemberId: at.mario });
      await integrationDb().updateTable("core_member").set({ status: "REMOVED", leftAt: new Date() }).where("id", "=", at.mario).execute();
      const module = (enabled: boolean) => s.ok(s.ana.send("PUT", H(at.id, "/modules/lists"), { enabled }));
      await module(false);
      await module(true);
      expect((await rowOf(list.id)).sharedWithMemberIds).toEqual([]);
      expect((await s.snapshot(at, s.ana, list.id)).items.find((each) => each.id === item.id)?.assignedToMemberId).toBeNull();
    });

    it("RF-LIS-26: incluir a alguien que está saliendo a la vez no la deja compartida con quien ya no está", async () => {
      const at = await s.home();
      for (let round = 0; round < 6; round += 1) {
        const leaving = await s.join(at.id, null, "MEMBER", `Sale ${round}`);
        const list = await s.newList(at, s.ana, { name: LIST, visibility: "RESTRICTED" });
        await Promise.all([s.setMembers(at, s.ana, list.id, [at.carlos, leaving]), s.ok(s.ana.send("DELETE", H(at.id, `/members/${leaving}`)))]);
        await s.deliver(at);
        expect((await rowOf(list.id)).sharedWithMemberIds).not.toContain(leaving);
      }
    });
  });

  describe("alta con id de cliente y desde plantilla", () => {
    const create = (at: Home, user: Person, body: Record<string, unknown>) => user.send("POST", s.L(at, "/lists"), body);

    it("RF-LIS-01, RF-LIS-26: repetir el alta devuelve la misma lista; con otras personas, de otra persona o de otro hogar, el mismo 409", async () => {
      const at = await s.home();
      const other = await s.home("Otra casa");
      const body = { id: createId(), name: LIST, visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos, at.mario] };
      const replies = await Promise.all([create(at, s.ana, body), create(at, s.ana, body), create(at, s.ana, { ...body, sharedWithMemberIds: [at.mario, at.ana, at.carlos] })]);
      expect(replies.map((reply) => reply.status)).toEqual([201, 201, 201]);
      expect(new Set(replies.map((reply) => reply.json["id"]))).toEqual(new Set([body.id]));
      expect(await noticesOf(at, body.id)).toHaveLength(2);
      const clashes = [
        await create(at, s.ana, { ...body, sharedWithMemberIds: [at.carlos] }),
        await create(at, s.ana, { ...body, name: "Otra" }),
        await create(at, s.carlos, body),
        await create(at, s.dani, { id: body.id, name: LIST }),
        await create(other, s.dani, { id: body.id, name: LIST }),
      ];
      expect(clashes.map((reply) => [reply.status, reply.code])).toEqual(clashes.map(() => [409, "ID_CONFLICT"]));
      for (const reply of clashes) secretless(reply.text, "conflicto");
      expect((await create(at, s.ana, { id: "no-es-un-cuid", name: "x" })).code).toBe("INVALID_ID");
    });

    it("RF-LIS-21 CA2, RF-LIS-17: con plantilla toma su tipo y nace con sus elementos y secciones, que llegan a la réplica; repetirla no los duplica", async () => {
      const at = await s.home();
      const template = await s.ok<{ id: string }>(s.ana.send("POST", s.L(at, "/templates"), { name: "Escapada", type: "PACKING", items: [{ name: "Chubasquero", sectionName: "Ropa" }, { name: "Cepillo de dientes" }] }));
      const since = (JSON.parse((await s.carlos.send("GET", H(at.id, "/sync?scope=lists"))).text) as SyncPage).revision;
      const body = { id: createId(), name: "Fin de semana", templateId: template.id };
      const [first, again] = [await create(at, s.ana, body), await create(at, s.ana, body)];
      expect([first.status, again.status], first.text).toEqual([201, 201]);
      expect(again.json).toEqual(first.json);
      expect(first.json).toMatchObject({ type: "PACKING", itemCount: 2 });
      const snapshot = await s.snapshot(at, s.carlos, body.id);
      expect([snapshot.items.map((item) => item.name), snapshot.sections.map((section) => section.name)]).toEqual([["Chubasquero", "Cepillo de dientes"], ["Ropa"]]);
      const page = JSON.parse((await s.carlos.send("GET", H(at.id, `/sync?scope=lists&since=${since}`))).text) as SyncPage;
      expect(page.changes.map((change) => change.entityType).filter((type) => type !== "itemHistory").sort()).toEqual(["list", "listItem", "listItem", "listSection"]);
      expect((await create(at, s.ana, { name: "x", type: "TODO", templateId: template.id })).code).toBe("TEMPLATE_TYPE_MISMATCH");
      const missing = createId();
      expect((await create(at, s.ana, { id: missing, name: "x", templateId: createId() })).code).toBe("TEMPLATE_NOT_FOUND");
      expect(await integrationDb().selectFrom("lists_list").select("id").where("id", "=", missing).execute()).toEqual([]);
    });
  });
});
