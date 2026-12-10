import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createId } from "@fogarr/core/lib/ids";
import type { ListSnapshot } from "@fogarr/module-lists/domain/types";
import type { OutboxEntry } from "@/core/db/tables";
import { applyWrites, confirmQueuedWrite, ITEM_PROCEDURES, pendingWritesFor } from "@/modules/lists/data/pending-writes";
import { DATABASE_URL, realServer } from "./support";

// Listas en la APLICACIÓN contra el SERVIDOR REAL compilado: la cola de escrituras, su envío
// por el cliente tipado con `Idempotency-Key`, el cambio optimista y su confirmación son el
// código de la aplicación (sin React Native); la «red» se corta en el `fetch` del cliente.
// Ana y Bea son miembros de un hogar `HOME`: cada una con su sesión web y su móvil emparejado.
jest.mock("expo-sqlite", () => ({}));

const server = realServer("lists");
type Phone = Awaited<ReturnType<typeof server.pairedPhone>>;

(DATABASE_URL ? describe : describe.skip)("Listas en la aplicación contra el servidor real", () => {
  let householdId = "";
  let ana: Phone;
  let bea: Phone;
  let anaWeb: { cookie: string };

  beforeAll(async () => {
    await server.start();
    anaWeb = await server.newWebUser("Ana");
    householdId = (await server.json<{ id: string }>(await server.web("POST", "/api/v1/households", { name: "Casa de Ana", type: "HOME" }, anaWeb.cookie), 201)).id;
    const invite = await server.json<{ token: string }>(
      await server.web("POST", `/api/v1/households/${householdId}/invites`, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, anaWeb.cookie),
      201,
    );
    const beaWeb = await server.newWebUser("Bea");
    await server.json(await server.web("POST", "/api/v1/invites/claim", { token: invite.token }, beaWeb.cookie), 200);
    ana = await server.pairedPhone(anaWeb);
    bea = await server.pairedPhone(beaWeb);
  });

  afterAll(async () => {
    await server.stop();
  });

  const newList = async (phone: Phone, name: string, visibility: "HOUSEHOLD" | "PRIVATE" = "HOUSEHOLD") =>
    phone.api.lists.lists.create({ householdId, name, type: "SHOPPING", visibility });
  const snapshotOf = (phone: Phone, listId: string) => phone.api.lists.lists.get({ householdId, listId }) as Promise<ListSnapshot>;
  const write = (listId: string, procedure: string, input: Record<string, unknown>) => ({ householdId, procedure, input: { householdId, listId, ...input } });

  it("RF-LIS-02 CA1 y CA3: la lista privada de Ana no aparece en el móvil de Bea, su detalle responde 404 y una escritura encolada contra ella se descarta", async () => {
    const shared = await newList(ana, "Compra de la semana");
    const secret = await newList(ana, "Regalo de Bea", "PRIVATE");
    await ana.api.lists.items.create({ householdId, listId: secret.id, name: "Bufanda" });

    const anaIndex = await ana.api.lists.lists.list({ householdId });
    expect(anaIndex.items.map((list) => list.id)).toEqual(expect.arrayContaining([shared.id, secret.id]));
    const beaIndex = await bea.api.lists.lists.list({ householdId });
    expect(beaIndex.items.map((list) => list.id)).toContain(shared.id);
    expect(beaIndex.items.map((list) => list.id)).not.toContain(secret.id);
    await expect(snapshotOf(bea, secret.id)).rejects.toMatchObject({ status: 404, code: "LIST_NOT_FOUND" });

    // Aunque el móvil de Bea conociera el id (p. ej. por una caché vieja), la cola no puede escribir en ella.
    const queue = server.phoneOutbox(bea.api);
    await queue.outbox.enqueue(write(secret.id, ITEM_PROCEDURES.create, { id: createId(), name: "Espía" }));
    expect(await queue.outbox.flush()).toMatchObject({ sent: 0, discarded: 1 });
    expect((await snapshotOf(ana, secret.id)).items.map((item) => item.name)).toEqual(["Bufanda"]);
  });

  it("RF-LIS-18 CA1 y CA6, RF-LIS-07 CA5: sin cobertura, añadir y marcar se ven al instante; al volver llega cada cambio UNA vez aunque se pierda una respuesta", async () => {
    const list = await newList(ana, "Súper");
    const leche = await ana.api.lists.items.create({ householdId, listId: list.id, name: "Leche" });
    const sent: Array<{ entry: OutboxEntry; result: unknown }> = [];
    const queue = server.phoneOutbox(bea.api, { onSent: (entry, result) => sent.push({ entry, result }) });
    let cached = await snapshotOf(bea, list.id);

    // En el supermercado sin cobertura.
    bea.network.online = false;
    const tomates = createId();
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.create, { id: tomates, name: "Tomates", quantity: "1", unit: "kg" }));
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.check, { itemId: tomates }));
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.check, { itemId: leche.item.id }));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 3 });
    const pending = pendingWritesFor(queue.outbox.snapshot().entries, householdId, list.id);
    const seen = applyWrites(cached, pending, { memberId: null, now: new Date().toISOString() });
    expect(seen.snapshot.items.map((item) => [item.name, item.isChecked])).toEqual([
      ["Leche", true],
      ["Tomates", true],
    ]);
    expect(seen.snapshot.items.find((item) => item.id === tomates)?.aisleKey).toBe("produce");
    expect([...seen.pendingItemIds].sort()).toEqual([leche.item.id, tomates].sort());
    // El servidor aún no sabe nada.
    expect((await snapshotOf(ana, list.id)).items).toHaveLength(1);

    // Vuelve la cobertura, pero la respuesta del alta se pierde DESPUÉS de procesarse.
    bea.network.online = true;
    bea.network.loseNext = 1;
    bea.network.replayed.length = 0;
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 3 });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 3, failed: 0, waiting: 0 });
    // La segunda vez, la misma clave: el servidor repite la respuesta en lugar de crear otro.
    expect(bea.network.replayed).toEqual([null, "true", null, null]);

    const server1 = await snapshotOf(ana, list.id);
    expect(server1.items.filter((item) => item.name === "Tomates")).toHaveLength(1);
    expect(server1.items.find((item) => item.id === tomates)).toMatchObject({ isChecked: true, quantity: "1", unit: "kg", aisleKey: "produce" });
    expect(server1.items.find((item) => item.id === leche.item.id)).toMatchObject({ isChecked: true });

    // Lo que confirma el servidor, aplicado a la instantánea guardada, deja lo mismo que hay allí.
    for (const { entry, result } of sent) cached = confirmQueuedWrite(cached, entry, result, { memberId: null, now: new Date().toISOString() }) ?? cached;
    expect(cached.items.map((item) => [item.id, item.isChecked, item.aisleKey])).toEqual(server1.items.map((item) => [item.id, item.isChecked, item.aisleKey]));
    expect(cached.revision).toBe(server1.revision);
  });

  it("RF-LIS-10 CA1, RF-LIS-09 CA1 y CA3, RF-LIS-18 CA3: conflictos con otro miembro mientras Bea estaba sin cobertura", async () => {
    const list = await newList(ana, "Fin de semana");
    const pan = (await ana.api.lists.items.create({ householdId, listId: list.id, name: "Pan" })).item;
    const huevos = (await ana.api.lists.items.create({ householdId, listId: list.id, name: "Huevos" })).item;
    const queso = (await ana.api.lists.items.create({ householdId, listId: list.id, name: "Queso" })).item;
    const queue = server.phoneOutbox(bea.api);

    bea.network.online = false;
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.check, { itemId: pan.id }));
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.update, { itemId: huevos.id, note: "camperos" }));
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.check, { itemId: queso.id }));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ waiting: 3 });

    // Mientras tanto, con conexión, Ana: marca el pan, cambia la cantidad de huevos y borra el queso.
    await ana.api.lists.items.check({ householdId, listId: list.id, itemId: pan.id });
    await ana.api.lists.items.update({ householdId, listId: list.id, itemId: huevos.id, quantity: "12" });
    await ana.api.lists.items.delete({ householdId, listId: list.id, itemId: queso.id });

    bea.network.online = true;
    // Marcar es intención: lo de Bea no cambia nada; el queso ya no existe (404: se descarta sin molestar).
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 2, discarded: 1, failed: 0 });
    const after = await snapshotOf(ana, list.id);
    const members = await ana.api.core.households.get({ householdId });
    expect(after.items.find((item) => item.id === pan.id)).toMatchObject({ isChecked: true, checkedByMemberId: members.member.id });
    // Campo a campo: la nota de Bea y la cantidad de Ana se conservan las dos.
    expect(after.items.find((item) => item.id === huevos.id)).toMatchObject({ note: "camperos", quantity: "12" });
    expect(after.items.find((item) => item.id === queso.id)).toBeUndefined();

    // Ana archiva la lista: lo que Bea añada sin cobertura queda «no se ha podido enviar» y deja de verse.
    bea.network.online = false;
    await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.create, { id: createId(), name: "Vino" }));
    await ana.api.lists.lists.archive({ householdId, listId: list.id });
    bea.network.online = true;
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ failed: 1 });
    const entries = queue.outbox.snapshot().entries;
    expect(entries).toEqual([expect.objectContaining({ status: "FAILED", lastErrorStatus: 409, lastErrorCode: "LIST_ARCHIVED" })]);
    expect(pendingWritesFor(entries, householdId, list.id)).toEqual([]);
  });

  it("RF-LIS-18 CA1, RF-NUC-162: con el SERVIDOR CAÍDO (el móvil tiene red) lo añadido espera en PENDING, se sigue viendo y llega una vez al volver", async () => {
    const list = await newList(ana, "Caída");
    const queue = server.phoneOutbox(bea.api);
    const cached = await snapshotOf(bea, list.id);
    await server.stop();

    const huevos = createId();
    const entry = await queue.outbox.enqueue(write(list.id, ITEM_PROCEDURES.create, { id: huevos, name: "Huevos" }));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, failed: 0, waiting: 1 });
    expect(queue.local.outbox.get(entry.id)).toMatchObject({ status: "PENDING", lastErrorCode: "NETWORK", lastErrorStatus: 0, attempts: 1 });
    const entries = queue.outbox.snapshot().entries;
    expect(applyWrites(cached, pendingWritesFor(entries, householdId, list.id), { memberId: null, now: new Date().toISOString() }).snapshot.items.map((item) => item.name)).toEqual(["Huevos"]);

    await server.start();
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 0, waiting: 0 });
    expect((await snapshotOf(ana, list.id)).items.filter((item) => item.id === huevos)).toHaveLength(1);
  });
});
