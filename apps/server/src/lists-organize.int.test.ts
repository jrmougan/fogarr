import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { customAisleKey, MAX_CUSTOM_AISLES, SYSTEM_AISLES } from "@fogarr/module-lists/domain/aisles";
import { MAX_SECTIONS_PER_LIST } from "@fogarr/module-lists/domain/types";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createSection } from "@/modules/lists/server/sections.service";
import { H, type Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Secciones, campos de deseo y pasillos del hogar (docs/spec/03-listas.md, RF-LIS-24, 25 y 27) contra
// PostgreSQL REAL.

describe.skipIf(!integrationDatabaseAvailable())("listas: secciones, deseos y pasillos (PostgreSQL)", () => {
  let s: ListsServer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_org");
  });
  afterAll(async () => {
    await s?.stop();
  });

  describe("secciones (RF-LIS-24)", () => {
    const S = (at: Home, listId: string, rest = "") => s.L(at, `/lists/${listId}/sections${rest}`);
    const sectionsOf = async (at: Home, user: Person, listId: string) => (await s.snapshot(at, user, listId)).sections.map((section) => section.name);

    it("RF-LIS-24 CA1: se crean al final, se renombran y se reordenan con la tolerancia de siempre; cada cambio sube la revisión y repetirlo, no", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Maleta", type: "PACKING" });
      const [clothes, wash, papers] = [
        await s.addSection(at, s.carlos, list.id, { name: "  Ropa   de abrigo " }),
        await s.addSection(at, s.carlos, list.id, { name: "Aseo" }),
        await s.addSection(at, s.mario, list.id, { name: "Documentos" }),
      ];
      expect(clothes.name).toBe("Ropa de abrigo");
      const before = await s.snapshot(at, s.eva, list.id);
      expect(before.sections).toEqual([clothes, wash, papers]);
      expect(before.revision).toBe(list.revision + 3);

      const rename = (name: string) => s.ok<{ revision: number }>(s.mario.send("PATCH", S(at, list.id, `/${wash.id}`), { name }));
      expect(await rename("Neceser")).toMatchObject({ section: { id: wash.id, name: "Neceser" }, revision: before.revision + 1 });
      expect((await rename("Neceser")).revision).toBe(before.revision + 1);

      const order = [papers.id, createId(), clothes.id, papers.id];
      expect(await s.ok(s.carlos.send("PUT", S(at, list.id, "/order"), { order }))).toEqual({ reordered: 3, revision: before.revision + 2 });
      expect(await sectionsOf(at, s.eva, list.id)).toEqual(["Documentos", "Ropa de abrigo", "Neceser"]);
      expect(await s.ok(s.carlos.send("PUT", S(at, list.id, "/order"), { order }))).toEqual({ reordered: 3, revision: before.revision + 2 });
    });

    it("RF-LIS-24 CA1: borrar una sección deja sus elementos, sin sección; lo que llega después para ella entra sin ninguna", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      const [kitchen, bath] = [await s.addSection(at, s.carlos, list.id, { name: "Cocina" }), await s.addSection(at, s.carlos, list.id, { name: "Baño" })];
      const oven = await s.addItem(at, s.eva, list.id, { name: "Limpiar el horno", sectionId: kitchen.id });
      const shower = await s.addItem(at, s.carlos, list.id, { name: "Arreglar la ducha", sectionId: bath.id });
      expect([oven.sectionId, shower.sectionId]).toEqual([kitchen.id, bath.id]);

      expect(await s.ok(s.mario.send("DELETE", S(at, list.id, `/${kitchen.id}`)))).toMatchObject({ deleted: true });
      const after = await s.snapshot(at, s.carlos, list.id);
      expect(after.sections.map((section) => section.id)).toEqual([bath.id]);
      expect(after.items.map((item) => [item.id, item.sectionId])).toEqual([[oven.id, null], [shower.id, bath.id]]);
      const again = await s.mario.send("DELETE", S(at, list.id, `/${kitchen.id}`));
      expect([again.status, again.code]).toEqual([404, "SECTION_NOT_FOUND"]);

      expect((await s.addItem(at, s.carlos, list.id, { name: "Fregar", sectionId: kitchen.id })).sectionId).toBeNull();
      expect((await s.editItem(at, s.carlos, oven, { sectionId: kitchen.id, note: "Con vinagre" })).note).toBe("Con vinagre");
      // Editar otra cosa no la saca de su sección; `null`, sí.
      expect((await s.editItem(at, s.carlos, shower, { name: "Arreglar la mampara" })).sectionId).toBe(bath.id);
      expect((await s.editItem(at, s.carlos, shower, { sectionId: null })).sectionId).toBeNull();
    });

    it("RF-LIS-24 CA1: el alta admite un id de cliente y repetirla no crea otra; el id de otra cosa, de otra lista o de otro hogar da el mismo 409, sin decir de quién es", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const list = await s.newList(at, s.carlos, { name: "Maleta", type: "PACKING" });
      const secret = await s.newList(at, s.dani, { name: "Escapada", type: "PACKING", visibility: "PRIVATE" });
      const foreign = await s.newList(elsewhere, s.dani, { name: "Ajena", type: "GENERIC" });
      const id = createId();
      const create = (body: Record<string, unknown>) => s.carlos.send("POST", S(at, list.id), body);
      const first = await create({ id, name: "Ropa" });
      const again = await create({ id, name: " Ropa " });
      expect([first.status, again.status]).toEqual([201, 201]);
      expect(again.json).toEqual(first.json);
      const twins = createId();
      expect(new Set((await Promise.all(Array.from({ length: 4 }, () => create({ id: twins, name: "Aseo" })))).map((reply) => reply.status))).toEqual(new Set([201]));
      expect(await sectionsOf(at, s.carlos, list.id)).toEqual(["Ropa", "Aseo"]);

      const other = await s.newList(at, s.carlos, { name: "Otra lista", type: "TODO" });
      const taken = [
        await create({ id, name: "Con otro nombre" }),
        await create({ id: (await s.addSection(at, s.carlos, other.id, { name: "Ropa" })).id, name: "Ropa" }),
        await create({ id: (await s.addSection(at, s.dani, secret.id, { name: "Ropa" })).id, name: "Ropa" }),
        await create({ id: (await s.addSection(elsewhere, s.dani, foreign.id, { name: "Ropa" })).id, name: "Ropa" }),
      ];
      for (const reply of taken) {
        expect([reply.status, reply.code]).toEqual([409, "ID_CONFLICT"]);
        expect(reply.text).toBe(taken[0]?.text);
      }
      expect((await create({ id: "No es un cuid2", name: "Ropa" })).code).toBe("INVALID_ID");
      expect(await sectionsOf(at, s.carlos, list.id)).toEqual(["Ropa", "Aseo"]);
      expect(await sectionsOf(elsewhere, s.dani, foreign.id)).toEqual(["Ropa"]);
    });

    it("RF-LIS-24: solo en tareas, equipaje y genérica; en las demás, 422, también al añadir o editar un elemento", async () => {
      const at = await s.home();
      for (const type of ["TODO", "PACKING", "GENERIC"]) {
        const list = await s.newList(at, s.carlos, { name: type, type });
        await s.addSection(at, s.carlos, list.id, { name: "Una" });
        expect(await sectionsOf(at, s.carlos, list.id), type).toEqual(["Una"]);
      }
      for (const type of ["SHOPPING", "WISHLIST"]) {
        const list = await s.newList(at, s.carlos, { name: type, type });
        const item = await s.addItem(at, s.carlos, list.id, { name: "Algo", sectionId: null });
        const replies = [
          await s.carlos.send("POST", S(at, list.id), { name: "Una" }),
          await s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Otro", sectionId: createId() }),
          await s.carlos.send("PATCH", s.L(at, `/lists/${list.id}/items/${item.id}`), { sectionId: createId() }),
        ];
        for (const reply of replies) expect([reply.status, reply.code], type).toEqual([422, "FIELD_NOT_ALLOWED_FOR_TYPE"]);
        expect((await s.snapshot(at, s.carlos, list.id)).items).toHaveLength(1);
      }
    });

    it("RF-LIS-24: una sección de otra lista, o de otro hogar, no se asigna, ni se renombra ni se borra desde esta; con forma no válida, 422 INVALID_SECTION", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const list = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      const neighbour = await s.newList(at, s.carlos, { name: "Obras", type: "TODO" });
      const secret = await s.newList(at, s.dani, { name: "Sorpresa", type: "TODO", visibility: "PRIVATE" });
      const foreign = await s.newList(elsewhere, s.carlos, { name: "Ajena", type: "TODO" });
      const item = await s.addItem(at, s.carlos, list.id, { name: "Pintar" });
      for (const [home, owner, { id: listId }] of [[at, s.carlos, neighbour], [at, s.dani, secret], [elsewhere, s.carlos, foreign]] as const) {
        const section = await s.addSection(home, owner, listId, { name: "Intocable" });
        expect((await s.addItem(at, s.carlos, list.id, { name: "Lijar", sectionId: section.id })).sectionId).toBeNull();
        expect((await s.editItem(at, s.carlos, item, { sectionId: section.id })).sectionId).toBeNull();
        for (const reply of [await s.carlos.send("PATCH", S(at, list.id, `/${section.id}`), { name: "Cambiada" }), await s.carlos.send("DELETE", S(at, list.id, `/${section.id}`))]) {
          expect([reply.status, reply.code]).toEqual([404, "SECTION_NOT_FOUND"]);
        }
        expect(await sectionsOf(home, owner, listId)).toEqual(["Intocable"]);
      }
      const reply = await s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Barnizar", sectionId: "Cocina!" });
      expect([reply.status, reply.code]).toEqual([422, "INVALID_SECTION"]);
    });

    it("RF-LIS-24, RF-LIS-02 CA1: en una privada ajena todo responde el mismo 404 que en una lista inexistente, también al ADMIN y al OWNER", async () => {
      const at = await s.home();
      const own = await s.newList(at, s.carlos, { name: "Sorpresa", type: "TODO", visibility: "PRIVATE" });
      const section = await s.addSection(at, s.carlos, own.id, { name: "Invitados" });
      const attempts = (user: Person, listId: string) => [
        user.send("POST", S(at, listId), { name: "Colada" }),
        user.send("POST", S(at, listId), { id: section.id, name: "Invitados" }),
        user.send("PATCH", S(at, listId, `/${section.id}`), { name: "Colada" }),
        user.send("DELETE", S(at, listId, `/${section.id}`)),
        user.send("PUT", S(at, listId, "/order"), { order: [section.id] }),
      ];
      for (const user of [s.ana, s.dani, s.mario]) {
        const [hidden, missing] = [await Promise.all(attempts(user, own.id)), await Promise.all(attempts(user, createId()))];
        expect(hidden.map((reply) => [reply.status, reply.code]), user.name).toEqual(hidden.map(() => [404, "LIST_NOT_FOUND"]));
        expect(hidden.map((reply) => reply.text)).toEqual(missing.map((reply) => reply.text));
      }
      expect((await s.snapshot(at, s.carlos, own.id)).sections).toEqual([section]);
    });

    it("RF-LIS-24: LIMITED no las gestiona (403), pero añade en ellas; en una lista archivada, 409; con el módulo desactivado, 404", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      const section = await s.addSection(at, s.carlos, list.id, { name: "Cocina" });
      const attempts = async (user: Person) =>
        (
          await Promise.all([
            user.send("POST", S(at, list.id), { name: "Baño" }),
            user.send("PATCH", S(at, list.id, `/${section.id}`), { name: "Baño" }),
            user.send("DELETE", S(at, list.id, `/${section.id}`)),
            user.send("PUT", S(at, list.id, "/order"), { order: [section.id] }),
          ])
        ).map((reply) => reply.status);
      expect(await attempts(s.eva)).toEqual([403, 403, 403, 403]);
      expect((await s.addItem(at, s.eva, list.id, { name: "Fregar", sectionId: section.id })).sectionId).toBe(section.id);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${list.id}/archive`)));
      expect(await attempts(s.ana)).toEqual([409, 409, 409, 409]);
      await s.ok(s.ana.send("PUT", H(at.id, "/modules/lists"), { enabled: false }));
      expect(await attempts(s.ana)).toEqual([404, 404, 404, 404]);
      expect(await integrationDb().selectFrom("lists_section").select(["id", "name"]).where("householdId", "=", at.id).execute()).toEqual([{ id: section.id, name: "Cocina" }]);
    });

    it("RF-LIS-24 CA1: nombre de 1 a 60 caracteres y como mucho 50 por lista, también a la vez; repetir un alta con la lista llena sigue valiendo", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      for (const name of ["", "   ", "x".repeat(61)]) {
        const reply = await s.carlos.send("POST", S(at, list.id), { name });
        expect([reply.status, reply.json["data"]], name).toEqual([422, expect.objectContaining({ field: "name" })]);
      }
      const ctx = await s.contextOf(at, s.carlos);
      const first = { id: createId(), name: "x".repeat(60) };
      await createSection(ctx, { listId: list.id, ...first });
      for (let index = 1; index < MAX_SECTIONS_PER_LIST - 2; index += 1) await createSection(ctx, { listId: list.id, name: `Sección ${index}` });
      const replies = await Promise.all(Array.from({ length: 5 }, (_, index) => s.carlos.send("POST", S(at, list.id), { name: `Última ${index}` })));
      expect(replies.map((reply) => reply.status).sort()).toEqual([201, 201, 422, 422, 422]);
      expect(replies.find((reply) => reply.status === 422)?.json).toMatchObject({ code: "SECTION_LIMIT_REACHED", data: { max: 50 } });
      expect(await sectionsOf(at, s.carlos, list.id)).toHaveLength(50);
      expect((await s.carlos.send("POST", S(at, list.id), first)).status).toBe(201);
    });
  });

  describe("campos de deseo (RF-LIS-25)", () => {
    const wishlist = async () => {
      const at = await s.home();
      return { at, list: await s.newList(at, s.carlos, { name: "Deseos", type: "WISHLIST" }) };
    };

    it("RF-LIS-25: guarda el enlace y el precio estimado en céntimos, cero incluido; se cambian por separado y `null` los quita", async () => {
      const { at, list } = await wishlist();
      const bike = await s.addItem(at, s.carlos, list.id, { name: "Bici", url: " https://tienda.example/bici?talla=54#fotos ", estimatedPriceCents: 125_050 });
      expect(bike).toMatchObject({ url: "https://tienda.example/bici?talla=54#fotos", estimatedPriceCents: 125_050 });
      expect(await s.editItem(at, s.mario, bike, { estimatedPriceCents: 0 })).toMatchObject({ url: bike.url, estimatedPriceCents: 0 });
      expect(await s.editItem(at, s.mario, bike, { url: null })).toMatchObject({ url: null, estimatedPriceCents: 0 });
      expect(await s.editItem(at, s.mario, bike, { estimatedPriceCents: null })).toMatchObject({ url: null, estimatedPriceCents: null });
      expect((await s.snapshot(at, s.eva, list.id)).items[0]).toMatchObject({ url: null, estimatedPriceCents: null });
    });

    it("RF-LIS-25: solo enlaces http y https con servidor; lo demás, 422 al añadir y al editar, y no se guarda nada", async () => {
      const { at, list } = await wishlist();
      const item = await s.addItem(at, s.carlos, list.id, { name: "Bici", url: "https://tienda.example/bici" });
      const bad = [
        "javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "javascript://tienda.example/%0Aalert(1)", "data:text/html,<b>", "vbscript:x", "file:///etc/passwd", "ftp://tienda.example",
        "/h/otro", "tienda.example", "//tienda.example", "https://", "https://tienda.example@otro.example", "https://tienda.example/a b", `https://tienda.example/${"a".repeat(2000)}`,
      ];
      for (const url of bad) {
        for (const reply of [await s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Trampa", url }), await s.carlos.send("PATCH", s.L(at, `/lists/${list.id}/items/${item.id}`), { url })]) {
          expect([reply.status, reply.code, reply.json["data"]], url).toEqual([422, "VALIDATION_ERROR", expect.objectContaining({ field: "url" })]);
        }
      }
      expect((await s.snapshot(at, s.carlos, list.id)).items.map((each) => [each.name, each.url])).toEqual([["Bici", "https://tienda.example/bici"]]);
    });

    it("RF-LIS-25: el precio es un entero de céntimos, nunca negativo, con decimales ni como texto", async () => {
      const { at, list } = await wishlist();
      const item = await s.addItem(at, s.carlos, list.id, { name: "Bici", estimatedPriceCents: 100 });
      // Lo que no es un entero ni siquiera pasa el esquema (400); lo demás lo rechaza la regla (422).
      for (const [estimatedPriceCents, status] of [[-1, 422], [1e12, 422], [12.5, 400], [0.1, 400], ["100", 400]] as const) {
        for (const reply of [await s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Trampa", estimatedPriceCents }), await s.carlos.send("PATCH", s.L(at, `/lists/${list.id}/items/${item.id}`), { estimatedPriceCents })]) {
          expect([reply.status, reply.code], String(estimatedPriceCents)).toEqual([status, status === 422 ? "VALIDATION_ERROR" : "BAD_REQUEST"]);
        }
      }
      expect((await s.snapshot(at, s.carlos, list.id)).items.map((each) => each.estimatedPriceCents)).toEqual([100]);
    });

    it("RF-LIS-25: en los demás tipos de lista, 422 FIELD_NOT_ALLOWED_FOR_TYPE, también con un enlace no válido; `null` no molesta", async () => {
      const at = await s.home();
      for (const type of ["SHOPPING", "TODO", "PACKING", "GENERIC"]) {
        const list = await s.newList(at, s.carlos, { name: type, type });
        const item = await s.addItem(at, s.carlos, list.id, { name: "Algo", url: null, estimatedPriceCents: null });
        for (const body of [{ url: "https://tienda.example" }, { url: "javascript:alert(1)" }, { estimatedPriceCents: 0 }]) {
          for (const reply of [await s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Otro", ...body }), await s.carlos.send("PATCH", s.L(at, `/lists/${list.id}/items/${item.id}`), body)]) {
            expect([reply.status, reply.code], `${type} ${JSON.stringify(body)}`).toEqual([422, "FIELD_NOT_ALLOWED_FOR_TYPE"]);
          }
        }
      }
    });

    it("RF-LIS-25 CA2: ninguna acción sobre un deseo con precio crea un coste ni un gasto, con Gastos activo", async () => {
      const { at, list } = await wishlist();
      const modules = await integrationDb().selectFrom("core_household_module").select("moduleId").where("householdId", "=", at.id).where("enabled", "=", true).execute();
      expect(modules.map((module) => module.moduleId)).toContain("expenses");
      const item = await s.addItem(at, s.carlos, list.id, { name: "Bici", quantity: "2", estimatedPriceCents: 50_000, assignedToMemberId: at.mario });
      await s.editItem(at, s.carlos, item, { estimatedPriceCents: 60_000 });
      await s.check(at, s.mario, item);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${list.id}/clear-checked`)));
      await s.addItem(at, s.carlos, list.id, { name: "Casco", estimatedPriceCents: 3_000 });
      await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${list.id}`)));
      for (const table of ["core_cost", "expenses_expense", "expenses_ledger_transaction"] as const) {
        expect(await integrationDb().selectFrom(table).select("id").where("householdId", "=", at.id).execute(), table).toEqual([]);
      }
      const outbox = await integrationDb().selectFrom("core_event_outbox").select("event").where("householdId", "=", at.id).execute();
      expect(outbox.filter(({ event }) => /cost|expense/.test(event))).toEqual([]);
    });
  });

  describe("pasillos del hogar (RF-LIS-27)", () => {
    const A = (at: Home, rest = "") => s.L(at, `/aisles${rest}`);
    const put = (at: Home, user: Person, key: string, body: Record<string, unknown>) => user.send("PUT", A(at, `/${key}`), body);
    const keysOf = async (at: Home, user: Person) => (await s.aisles(at, user)).map((aisle) => aisle.key);
    const system = SYSTEM_AISLES.map((aisle) => aisle.key);

    it("RF-LIS-27 CA3: sin configuración propia, el hogar ve el vocabulario de sistema, sin sus palabras clave", async () => {
      const at = await s.home();
      expect(await s.aisles(at, s.eva)).toEqual(SYSTEM_AISLES.map(({ key, emoji, sortOrder }) => ({ key, label: null, emoji, sortOrder, isSystem: true, isHidden: false, keywords: [] })));
    });

    it("RF-LIS-27 CA1: solo ADMIN y OWNER los configuran; MEMBER y LIMITED reciben 403 y no cambia nada", async () => {
      const at = await s.home();
      const own = customAisleKey(createId());
      await s.ok(put(at, s.dani, own, { label: "A granel" }));
      const before = await s.aisles(at, s.ana);
      for (const user of [s.carlos, s.eva]) {
        const replies = [
          await put(at, user, "bakery", { isHidden: true }),
          await put(at, user, customAisleKey(createId()), { label: "Mío" }),
          await user.send("PUT", A(at, "/order"), { order: ["frozen"] }),
          await user.send("DELETE", A(at, `/${own}`)),
        ];
        expect(replies.map((reply) => reply.status), user.name).toEqual([403, 403, 403, 403]);
      }
      expect(await s.aisles(at, s.ana)).toEqual(before);
      await s.ok(s.ana.send("PUT", A(at, "/order"), { order: ["frozen"] }));
      await s.ok(s.ana.send("DELETE", A(at, `/${own}`)));
      expect(await keysOf(at, s.eva)).toEqual(["frozen", ...system.filter((key) => key !== "frozen")]);
    });

    it("RF-LIS-27 CA1: se reordenan todos juntos, ocultos y propios incluidos; lo no pedido va detrás en su orden y lo desconocido se ignora", async () => {
      const at = await s.home();
      const own = customAisleKey(createId());
      await s.ok(put(at, s.dani, own, { label: "A granel" }));
      await s.ok(put(at, s.dani, "dairy_eggs", { isHidden: true }));
      expect(await s.ok(s.dani.send("PUT", A(at, "/order"), { order: ["frozen", customAisleKey(createId()), own, "dairy_eggs", "frozen"] }))).toEqual({ reordered: 10 });
      const expected = ["frozen", own, "dairy_eggs", ...system.filter((key) => !["frozen", "dairy_eggs"].includes(key))];
      const aisles = await s.aisles(at, s.eva);
      expect(aisles.map((aisle) => aisle.key)).toEqual(expected);
      expect(aisles.map((aisle) => aisle.sortOrder)).toEqual(expected.map((_, index) => index + 1));
      // Mover no pierde lo demás de cada pasillo.
      expect(aisles.slice(0, 3).map((aisle) => [aisle.label, aisle.emoji, aisle.isHidden])).toEqual([[null, "🧊", false], ["A granel", null, false], [null, "🥛", true]]);
    });

    it("RF-LIS-27 CA1: el nuevo va el último, delante de «Otros» solo si es el que cierra, también después de reordenar", async () => {
      const at = await s.home();
      await s.ok(s.dani.send("PUT", A(at, "/order"), { order: ["frozen"] }));
      const [first, second] = [customAisleKey(createId()), customAisleKey(createId())];
      await s.ok(put(at, s.dani, first, { label: "Mascotas del hogar" }));
      expect((await keysOf(at, s.eva)).slice(-2)).toEqual([first, "other"]);
      await s.ok(s.dani.send("PUT", A(at, "/order"), { order: ["other"] }));
      await s.ok(put(at, s.dani, second, { label: "Papelería del hogar" }));
      const keys = await keysOf(at, s.eva);
      expect([keys[0], keys.at(-1)]).toEqual(["other", second]);
    });

    it("RF-LIS-27 CA1: crear uno propio con nombre, emoji y palabras clave; repetir el alta no crea otro y editarlo solo cambia lo que viene", async () => {
      const at = await s.home();
      const key = customAisleKey(createId());
      const body = { label: "  A   granel ", emoji: "🌰", keywords: ["Nueces", " nueces ", "NUECES", "", "Pipas"] };
      const created = await s.ok(put(at, s.dani, key, body));
      expect(created).toMatchObject({ key, label: "A granel", emoji: "🌰", isSystem: false, isHidden: false, keywords: ["Nueces", "Pipas"] });
      expect(await s.ok(put(at, s.dani, key, body))).toEqual(created);
      expect(await s.ok(put(at, s.ana, key, { isHidden: true }))).toEqual({ ...created, isHidden: true });
      expect(await s.ok(put(at, s.ana, key, { emoji: null, label: "Granel" }))).toEqual({ ...created, isHidden: true, emoji: null, label: "Granel" });
      expect((await keysOf(at, s.eva)).filter((each) => each === key)).toHaveLength(1);
      // Uno de sistema: emoji y palabras clave, sí.
      expect(await s.ok(put(at, s.dani, "bakery", { emoji: "🍞", keywords: ["masa madre"] }))).toMatchObject({ key: "bakery", label: null, emoji: "🍞", keywords: ["masa madre"], isSystem: true });
      expect(await s.ok(put(at, s.dani, "bakery", { emoji: null }))).toMatchObject({ emoji: "🥖", keywords: ["masa madre"] });
    });

    it("RF-LIS-27 CA1: los de sistema no cambian de nombre ni se borran; una clave desconocida o datos no válidos, 422", async () => {
      const at = await s.home();
      const own = () => customAisleKey(createId());
      const cases: Array<[Promise<{ status: number; code: unknown }>, string]> = [
        [put(at, s.dani, "bakery", { label: "Obrador" }), "VALIDATION_ERROR"],
        [s.dani.send("DELETE", A(at, "/bakery")), "INVALID_AISLE"],
        [put(at, s.dani, "panaderia", { label: "Obrador" }), "INVALID_AISLE"],
        [put(at, s.dani, "c_No-Vale", { label: "Obrador" }), "INVALID_AISLE"],
        [put(at, s.dani, own(), { emoji: "🌰" }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "   " }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "x".repeat(41) }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "Obrador", emoji: "pan" }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "Obrador", emoji: "🌰🌰" }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "Obrador", keywords: ["x".repeat(41)] }), "VALIDATION_ERROR"],
        [put(at, s.dani, own(), { label: "Obrador", keywords: Array.from({ length: 51 }, (_, index) => `palabra ${index}`) }), "VALIDATION_ERROR"],
      ];
      for (const [index, [reply, code]] of cases.entries()) {
        const { status, code: received } = await reply;
        expect([status, received], `caso ${index}`).toEqual([422, code]);
      }
      expect(await integrationDb().selectFrom("lists_aisle").select("key").where("householdId", "=", at.id).execute()).toEqual([]);
    });

    it("RF-LIS-27 CA1: como mucho 30 propios, también a la vez; con el máximo, los que hay se siguen editando", async () => {
      const at = await s.home();
      const keys = Array.from({ length: MAX_CUSTOM_AISLES - 2 }, () => customAisleKey(createId()));
      for (const [index, key] of keys.entries()) await s.ok(put(at, s.dani, key, { label: `Pasillo ${index}` }));
      const replies = await Promise.all(Array.from({ length: 5 }, (_, index) => put(at, s.dani, customAisleKey(createId()), { label: `Último ${index}` })));
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 200, 422, 422, 422]);
      expect(replies.find((reply) => reply.status === 422)?.json).toMatchObject({ code: "AISLE_LIMIT_REACHED", data: { max: 30 } });
      const aisles = await s.aisles(at, s.eva);
      expect(aisles.filter((aisle) => !aisle.isSystem)).toHaveLength(30);
      // Los que se crearon en fila conservan su orden.
      expect(aisles.map((aisle) => aisle.key).filter((key) => keys.includes(key))).toEqual(keys);
      await s.ok(put(at, s.dani, keys[0] as string, { label: "Renombrado" }));
      await s.ok(put(at, s.dani, "bakery", { isHidden: true }));
    });

    it("RF-LIS-27 CA2: ocultar un pasillo, o borrar uno propio, conserva el valor en los elementos, también al editarlos; borrar otra vez no hace nada", async () => {
      const at = await s.home();
      const own = customAisleKey(createId());
      await s.ok(put(at, s.dani, own, { label: "A granel" }));
      const nuts = await s.addItem(at, s.carlos, at.shopping, { name: "Nueces", aisleKey: own });
      const bread = await s.addItem(at, s.carlos, at.shopping, { name: "Pan" });
      await s.ok(put(at, s.dani, "bakery", { isHidden: true }));
      expect(await s.ok(s.dani.send("DELETE", A(at, `/${own}`)))).toEqual({ deleted: true });
      expect(await s.ok(s.dani.send("DELETE", A(at, `/${own}`)))).toEqual({ deleted: false });
      expect(await keysOf(at, s.eva)).toEqual(system);
      const values = async () => (await s.snapshot(at, s.eva, at.shopping)).items.map((item) => [item.id, item.aisleKey]);
      expect(await values()).toEqual([[nuts.id, own], [bread.id, "bakery"]]);
      // El formulario de edición reenvía el pasillo que tenía.
      await s.editItem(at, s.carlos, nuts, { note: "Peladas", aisleKey: own });
      await s.editItem(at, s.carlos, nuts, { name: "Nueces peladas" });
      expect(await values()).toEqual([[nuts.id, own], [bread.id, "bakery"]]);
      // Uno nuevo ya no cae en el borrado.
      expect((await s.addItem(at, s.carlos, at.shopping, { name: "Nueces" })).aisleKey).toBeNull();
    });

    it("RF-LIS-27 CA2, RF-LIS-20 CA3: elegir un pasillo que alguien acaba de borrar no enseña al hogar que ese artículo va sin pasillo", async () => {
      const at = await s.home();
      const own = customAisleKey(createId());
      await s.ok(put(at, s.dani, own, { label: "A granel" }));
      const milk = await s.addItem(at, s.carlos, at.shopping, { name: "Leche" });
      await s.ok(s.dani.send("DELETE", A(at, `/${own}`)));
      expect((await s.editItem(at, s.carlos, milk, { aisleKey: own })).aisleKey).toBeNull();
      expect((await s.addItem(at, s.carlos, at.shopping, { name: "Leche" })).aisleKey).toBe("dairy_eggs");
    });

    it("RF-LIS-27 CA1: las palabras clave del hogar ganan a las de sistema al añadir, y dejan de valer al quitarlas", async () => {
      const at = await s.home();
      const own = customAisleKey(createId());
      await s.ok(put(at, s.dani, own, { label: "Refrigerados", keywords: ["leche", "Té"] }));
      const aisleOf = async (name: string) => (await s.addItem(at, s.carlos, at.shopping, { name })).aisleKey;
      expect(await aisleOf("Leche entera")).toBe(own);
      expect(await aisleOf("Té con chocolate")).toBe(own);
      expect(await aisleOf("Queso")).toBe("dairy_eggs");
      expect(await aisleOf("Tornillos")).toBeNull();
      await s.ok(put(at, s.dani, own, { keywords: [] }));
      expect(await aisleOf("Leche entera")).toBe("dairy_eggs");
    });

    it("RF-LIS-27, RNF-NUC-01: cada hogar tiene los suyos, aunque compartan clave; el de otro hogar no vale aquí", async () => {
      const [at, elsewhere] = [await s.home(), await s.home("Otra")];
      const [shared, foreign] = [customAisleKey(createId()), customAisleKey(createId())];
      await s.ok(put(at, s.dani, shared, { label: "Aquí", keywords: ["nueces"] }));
      await s.ok(put(elsewhere, s.dani, shared, { label: "Allí" }));
      await s.ok(put(elsewhere, s.dani, foreign, { label: "Solo allí", keywords: ["tornillos"] }));
      await s.ok(put(elsewhere, s.dani, "bakery", { isHidden: true }));
      await s.ok(s.dani.send("PUT", A(elsewhere, "/order"), { order: ["frozen"] }));
      const labels = async (home: Home) => (await s.aisles(home, s.eva)).filter((aisle) => !aisle.isSystem).map((aisle) => aisle.label);
      expect([await labels(at), await labels(elsewhere)]).toEqual([["Aquí"], ["Allí", "Solo allí"]]);
      expect((await s.aisles(at, s.eva)).filter((aisle) => aisle.isHidden)).toEqual([]);
      expect((await keysOf(at, s.eva))[0]).toBe("produce");
      expect((await s.addItem(at, s.carlos, at.shopping, { name: "Tornillos", aisleKey: foreign })).aisleKey).toBeNull();
      expect((await s.addItem(elsewhere, s.carlos, elsewhere.shopping, { name: "Nueces" })).aisleKey).toBeNull();
      expect(await s.ok(s.dani.send("DELETE", A(at, `/${foreign}`)))).toEqual({ deleted: false });
      await s.ok(s.dani.send("DELETE", A(at, `/${shared}`)));
      expect([await labels(at), await labels(elsewhere)]).toEqual([[], ["Allí", "Solo allí"]]);
    });
  });
});
