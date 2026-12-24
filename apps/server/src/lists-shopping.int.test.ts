import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { MAX_HISTORY_PER_TYPE } from "@fogarr/module-lists/domain/types";
import { holdHouseholdKey, integrationDatabaseAvailable, integrationDb, seedReplicated, waitForLockWaiters } from "@/core/testing/integration";
import { pruneHistory, recordUsage } from "@/modules/lists/server/history.service";
import { createItem, createItems } from "@/modules/lists/server/items.service";
import { H, type Reply } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Artículos frecuentes y sugerencias (docs/spec/03-listas.md, RF-LIS-20) contra PostgreSQL REAL. Las
// secciones, los pasillos y los deseos, en `lists-organize.int.test.ts`; la foto, en `lists-photos.int.test.ts`.

describe.skipIf(!integrationDatabaseAvailable())("listas: artículos frecuentes y sugerencias (PostgreSQL)", () => {
  let s: ListsServer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_shop");
  });
  afterAll(async () => {
    await s?.stop();
  });

  /** Añade a la hora que diga la prueba: lo que se compara por recencia no comparte instante. */
  const addAt = async (at: Home, listId: string, name: string, minute: number, extra: { quantity?: string; unit?: string } = {}) =>
    createItem(await s.contextOf(at, s.carlos, new Date(Date.UTC(2030, 0, 1, 10, minute))), { listId, name, ...extra });
  const countOf = async (at: Home, name: string) => (await s.history(at)).filter((row) => row.normalizedName === name).map((row) => row.useCount);

  describe("qué se aprende y qué se sugiere", () => {
    it("RF-LIS-20: aprende de las listas del hogar de la compra y de equipaje, cada tipo por su lado; de los demás tipos, nada", async () => {
      const at = await s.home();
      for (const type of ["SHOPPING", "PACKING", "TODO", "WISHLIST", "GENERIC"]) {
        const list = await s.newList(at, s.carlos, { name: type, type });
        await s.addItem(at, s.carlos, list.id, { name: `Artículo de ${type}` });
      }
      expect((await s.history(at)).map((row) => [row.type, row.displayName])).toEqual([["SHOPPING", "Artículo de SHOPPING"], ["PACKING", "Artículo de PACKING"]]);
      // Se comparte con todo el hogar, también con quien solo añade y marca.
      expect(await s.suggested(at, s.eva)).toEqual(["Artículo de SHOPPING"]);
      expect(await s.suggested(at, s.eva, { type: "PACKING" })).toEqual(["Artículo de PACKING"]);
      expect((await s.suggestionsReply(at, s.eva, { type: "TODO" } as never)).status).toBe(400);
      // En una lista que no es de la compra ni de equipaje no se sugiere nada.
      const todo = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      expect(await s.suggested(at, s.carlos, { excludeListId: todo.id })).toEqual([]);
    });

    it("RF-LIS-20 CA1: hasta 6 coincidencias por principio de palabra, por usos y después por lo más reciente, con su pasillo, su unidad y su cantidad habituales", async () => {
      const at = await s.home();
      const names = ["Lechuga", "Lejía", "Lentejas", "Leche", "Leche", "Café con leche", "Levadura", "Lenguado", "Chocoleche", "Aceite"];
      for (const [minute, name] of names.entries()) await addAt(at, at.shopping, name, minute, minute === 3 ? { quantity: "1,5", unit: "l" } : {});
      // Leche, dos usos; lo demás, uno: de lo más reciente a lo más antiguo, y «Lechuga» ya no cabe.
      expect(await s.suggested(at, s.mario, { q: "LÉ" })).toEqual(["Leche", "Lenguado", "Levadura", "Café con leche", "Lentejas", "Lejía"]);
      expect(await s.suggested(at, s.mario, { q: "le", limit: 2 })).toEqual(["Leche", "Lenguado"]);
      // Sin pasillo elegido a mano no hay ninguno recordado: al añadirla sin decirlo, el servidor le pone el suyo.
      expect((await s.suggestions(at, s.mario, { q: "leche" }))[0]).toEqual({ id: expect.any(String), name: "Leche", aisleKey: null, unit: "l", lastQuantity: "1.5" });
      expect(await s.addItem(at, s.mario, at.shopping, { name: "Leche", unit: "l" })).toMatchObject({ aisleKey: "dairy_eggs", unit: "l" });
      expect(await s.suggested(at, s.mario, { q: "oliva" })).toEqual([]);
    });

    it("RF-LIS-20 CA2: sin texto, los 12 más usados que no estén pendientes en la lista abierta; lo ya marcado vuelve a ofrecerse", async () => {
      const at = await s.home();
      const ctx = await s.contextOf(at, s.carlos, new Date(Date.UTC(2030, 0, 1, 10)));
      const other = await s.newList(at, s.carlos, { name: "Mercado" });
      const names = Array.from({ length: 14 }, (_, index) => `Frecuente ${String.fromCharCode(65 + index)}`);
      // El primero se usa 14 veces; el último, una.
      for (const [index] of names.entries()) await createItems(ctx, { listId: other.id, items: names.slice(0, 14 - index).map((name) => ({ name })) });
      expect(await s.suggested(at, s.eva)).toEqual(names.slice(0, 12));
      expect(await s.suggested(at, s.eva, { excludeListId: at.shopping })).toEqual(names.slice(0, 12));

      const first = await s.addItem(at, s.eva, at.shopping, { name: "  FRECUENTE   a " });
      await s.addItem(at, s.eva, at.shopping, { name: "Frecuente C" });
      const open = await s.suggested(at, s.eva, { excludeListId: at.shopping });
      expect(open).toHaveLength(12);
      expect(open.map((name) => name.toLowerCase())).toEqual(names.filter((_, index) => index !== 0 && index !== 2).map((name) => name.toLowerCase()));
      expect(await s.suggested(at, s.eva, { excludeListId: at.shopping, q: "frecuente c" })).toEqual([]);
      await s.check(at, s.eva, first);
      expect((await s.suggested(at, s.eva, { excludeListId: at.shopping }))[0]?.toLowerCase()).toBe("frecuente a");
    });

    it("RF-LIS-20 CA3: el pasillo elegido a mano, al añadir o al corregirlo, se recuerda para todo el hogar y gana a las palabras clave, también a las del hogar", async () => {
      const at = await s.home();
      const other = await s.newList(at, s.dani, { name: "Mercado" });
      expect((await s.addItem(at, s.carlos, at.shopping, { name: "Pan" })).aisleKey).toBe("bakery");
      await s.addItem(at, s.carlos, at.shopping, { name: "PAN", aisleKey: "frozen" });
      expect((await s.addItem(at, s.dani, other.id, { name: "pan" })).aisleKey).toBe("frozen");

      const milk = await s.addItem(at, s.carlos, at.shopping, { name: "Leche" });
      expect(milk.aisleKey).toBe("dairy_eggs");
      await s.editItem(at, s.carlos, milk, { aisleKey: "other" });
      await s.ok(s.dani.send("PUT", s.L(at, "/aisles/pantry"), { keywords: ["leche"] }));
      expect((await s.addItem(at, s.dani, other.id, { name: "Leche" })).aisleKey).toBe("other");
      expect((await s.addItem(at, s.dani, other.id, { name: "Leche condensada" })).aisleKey).toBe("pantry");
      expect((await s.suggestions(at, s.eva, { q: "leche" })).map((item) => [item.name, item.aisleKey])).toEqual([["Leche", "other"], ["Leche condensada", null]]);
      // Corregir el pasillo no es usarlo otra vez.
      expect(await countOf(at, "leche")).toEqual([2]);
      // Si cambia de idea, vale lo último.
      await s.addItem(at, s.carlos, at.shopping, { name: "Pan", aisleKey: "bakery" });
      expect((await s.addItem(at, s.dani, other.id, { name: "Pan" })).aisleKey).toBe("bakery");
    });

    it("RF-LIS-20 CA5: «No sugerir más» vale para todo el hogar y aunque se vuelva a añadir; repetirlo no cambia nada; LIMITED no puede (403) y desde otro hogar no hace nada", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      await s.addItem(at, s.carlos, at.shopping, { name: "Tabaco" });
      await s.addItem(at, s.carlos, at.shopping, { name: "Tomillo" });
      const [tobacco] = await s.suggestions(at, s.carlos, { q: "tabaco" });
      const url = (home: Home) => s.L(home, `/suggestions/${tobacco?.id}`);
      expect((await s.eva.send("DELETE", url(at))).status).toBe(403);
      expect(await s.ok(s.mario.send("DELETE", url(elsewhere)))).toEqual({ hidden: false });
      expect(await s.suggested(at, s.eva, { q: "tabaco" })).toEqual(["Tabaco"]);

      expect(await s.ok(s.mario.send("DELETE", url(at)))).toEqual({ hidden: true });
      expect(await s.ok(s.mario.send("DELETE", url(at)))).toEqual({ hidden: false });
      expect(await s.ok(s.mario.send("DELETE", s.L(at, `/suggestions/${createId()}`)))).toEqual({ hidden: false });
      await s.addItem(at, s.carlos, at.shopping, { name: "Tabaco" });
      for (const user of [s.ana, s.carlos, s.eva]) {
        expect(await s.suggested(at, user)).toEqual(["Tomillo"]);
        expect(await s.suggested(at, user, { q: "tabaco" })).toEqual([]);
      }
    });

    it("RF-LIS-20: el historial es de cada hogar; con el módulo desactivado, 404; quien no es del hogar, 404", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      await s.addItem(at, s.carlos, at.shopping, { name: "Solo de aquí" });
      expect(await s.suggested(elsewhere, s.carlos)).toEqual([]);
      expect((await s.suggestionsReply(elsewhere, s.carlos, { excludeListId: at.shopping })).code).toBe("LIST_NOT_FOUND");
      const stranger = await s.person("Olga");
      expect((await s.suggestionsReply(at, stranger)).status).toBe(404);
      await s.ok(s.ana.send("PUT", H(at.id, "/modules/lists"), { enabled: false }));
      expect((await s.suggestionsReply(at, s.carlos)).status).toBe(404);
      expect((await s.carlos.send("DELETE", s.L(at, `/suggestions/${createId()}`))).status).toBe(404);
    });
  });

  describe("cuántas veces se ha usado", () => {
    it("RF-LIS-20 CA1: un reenvío con el mismo id no cuenta otra vez, ni solo, ni a la vez, ni dentro de un lote", async () => {
      const at = await s.home();
      const body = { id: createId(), name: "Reenviado" };
      for (let attempt = 0; attempt < 3; attempt += 1) expect((await s.addItem(at, s.carlos, at.shopping, body)).id).toBe(body.id);
      expect(await countOf(at, "reenviado")).toEqual([1]);

      const twin = { id: createId(), name: "Gemelo" };
      const replies = await Promise.all(Array.from({ length: 6 }, () => s.addItem(at, s.carlos, at.shopping, twin)));
      expect(new Set(replies.map((item) => item.id))).toEqual(new Set([twin.id]));
      expect(await countOf(at, "gemelo")).toEqual([1]);

      const ctx = await s.contextOf(at, s.carlos);
      const batch = [{ id: createId(), name: "En lote" }, { id: createId(), name: "EN LOTE" }];
      await createItems(ctx, { listId: at.shopping, items: batch });
      await createItems(ctx, { listId: at.shopping, items: batch });
      expect(await countOf(at, "en lote")).toEqual([2]);
      await createItems(ctx, { listId: at.shopping, items: [...batch, { id: createId(), name: "En lote" }] });
      expect(await countOf(at, "en lote")).toEqual([3]);
    });

    it("RF-LIS-20 CA1 (concurrencia): altas simultáneas del mismo artículo, en varias listas, dejan una fila con el recuento exacto", async () => {
      const at = await s.home();
      const other = await s.newList(at, s.dani, { name: "Mercado" });
      await Promise.all(
        Array.from({ length: 18 }, (_, index) => s.addItem(at, [s.ana, s.dani, s.carlos, s.eva][index % 4] ?? s.ana, index % 2 === 0 ? at.shopping : other.id, { name: ["Plátanos", "platanos", " PLÁTANOS "][index % 3] })),
      );
      const rows = await s.history(at);
      expect(rows.map((row) => [row.normalizedName, row.useCount])).toEqual([["platanos", 18]]);
      expect([...(rows[0]?.sourceListIds ?? [])].sort()).toEqual([at.shopping, other.id].sort());
    });

    it("RF-LIS-20 (apartado 5.2, regla 4): si el historial falla, el alta y la corrección del pasillo se guardan igual", async () => {
      const at = await s.home();
      const constraint = "prueba_historial_roto";
      await integrationDb().schema.alterTable("lists_item_history").addCheckConstraint(constraint, sql`"displayName" <> 'Historial roto'`).execute();
      try {
        const item = await s.addItem(at, s.carlos, at.shopping, { name: "Historial roto" });
        expect((await s.editItem(at, s.carlos, item, { aisleKey: "frozen" })).aisleKey).toBe("frozen");
        expect((await s.snapshot(at, s.ana, at.shopping)).items.map((each) => [each.id, each.aisleKey])).toEqual([[item.id, "frozen"]]);
        expect(await s.history(at)).toEqual([]);
        // No deja nada roto detrás.
        await s.addItem(at, s.carlos, at.shopping, { name: "Historial sano" });
        expect((await s.history(at)).map((row) => row.displayName)).toEqual(["Historial sano"]);
      } finally {
        await integrationDb().schema.alterTable("lists_item_history").dropConstraint(constraint).execute();
      }
    });

    it("RF-LIS-20 CA5 (apartado 9.3): la purga no olvida un «No sugerir más», por antiguo que sea", async () => {
      const at = await s.home();
      const rows = Array.from({ length: MAX_HISTORY_PER_TYPE + 1 }, (_, index) => ({
        id: createId(), householdId: at.id, type: "SHOPPING" as const, normalizedName: `articulo ${index}`, displayName: `Artículo ${index}`,
        lastUsedAt: new Date(Date.UTC(2030, 0, 1) + index * 60_000), isHidden: index === 0, sourceListIds: [at.shopping],
      }));
      await seedReplicated([at.id], (trx) => trx.insertInto("lists_item_history").values(rows).execute());
      await pruneHistory({}, { id: "purga-ocultos", attempt: 1, signal: new AbortController().signal, now: new Date() });
      const left = new Set((await s.history(at)).map((row) => row.normalizedName));
      expect([left.size, left.has("articulo 0"), left.has("articulo 1")]).toEqual([MAX_HISTORY_PER_TYPE, true, false]);
    });

    it("RF-LIS-20 (apartado 9.3): la purga deja los 1000 más recientes de cada tipo, aunque los antiguos se usaran más, sin tocar otros hogares; repetirla no quita nada", async () => {
      const at = await s.home();
      const small = await s.home("Pequeña");
      await s.addItem(small, s.carlos, small.shopping, { name: "Se queda" });
      const rows = (["SHOPPING", "PACKING"] as const).flatMap((type) =>
        Array.from({ length: MAX_HISTORY_PER_TYPE + (type === "SHOPPING" ? 3 : 1) }, (_, index) => ({
          id: createId(), householdId: at.id, type, normalizedName: `articulo ${index}`, displayName: `Artículo ${index}`,
          useCount: index < 3 ? 500 : 1, lastUsedAt: new Date(Date.UTC(2030, 0, 1) + index * 60_000), sourceListIds: [at.shopping],
        })),
      );
      await seedReplicated([at.id], (trx) => trx.insertInto("lists_item_history").values(rows).execute());
      const run = () => pruneHistory({}, { id: "purga", attempt: 1, signal: new AbortController().signal, now: new Date() });
      await run();
      const left = await s.history(at);
      expect(MAX_HISTORY_PER_TYPE).toBe(1000);
      expect(["SHOPPING", "PACKING"].map((type) => left.filter((row) => row.type === type).length)).toEqual([1000, 1000]);
      const gone = rows.filter((row) => !left.some((each) => each.id === row.id)).map((row) => `${row.type} ${row.normalizedName}`);
      expect(gone).toEqual(["SHOPPING articulo 0", "SHOPPING articulo 1", "SHOPPING articulo 2", "PACKING articulo 0"]);
      await run();
      expect(await s.history(at)).toHaveLength(2000);
      expect((await s.history(small)).map((row) => row.displayName)).toEqual(["Se queda"]);
    });
  });

  describe("privacidad (RF-LIS-20 CA4)", () => {
    it("RF-LIS-20 CA4: una lista privada nunca alimenta el historial: ni al añadir, ni en lote, ni al elegir pasillo, ni para su propietario", async () => {
      const at = await s.home();
      for (const type of ["SHOPPING", "PACKING"]) {
        const own = await s.newList(at, s.carlos, { name: "Sorpresa", type, visibility: "PRIVATE" });
        const item = await s.addItem(at, s.carlos, own.id, { name: "Anillo de compromiso", ...(type === "SHOPPING" ? { aisleKey: "frozen" } : {}) });
        await createItems(await s.contextOf(at, s.carlos), { listId: own.id, items: [{ name: "Anillo de compromiso" }, { name: "Alianzas grabadas" }] });
        if (type === "SHOPPING") await s.editItem(at, s.carlos, item, { aisleKey: "bakery" });
        expect(await s.history(at)).toEqual([]);
        for (const user of [s.ana, s.dani, s.carlos, s.mario, s.eva]) expect(await s.suggested(at, user, { type: type as "SHOPPING" })).toEqual([]);
      }
      // Lo que se elige en una privada tampoco se nota en las del hogar.
      expect((await s.addItem(at, s.mario, at.shopping, { name: "Anillo de compromiso" })).aisleKey).toBeNull();
    });

    it("RF-LIS-20 CA4: una del hogar que pasa a privada olvida lo aprendido solo en ella, también lo ya vaciado, y conserva lo usado además en otra", async () => {
      const at = await s.home();
      const gifts = await s.newList(at, s.carlos, { name: "Regalos" });
      const cleared = await s.addItem(at, s.carlos, gifts.id, { name: "Reloj de bolsillo" });
      await s.check(at, s.carlos, cleared);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${gifts.id}/clear-checked`)));
      const removed = await s.addItem(at, s.carlos, gifts.id, { name: "Pulsera trenzada" });
      await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${gifts.id}/items/${removed.id}`)));
      await s.addItem(at, s.carlos, gifts.id, { name: "Anillo de compromiso" });
      await s.addItem(at, s.carlos, gifts.id, { name: "Chocolate", quantity: "7", unit: "para Mario" });
      await s.addItem(at, s.mario, at.shopping, { name: "chocolate" });
      await s.addItem(at, s.mario, at.shopping, { name: "Harina" });
      expect(await s.history(at)).toHaveLength(5);

      await s.share(at, s.carlos, gifts.id, "PRIVATE");
      expect((await s.history(at)).map((row) => [row.normalizedName, row.sourceListIds])).toEqual([["chocolate", [at.shopping]], ["harina", [at.shopping]]]);
      // Lo compartido se queda, sin la cantidad ni la unidad que se escribieron en la que ya no ven.
      expect((await s.history(at)).map((row) => [row.lastQuantity, row.unit])).toEqual([[null, null], [null, null]]);
      for (const user of [s.ana, s.dani, s.carlos]) expect((await s.suggested(at, user)).map((name) => name.toLowerCase()).sort()).toEqual(["chocolate", "harina"]);

      // Siendo privada no aprende; al volver al hogar, solo lo que se añada desde entonces.
      await s.addItem(at, s.carlos, gifts.id, { name: "Chocolate" });
      await s.addItem(at, s.carlos, gifts.id, { name: "Collar de perlas" });
      expect((await s.history(at)).map((row) => row.sourceListIds)).toEqual([[at.shopping], [at.shopping]]);
      await s.share(at, s.carlos, gifts.id, "HOUSEHOLD");
      expect((await s.history(at)).map((row) => row.normalizedName)).toEqual(["chocolate", "harina"]);
      await s.addItem(at, s.carlos, gifts.id, { name: "Vela aromática" });
      expect((await s.history(at)).map((row) => row.normalizedName)).toEqual(["chocolate", "harina", "vela aromatica"]);
      // Y si la otra se hace privada después, «Chocolate» ya no queda en ninguna.
      await s.share(at, s.ana, at.shopping, "PRIVATE");
      expect((await s.history(at)).map((row) => row.normalizedName)).toEqual(["vela aromatica"]);
    });

    it("RF-LIS-20 CA4: lo de equipaje también se olvida, sin tocar lo del mismo nombre de la compra", async () => {
      const at = await s.home();
      const bag = await s.newList(at, s.carlos, { name: "Maleta", type: "PACKING" });
      await s.addItem(at, s.carlos, bag.id, { name: "Cepillo" });
      await s.addItem(at, s.carlos, at.shopping, { name: "Cepillo" });
      await s.share(at, s.carlos, bag.id, "PRIVATE");
      expect((await s.history(at)).map((row) => [row.type, row.normalizedName])).toEqual([["SHOPPING", "cepillo"]]);
    });

    it("RF-LIS-20 CA4, RF-LIS-02 CA1: `excludeListId` de una privada ajena responde el mismo 404 que una inexistente, también al ADMIN y al OWNER", async () => {
      const at = await s.home();
      const own = await s.newList(at, s.carlos, { name: "Sorpresa", visibility: "PRIVATE" });
      for (const user of [s.ana, s.dani, s.mario, s.eva]) {
        const [hidden, missing] = [await s.suggestionsReply(at, user, { excludeListId: own.id }), await s.suggestionsReply(at, user, { excludeListId: createId() })];
        expect([hidden.status, hidden.code], user.name).toEqual([404, "LIST_NOT_FOUND"]);
        expect(hidden.text).toBe(missing.text);
      }
      expect((await s.suggestionsReply(at, s.carlos, { excludeListId: own.id })).status).toBe(200);
    });

    // Las tres formas de cruzarse un alta y el paso a privada; la prueba fija el instante del cruce.
    it("RF-LIS-20 CA4 (carrera): el alta que se está recordando cuando la lista pasa a privada no deja rastro", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Regalos" });
      const held = await holdHouseholdKey(at.id, "lists.history");
      const running: Array<Promise<Reply>> = [];
      try {
        // Guardado ya el elemento, espera para anotarlo; el cambio de visibilidad llega detrás.
        running.push(s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Anillo de compromiso" }));
        await waitForLockWaiters(1);
        running.push(s.carlos.send("PATCH", s.L(at, `/lists/${list.id}`), { visibility: "PRIVATE" }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      expect((await Promise.all(running)).map((reply) => reply.status)).toEqual([201, 200]);
      expect((await s.snapshot(at, s.carlos, list.id)).items).toHaveLength(1);
      expect(await s.history(at)).toEqual([]);
    });

    it("RF-LIS-20 CA4 (carrera): un alta que llega mientras la lista está pasando a privada no se aprende", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Regalos" });
      await s.addItem(at, s.carlos, list.id, { name: "Reloj de bolsillo" });
      const held = await holdHouseholdKey(at.id, "lists.history");
      const running: Array<Promise<Reply>> = [];
      try {
        // El cambio tiene la lista y espera para olvidar; el alta espera la lista.
        running.push(s.carlos.send("PATCH", s.L(at, `/lists/${list.id}`), { visibility: "PRIVATE" }));
        await waitForLockWaiters(1);
        running.push(s.carlos.send("POST", s.L(at, `/lists/${list.id}/items`), { name: "Anillo de compromiso" }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      expect((await Promise.all(running)).map((reply) => reply.status)).toEqual([200, 201]);
      expect(await s.history(at)).toEqual([]);
    });

    it("RF-LIS-20 CA4 (carrera): si la lista pasó a privada, o se borró, entre el alta y su anotación, no se anota", async () => {
      const at = await s.home();
      const ctx = await s.contextOf(at, s.carlos);
      const list = await s.newList(at, s.carlos, { name: "Regalos" });
      const usage = [{ name: "Anillo de compromiso", quantity: null, unit: null, aisle: { key: "frozen" } }];
      await s.share(at, s.carlos, list.id, "PRIVATE");
      await recordUsage(ctx, list.id, usage);
      await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${list.id}`)));
      await recordUsage(ctx, list.id, usage);
      expect(await s.history(at)).toEqual([]);
      // El control: la misma llamada con una del hogar sí anota.
      await recordUsage(ctx, at.shopping, usage);
      expect((await s.history(at)).map((row) => row.aisleKey)).toEqual(["frozen"]);
    });
  });
});
