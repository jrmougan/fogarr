import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { customAisleKey } from "@fogarr/module-lists/domain/aisles";
import { MAX_ITEMS_PER_LIST, MAX_SECTIONS_PER_LIST, MAX_TEMPLATES } from "@fogarr/module-lists/domain/types";
import type { HiddenSuggestion, List, Template, TemplateApplied, TemplateSummary } from "@fogarr/module-lists/domain/types";
import { tenantDb } from "@/core/db";
import type { ExportSink } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import type { Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Plantillas (docs/spec/03-listas.md, RF-LIS-21), lo que el hogar ha dejado de sugerir (RF-LIS-20 CA5) y su
// exportación (RF-LIS-34) contra PostgreSQL REAL. La recurrencia, en `lists-recurrence.int.test.ts`.

describe.skipIf(!integrationDatabaseAvailable())("listas: plantillas (PostgreSQL)", () => {
  let s: ListsServer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_tpl");
  });
  afterAll(async () => {
    await s?.stop();
  });

  const T = (at: Home, rest = "") => s.L(at, `/templates${rest}`);
  const create = (at: Home, user: Person, body: Record<string, unknown>) => s.ok<Template>(user.send("POST", T(at), body));
  const list = async (at: Home, user: Person) => (await s.ok<Page<TemplateSummary>>(user.send("GET", T(at)))).items;
  const get = (at: Home, user: Person, id: string) => s.ok<Template>(user.send("GET", T(at, `/${id}`)));
  const applyReply = (at: Home, user: Person, listId: string, templateId: string) => user.send("POST", s.L(at, `/lists/${listId}/apply-template`), { templateId });
  const apply = (at: Home, user: Person, listId: string, templateId: string) => s.ok<TemplateApplied>(applyReply(at, user, listId, templateId));
  const names = async (at: Home, user: Person, listId: string) => (await s.snapshot(at, user, listId)).items.map((item) => item.name);
  const stored = (at: Home) => integrationDb().selectFrom("lists_template").selectAll().where("householdId", "=", at.id).orderBy("id").execute();
  const fill = (at: Home, listId: string, count: number) =>
    seedReplicated([at.id], (trx) => trx.insertInto("lists_item").values(Array.from({ length: count }, (_, index) => ({ id: createId(), householdId: at.id, listId, name: `Relleno ${index}`, sortOrder: index + 1 }))).execute());

  describe("guardar, ver, editar y borrar", () => {
    it("RF-LIS-21 CA1: de una lista copia el tipo, el icono y los elementos con su sección, sin marcas, asignaciones, fechas ni nada más", async () => {
      const at = await s.home();
      const chores = await s.newList(at, s.carlos, { name: "Limpieza", type: "TODO", icon: "Brush", description: "La de los sábados" });
      const kitchen = await s.addSection(at, s.carlos, chores.id, { name: "Cocina" });
      const oven = await s.addItem(at, s.carlos, chores.id, { name: "Limpiar el horno", note: "Con vinagre", sectionId: kitchen.id, assignedToMemberId: at.mario, dueDate: "2099-01-01" });
      await s.addItem(at, s.carlos, chores.id, { name: "Barrer" });
      await s.check(at, s.eva, oven);

      const template = await create(at, s.mario, { name: "  Limpieza   semanal ", fromListId: chores.id });
      expect(template).toMatchObject({ type: "TODO", name: "Limpieza semanal", description: null, icon: "Brush", itemCount: 2, createdByMemberId: at.mario });
      expect(template.items).toEqual([
        { id: expect.any(String), name: "Limpiar el horno", quantity: null, unit: null, note: "Con vinagre", aisleKey: null, sectionName: "Cocina" },
        { id: expect.any(String), name: "Barrer", quantity: null, unit: null, note: null, aisleKey: null, sectionName: null },
      ]);

      await s.addItem(at, s.carlos, at.shopping, { name: "Leche", quantity: "1,5", unit: "l", aisleKey: "frozen" });
      expect((await create(at, s.carlos, { name: "Compra", fromListId: at.shopping, icon: "Star" })).items).toEqual([expect.objectContaining({ name: "Leche", quantity: "1.5", unit: "l", aisleKey: "frozen" })]);
      // La lista de la que salió no se ha tocado.
      expect((await s.snapshot(at, s.carlos, chores.id)).items[0]).toMatchObject({ isChecked: true, assignedToMemberId: at.mario });
    });

    it("RF-LIS-21 CA4: a mano, con las reglas de los elementos de su tipo; la ve y la edita cualquiera del hogar, y `items` sustituye a todos", async () => {
      const at = await s.home();
      const basics = await create(at, s.carlos, { name: "Básicos", description: "De cada semana", items: [{ name: " Leche ", quantity: 2, unit: "l" }, { name: "Cosa rara", aisleKey: null }] });
      expect(basics).toMatchObject({ type: "SHOPPING", icon: null, description: "De cada semana" });
      expect(basics.items.map((item) => [item.name, item.quantity, item.unit, item.aisleKey])).toEqual([["Leche", "2", "l", "dairy_eggs"], ["Cosa rara", null, null, null]]);
      await create(at, s.carlos, { name: "Árbol", type: "GENERIC" });
      expect((await list(at, s.eva)).map((row) => [row.name, row.itemCount])).toEqual([["Árbol", 0], ["Básicos", 2]]);
      expect(await get(at, s.eva, basics.id)).toEqual(basics);

      const patch = (user: Person, body: Record<string, unknown>) => user.send("PATCH", T(at, `/${basics.id}`), body);
      expect(await s.ok(patch(s.mario, { name: "Lo de siempre" }))).toMatchObject({ name: "Lo de siempre", description: "De cada semana", itemCount: 2 });
      const edited = await s.ok<Template>(patch(s.mario, { description: null, items: [{ name: "Pan" }] }));
      expect(edited).toMatchObject({ name: "Lo de siempre", description: null, itemCount: 1 });
      expect(edited.items.map((item) => [item.name, item.aisleKey])).toEqual([["Pan", "bakery"]]);
      expect(await get(at, s.carlos, basics.id)).toEqual(edited);

      const failures: Array<[Record<string, unknown>, string, string?]> = [
        [{}, "NOTHING_TO_UPDATE"],
        [{ name: "  " }, "VALIDATION_ERROR", "name"],
        [{ icon: "<svg>" }, "VALIDATION_ERROR", "icon"],
        [{ items: [{ name: "Pan", quantity: 0 }] }, "VALIDATION_ERROR", "quantity"],
        [{ items: [{ name: "Pan", aisleKey: "inventado" }] }, "INVALID_AISLE"],
        [{ items: [{ name: "Pan", sectionName: "Cocina" }] }, "FIELD_NOT_ALLOWED_FOR_TYPE", "sectionName"],
      ];
      for (const [body, code, field] of failures) {
        const reply = await patch(s.carlos, body);
        expect([reply.status, reply.code], JSON.stringify(body)).toEqual([422, code]);
        if (field) expect(reply.json["data"], JSON.stringify(body)).toMatchObject({ field });
      }
      expect((await s.carlos.send("POST", T(at), { name: "Tareas", type: "TODO", items: [{ name: "Fregar", quantity: 2 }] })).code).toBe("FIELD_NOT_ALLOWED_FOR_TYPE");
      expect((await s.carlos.send("POST", T(at), { name: "Mezcla", fromListId: at.shopping, items: [] })).code).toBe("VALIDATION_ERROR");
      expect(await get(at, s.carlos, basics.id)).toEqual(edited);
      expect(await stored(at)).toHaveLength(2);
    });

    it("RF-LIS-21 CA4, RF-LIS-22 CA5: borrarla deja las listas creadas con ella como estaban y pone en pausa las reglas que la usan", async () => {
      const at = await s.home();
      const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Pan" }] });
      const born = await s.newList(at, s.carlos, { name: "Semana", templateId: template.id });
      const rule = { mode: "APPEND_TEMPLATE", templateId: template.id, unit: "WEEK", every: 1, anchorDate: "2099-01-05" };
      await s.ok(s.carlos.send("PUT", s.L(at, `/lists/${born.id}/recurrence`), rule));
      await s.ok(s.carlos.send("PUT", s.L(at, `/lists/${at.shopping}/recurrence`), { ...rule, mode: "RESET", templateId: null }));

      expect(await s.ok(s.mario.send("DELETE", T(at, `/${template.id}`)))).toEqual({ deleted: true });
      expect(await names(at, s.carlos, born.id)).toEqual(["Pan"]);
      const { recurrence } = await s.ok<{ recurrence: unknown }>(s.eva.send("GET", s.L(at, `/lists/${born.id}/recurrence`)));
      expect(recurrence).toMatchObject({ mode: "APPEND_TEMPLATE", templateId: null, isPaused: true, nextRunDate: "2099-01-05" });
      expect(await s.ok(s.eva.send("GET", s.L(at, `/lists/${at.shopping}/recurrence`)))).toMatchObject({ recurrence: { isPaused: false } });
      for (const [method, rest] of [["DELETE", `/${template.id}`], ["GET", `/${template.id}`], ["PATCH", `/${template.id}`]] as const) {
        const reply = await s.carlos.send(method, T(at, rest), method === "PATCH" ? { name: "Otra" } : undefined);
        expect([reply.status, reply.code], method).toEqual([404, "TEMPLATE_NOT_FOUND"]);
      }
    });

    it("RF-LIS-21 CA4, RF-LIS-22 CA5: borrarla mientras otra persona la pone en una regla acaba siempre sin plantilla Y en pausa, o sin regla", async () => {
      const at = await s.home();
      for (let round = 0; round < 8; round += 1) {
        const template = await create(at, s.carlos, { name: `Básicos ${round}`, items: [{ name: "Pan" }] });
        const target = await s.newList(at, s.carlos, { name: `Lista ${round}` });
        const rule = { mode: "APPEND_TEMPLATE", templateId: template.id, unit: "DAY", every: 1, anchorDate: "2099-01-01" };
        if (round % 2 === 0) await s.ok(s.carlos.send("PUT", s.L(at, `/lists/${target.id}/recurrence`), rule));
        const [saved, deleted] = await Promise.all([s.carlos.send("PUT", s.L(at, `/lists/${target.id}/recurrence`), { ...rule, every: 2 }), s.mario.send("DELETE", T(at, `/${template.id}`))]);
        expect(deleted.status, deleted.text).toBe(200);
        expect([200, 404], saved.text).toContain(saved.status);
        const row = await integrationDb().selectFrom("lists_recurrence").select(["templateId", "isPaused"]).where("listId", "=", target.id).executeTakeFirst();
        if (row) expect(row).toEqual({ templateId: null, isPaused: true });
        else expect(saved.code).toBe("TEMPLATE_NOT_FOUND");
      }
    });

    it("RF-LIS-21 CA5: una lista que no ve todo el hogar solo se guarda diciendo que la plantilla sí se verá; la de otra persona no existe", async () => {
      const at = await s.home();
      const secret = await s.newList(at, s.dani, { name: "Regalo sorpresa de Carlos", visibility: "PRIVATE" });
      await s.addItem(at, s.dani, secret.id, { name: "Bicicleta de montaña" });
      const some = await s.newList(at, s.dani, { name: "Escapada con Mario", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario] });

      for (const listId of [secret.id, some.id]) {
        const reply = await s.dani.send("POST", T(at), { name: "Plantilla", fromListId: listId });
        expect([reply.status, reply.code]).toEqual([422, "TEMPLATE_EXPOSES_LIST"]);
        // Ni la dueña del hogar, ni diciendo que lo sabe.
        for (const outsider of [s.ana, s.carlos]) {
          const hidden = await outsider.send("POST", T(at), { name: "Plantilla", fromListId: listId, shareWithHousehold: true });
          const missing = await outsider.send("POST", T(at), { name: "Plantilla", fromListId: createId(), shareWithHousehold: true });
          expect([hidden.status, hidden.code]).toEqual([404, "LIST_NOT_FOUND"]);
          expect(hidden.text).toBe(missing.text);
        }
      }
      expect(await stored(at)).toEqual([]);
      const template = await create(at, s.dani, { name: "Ideas", fromListId: secret.id, shareWithHousehold: true });
      expect((await get(at, s.eva, template.id)).items.map((item) => item.name)).toEqual(["Bicicleta de montaña"]);
      // Se ve la plantilla, no de qué lista salió.
      expect((await s.eva.send("GET", T(at, `/${template.id}`))).text).not.toContain("Regalo sorpresa");
      expect((await integrationDb().selectFrom("core_activity").select("summaryParams").where("householdId", "=", at.id).execute()).map((row) => JSON.stringify(row)).join()).not.toMatch(/Regalo sorpresa|Escapada|Bicicleta/);
      await create(at, s.mario, { name: "Viaje", fromListId: some.id, shareWithHousehold: true });
    });

    it("RF-LIS-21: con el id del cliente, repetir el alta (también a la vez) devuelve la misma; el de otra cosa o de otro hogar es el mismo 409", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const body = { id: createId(), name: "Básicos", items: [{ name: "Pan" }, { name: "Leche", quantity: "1,50" }] };
      const replies = await Promise.all(Array.from({ length: 4 }, () => create(at, s.carlos, body)));
      for (const reply of replies) expect(reply).toEqual(replies[0]);
      expect(await stored(at)).toHaveLength(1);
      const fromList = { id: createId(), name: "De la compra", fromListId: at.shopping };
      const copied = await create(at, s.carlos, fromList);
      await s.addItem(at, s.carlos, at.shopping, { name: "Añadido después" });
      expect(await create(at, s.carlos, fromList)).toEqual(copied);

      const foreign = await create(elsewhere, s.carlos, { id: createId(), name: "Plantilla de la otra casa" });
      const conflicts = [
        await s.carlos.send("POST", T(at), { ...body, name: "Otra" }),
        await s.carlos.send("POST", T(at), { ...body, items: [{ name: "Pan" }] }),
        await s.mario.send("POST", T(at), body),
        await s.carlos.send("POST", T(at), { ...body, id: foreign.id }),
      ];
      for (const reply of conflicts) expect([reply.status, reply.code, reply.text]).toEqual([409, "ID_CONFLICT", conflicts[0]?.text]);
      expect((await s.carlos.send("POST", T(at), { ...body, id: "no-es-un-cuid2!" })).code).toBe("INVALID_ID");
    });

    it("RF-LIS-21: como mucho 50 por hogar, también con dos altas a la vez", async () => {
      const at = await s.home();
      await integrationDb().insertInto("lists_template").values(Array.from({ length: MAX_TEMPLATES - 1 }, (_, index) => ({ id: createId(), householdId: at.id, type: "SHOPPING" as const, name: `Plantilla ${index}` }))).execute();
      const replies = await Promise.all([s.carlos, s.mario, s.dani].map((user) => user.send("POST", T(at), { name: "La última" })));
      expect(replies.map((reply) => reply.status).sort()).toEqual([201, 422, 422]);
      expect(replies.find((reply) => reply.status === 422)).toMatchObject({ code: "TEMPLATE_LIMIT_REACHED", json: { data: { max: MAX_TEMPLATES } } });
      expect(await stored(at)).toHaveLength(MAX_TEMPLATES);
      // El límite es de cada hogar.
      await create(await s.home("Otra"), s.carlos, { name: "Aquí cabe" });
    });

    it("RF-LIS-21 CA4: un LIMITED las ve y las aplica, pero no las crea, ni las edita, ni las borra; la de otro hogar no existe en éste", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Pan" }] });
      const foreign = await create(elsewhere, s.carlos, { name: "Plantilla de la otra casa", items: [{ name: "Secreto de la otra casa" }] });
      const denied = [
        await s.eva.send("POST", T(at), { name: "Mía" }),
        await s.eva.send("PATCH", T(at, `/${template.id}`), { name: "Mía" }),
        await s.eva.send("DELETE", T(at, `/${template.id}`)),
        await s.eva.send("PUT", s.L(at, `/lists/${at.shopping}/recurrence`), { mode: "RESET", unit: "DAY", every: 1, anchorDate: "2099-01-01" }),
        await s.eva.send("DELETE", s.L(at, `/lists/${at.shopping}/recurrence`)),
      ];
      for (const reply of denied) expect([reply.status, reply.code]).toEqual([403, "FORBIDDEN"]);
      expect(await apply(at, s.eva, at.shopping, template.id)).toMatchObject({ added: 1 });

      expect((await list(at, s.carlos)).map((row) => row.id)).toEqual([template.id]);
      const uses = [
        await s.carlos.send("GET", T(at, `/${foreign.id}`)),
        await s.carlos.send("DELETE", T(at, `/${foreign.id}`)),
        await applyReply(at, s.carlos, at.shopping, foreign.id),
        await s.carlos.send("POST", s.L(at, "/lists"), { name: "Semana", templateId: foreign.id }),
        await s.carlos.send("PUT", s.L(at, `/lists/${at.shopping}/recurrence`), { mode: "APPEND_TEMPLATE", templateId: foreign.id, unit: "DAY", every: 1, anchorDate: "2099-01-01" }),
      ];
      for (const reply of uses) expect([reply.status, reply.code]).toEqual([404, "TEMPLATE_NOT_FOUND"]);
      expect(await stored(elsewhere)).toHaveLength(1);
    });
  });

  describe("crear una lista con ella y añadir desde ella", () => {
    it("RF-LIS-21 CA2: la lista nace con todos sus elementos sin marcar, sus secciones y su tipo", async () => {
      const at = await s.home();
      const template = await create(at, s.carlos, { name: "Maleta", type: "PACKING", items: [{ name: "Cepillo", sectionName: "Aseo" }, { name: "Camisetas", quantity: 5, sectionName: "Ropa" }, { name: "Peine", sectionName: "aseo" }, { name: "Mapa" }] });
      const born = await s.newList(at, s.mario, { name: "Verano", templateId: template.id });
      expect(born).toMatchObject({ type: "PACKING", itemCount: 4, checkedCount: 0 });
      const view = await s.snapshot(at, s.eva, born.id);
      const sectionOf = new Map(view.sections.map((section) => [section.id, section.name]));
      expect(view.sections.map((section) => section.name)).toEqual(["Aseo", "Ropa"]);
      expect(view.items.map((item) => [item.name, item.quantity, item.sectionId && sectionOf.get(item.sectionId), item.createdByMemberId])).toEqual([
        ["Cepillo", null, "Aseo", at.mario],
        ["Camisetas", "5", "Ropa", at.mario],
        ["Peine", null, "Aseo", at.mario],
        ["Mapa", null, null, at.mario],
      ]);
    });

    it("RF-LIS-21 CA3: solo entra lo que no esté ya pendiente, sin mirar mayúsculas ni tildes; lo marcado vuelve a entrar y repetirlo no cambia nada", async () => {
      const at = await s.home();
      const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Café" }, { name: "Pan" }, { name: "Leche", unit: "l" }, { name: "PAN" }] });
      await s.addItem(at, s.carlos, at.shopping, { name: "  cafe " });
      await s.check(at, s.carlos, await s.addItem(at, s.carlos, at.shopping, { name: "Pan" }));
      const learned = await s.history(at);
      const before = await s.snapshot(at, s.carlos, at.shopping);

      expect(await apply(at, s.mario, at.shopping, template.id)).toEqual({ added: 2, skipped: 2, revision: before.revision + 1 });
      const after = await s.snapshot(at, s.carlos, at.shopping);
      expect(after.items.map((item) => [item.name, item.isChecked, item.aisleKey])).toEqual([["cafe", false, before.items[0]?.aisleKey], ["Pan", true, "bakery"], ["Pan", false, "bakery"], ["Leche", false, "dairy_eggs"]]);
      expect(await apply(at, s.mario, at.shopping, template.id)).toEqual({ added: 0, skipped: 4, revision: after.revision });
      expect(await s.snapshot(at, s.carlos, at.shopping)).toEqual(after);
      // Aplicarla no cuenta como uso (RF-LIS-20).
      expect(await s.history(at)).toEqual(learned);
    });

    it("RF-LIS-21 CA3: dos personas que la aplican a la vez no duplican nada", async () => {
      const at = await s.home();
      const template = await create(at, s.carlos, { name: "Maleta", type: "PACKING", items: Array.from({ length: 20 }, (_, index) => ({ name: `Cosa ${index}`, sectionName: `Sección ${index % 3}` })) });
      const trip = await s.newList(at, s.carlos, { name: "Viaje", type: "PACKING" });
      const results = await Promise.all([s.carlos, s.mario, s.eva, s.dani].map((user) => apply(at, user, trip.id, template.id)));
      expect(results.map((result) => result.added).sort()).toEqual([0, 0, 0, 20]);
      const view = await s.snapshot(at, s.carlos, trip.id);
      expect([view.items.length, view.sections.length, view.revision]).toEqual([20, 3, trip.revision + 1]);
    });

    it("RF-LIS-21 CA3: usa las secciones que ya hay y crea las que faltan; la que no cabe deja el elemento sin sección", async () => {
      const at = await s.home();
      const trip = await s.newList(at, s.carlos, { name: "Viaje", type: "PACKING" });
      const wash = await s.addSection(at, s.carlos, trip.id, { name: "Aseo" });
      await seedReplicated([at.id], (trx) => trx.insertInto("lists_section").values(Array.from({ length: MAX_SECTIONS_PER_LIST - 2 }, (_, index) => ({ id: createId(), householdId: at.id, listId: trip.id, name: `Sección ${index}`, sortOrder: index + 2 }))).execute());
      const template = await create(at, s.carlos, { name: "Maleta", type: "PACKING", items: [{ name: "Peine", sectionName: "ASEO" }, { name: "Botas", sectionName: "Montaña" }, { name: "Gafas", sectionName: "Playa" }] });
      expect(await apply(at, s.carlos, trip.id, template.id)).toMatchObject({ added: 3 });
      const view = await s.snapshot(at, s.carlos, trip.id);
      expect(view.sections).toHaveLength(MAX_SECTIONS_PER_LIST);
      const last = view.sections.at(-1);
      expect(last?.name).toBe("Montaña");
      expect(view.items.map((item) => item.sectionId)).toEqual([wash.id, last?.id, null]);
    });

    it("RF-LIS-21, RF-LIS-27: un pasillo del hogar borrado después deja el elemento sin pasillo", async () => {
      const at = await s.home();
      const key = customAisleKey(createId());
      await s.ok(s.ana.send("PUT", s.L(at, `/aisles/${key}`), { label: "A granel" }));
      const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Leche", aisleKey: key }, { name: "Pan", aisleKey: "bakery" }] });
      expect(template.items[0]?.aisleKey).toBe(key);
      await s.ok(s.ana.send("DELETE", s.L(at, `/aisles/${key}`)));
      await apply(at, s.carlos, at.shopping, template.id);
      expect((await s.snapshot(at, s.carlos, at.shopping)).items.map((item) => item.aisleKey)).toEqual([null, "bakery"]);
    });

    it("RF-LIS-21: de otro tipo, 422; si no cabe entera, no entra nada; en una lista archivada o que no se ve, como cualquier alta", async () => {
      const at = await s.home();
      const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Pan" }, { name: "Leche" }] });
      const chores = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      const mismatch = await applyReply(at, s.carlos, chores.id, template.id);
      expect([mismatch.status, mismatch.code]).toEqual([422, "TEMPLATE_TYPE_MISMATCH"]);
      const born = await s.carlos.send("POST", s.L(at, "/lists"), { name: "Mal", type: "TODO", templateId: template.id });
      expect([born.status, born.code]).toEqual([422, "TEMPLATE_TYPE_MISMATCH"]);

      await fill(at, at.shopping, MAX_ITEMS_PER_LIST - 1);
      const before = await s.snapshot(at, s.carlos, at.shopping);
      const full = await applyReply(at, s.carlos, at.shopping, template.id);
      expect([full.status, full.code]).toEqual([422, "ITEM_LIMIT_REACHED"]);
      expect(await s.snapshot(at, s.carlos, at.shopping)).toEqual(before);
      expect((await applyReply(at, s.carlos, at.shopping, createId())).code).toBe("TEMPLATE_NOT_FOUND");

      const secret = await s.newList(at, s.dani, { name: "Regalo sorpresa", visibility: "PRIVATE" });
      const hidden = await applyReply(at, s.ana, secret.id, template.id);
      expect([hidden.status, hidden.code]).toEqual([404, "LIST_NOT_FOUND"]);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${chores.id}/archive`)));
      const archived = await applyReply(at, s.carlos, chores.id, template.id);
      expect([archived.status, archived.code]).toEqual([409, "LIST_ARCHIVED"]);
      const { items } = await s.ok<Page<List>>(s.carlos.send("GET", s.L(at, "/lists")));
      expect(items.map((item) => item.name)).not.toContain("Mal");
    });
  });

  describe("artículos que el hogar ha dejado de sugerir", () => {
    const hiddenOf = (at: Home, user: Person) => user.send("GET", s.L(at, "/hidden-suggestions"));
    const restore = (at: Home, user: Person, id: string) => user.send("POST", s.L(at, `/suggestions/${id}/restore`));

    it("RF-LIS-20 CA5: se ven por nombre y se vuelven a sugerir a todo el hogar; repetirlo no cambia nada", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      for (const home of [at, elsewhere]) for (const name of ["Zumo", "Ácido cítrico", "Pan"]) await s.addItem(home, s.carlos, home.shopping, { name });
      const idOf = async (home: Home, name: string) => (await s.history(home)).find((row) => row.displayName === name)?.id ?? "";
      const [juice, acid] = [await idOf(at, "Zumo"), await idOf(at, "Ácido cítrico")];
      for (const id of [juice, acid]) await s.ok(s.carlos.send("DELETE", s.L(at, `/suggestions/${id}`)));
      const foreign = await idOf(elsewhere, "Zumo");
      await s.ok(s.carlos.send("DELETE", s.L(elsewhere, `/suggestions/${foreign}`)));

      const { items } = await s.ok<Page<HiddenSuggestion>>(hiddenOf(at, s.mario));
      expect(items).toEqual([{ id: acid, name: "Ácido cítrico", type: "SHOPPING" }, { id: juice, name: "Zumo", type: "SHOPPING" }]);
      expect(await s.ok(restore(at, s.mario, juice))).toEqual({ restored: true });
      for (const id of [juice, foreign, createId()]) expect(await s.ok(restore(at, s.mario, id))).toEqual({ restored: false });
      expect((await s.suggested(at, s.eva)).sort()).toEqual(["Pan", "Zumo"]);
      expect((await s.ok<Page<HiddenSuggestion>>(hiddenOf(elsewhere, s.carlos))).items.map((item) => item.id)).toEqual([foreign]);
      for (const reply of [await hiddenOf(at, s.eva), await restore(at, s.eva, acid)]) expect([reply.status, reply.code]).toEqual([403, "FORBIDDEN"]);
    });
  });

  it("RF-LIS-34 CA1: se exportan las plantillas del hogar y solo las reglas de las listas que ve quien exporta", async () => {
    const at = await s.home();
    const elsewhere = await s.home("Otra");
    const template = await create(at, s.carlos, { name: "Básicos", items: [{ name: "Pan", note: "Integral" }] });
    await create(elsewhere, s.carlos, { name: "Plantilla de la otra casa", items: [{ name: "Secreto de la otra casa" }] });
    const secret = await s.newList(at, s.dani, { name: "Regalo sorpresa", visibility: "PRIVATE" });
    const rule = { mode: "RESET", unit: "MONTH", every: 1, anchorDate: "2099-01-31" };
    for (const [user, listId] of [[s.carlos, at.shopping], [s.dani, secret.id]] as const) await s.ok(user.send("PUT", s.L(at, `/lists/${listId}/recurrence`), rule));

    const exporter = await registry.manifests.find((manifest) => manifest.descriptor.id === "lists")?.providers?.export?.();
    if (!exporter) throw new Error("sin exportador");
    const run = async (memberId: string) => {
      const collections: Record<string, Array<Record<string, unknown>>> = {};
      const sink: ExportSink = {
        async collection(name, rows) {
          collections[name] = [];
          for await (const row of rows) collections[name].push(row as Record<string, unknown>);
        },
        entities: () => undefined,
      };
      await tenantDb(integrationDb(), at.id).transaction(async (db) => {
        const household = await db.selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).executeTakeFirstOrThrow();
        await exporter.export({ householdId: at.id, household, memberId, db, now: new Date() }, sink);
      });
      return collections;
    };
    const mine = await run(at.ana);
    expect(mine["templates"]).toEqual([expect.objectContaining({ id: template.id, name: "Básicos", type: "SHOPPING", createdByMemberId: at.carlos })]);
    expect(mine["templateItems"]).toEqual([expect.objectContaining({ templateId: template.id, name: "Pan", note: "Integral", sortOrder: 1 })]);
    expect(mine["recurrences"]).toEqual([expect.objectContaining({ listId: at.shopping, mode: "RESET", unit: "MONTH", anchorDate: "2099-01-31", nextRunDate: "2099-01-31", isPaused: false })]);
    expect(JSON.stringify(mine)).not.toContain(secret.id);
    expect((await run(at.dani))["recurrences"]?.map((row) => row["listId"]).sort()).toEqual([at.shopping, secret.id].sort());
  });
});
