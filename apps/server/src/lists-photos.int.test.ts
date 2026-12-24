import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import type { ListItem } from "@fogarr/module-lists/domain/types";
import { tenantDb } from "@/core/db";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { onAttachmentDeleted } from "@/modules/lists/server/item-photos";
import { H, type Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Foto de un elemento (docs/spec/03-listas.md, RF-LIS-28; RF-NUC-71 y 167) contra PostgreSQL REAL y un
// disco REAL: quién la ve, cuándo se suelta y qué se rechaza.

describe.skipIf(!integrationDatabaseAvailable())("listas: foto de un elemento (PostgreSQL y disco)", () => {
  let s: ListsServer;
  let picture: Buffer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_photo");
    picture = await s.image();
  });
  // 30 subidas por minuto y usuario (RF-NUC-70).
  beforeEach(() => s.forgetRateLimits());
  afterAll(async () => {
    await s?.stop();
  });

  const file = (at: Home, id: string, rest = "") => H(at.id, `/attachments/${id}${rest}`);
  const listUrl = (at: Home, itemId: string) => H(at.id, `/attachments?refModule=lists&refType=listItem&refId=${itemId}`);

  /** Las cuatro formas de llegar a la foto, y si se ve: `[original, miniatura, por la entidad]`. */
  async function access(at: Home, user: Person, item: Pick<ListItem, "id">, photo: string): Promise<number[]> {
    const listed = await user.send("GET", listUrl(at, item.id));
    if (listed.status === 200) expect((listed.json["items"] as Array<{ id: string }>).map((each) => each.id)).toEqual([photo]);
    return [(await s.raw(user, "GET", file(at, photo, "/content"))).status, (await s.raw(user, "GET", file(at, photo, "/content?variant=thumb"))).status, listed.status];
  }
  const SEEN = [200, 200, 200];
  const HIDDEN = [404, 404, 404];

  /** Un elemento con foto en una lista de Carlos. */
  async function photographed(at: Home, visibility: "HOUSEHOLD" | "PRIVATE" = "HOUSEHOLD") {
    const list = await s.newList(at, s.carlos, { name: "Regalos", visibility });
    const item = await s.addItem(at, s.carlos, list.id, { name: "Bicicleta" });
    const photo = await s.upload(at.id, s.carlos, picture);
    expect((await s.editItem(at, s.carlos, item, { photoAttachmentId: photo })).photoAttachmentId).toBe(photo);
    return { list, item, photo };
  }
  const linksOf = async (photo: string) =>
    (await integrationDb().selectFrom("core_attachment_link").select(["refModule", "refType", "refId", "role"]).where("attachmentId", "=", photo).execute()).map((link) => `${link.refModule}.${link.refType}.${link.refId}.${link.role}`);
  const pointerOf = async (item: Pick<ListItem, "id">) => (await integrationDb().selectFrom("lists_item").select("photoAttachmentId").where("id", "=", item.id).executeTakeFirstOrThrow()).photoAttachmentId;
  const isDeleted = async (photo: string) => (await integrationDb().selectFrom("core_attachment").select("deletedAt").where("id", "=", photo).executeTakeFirstOrThrow()).deletedAt !== null;

  describe("quién la ve (CA3)", () => {
    it("RF-LIS-28 CA1, RF-NUC-71: la de una lista del hogar la ven todos, también LIMITED: original, miniatura y por la entidad; queda enlazada con el papel «photo»", async () => {
      const at = await s.home();
      const { item, photo, list } = await photographed(at);
      expect(await linksOf(photo)).toEqual([`lists.listItem.${item.id}.photo`]);
      for (const user of [s.ana, s.dani, s.carlos, s.mario, s.eva]) expect(await access(at, user, item, photo), user.name).toEqual(SEEN);
      expect((await s.raw(s.eva, "GET", file(at, photo, "/content"))).type).toBe("image/webp");
      expect((await s.snapshot(at, s.eva, list.id)).items[0]?.photoAttachmentId).toBe(photo);
      const stranger = await s.person("Olga");
      expect(await access(at, stranger, item, photo)).toEqual(HIDDEN);
    });

    it("RF-LIS-28 CA3, RF-NUC-71: la de una privada solo la ve su propietario; para MEMBER, LIMITED, ADMIN y OWNER no existe: ni descarga, ni miniatura, ni lista, ni borrado, con la misma respuesta que una inventada", async () => {
      const at = await s.home();
      const { item, photo } = await photographed(at, "PRIVATE");
      expect(await access(at, s.carlos, item, photo)).toEqual(SEEN);
      for (const user of [s.ana, s.dani, s.mario, s.eva]) {
        expect(await access(at, user, item, photo), user.name).toEqual(HIDDEN);
        const [hidden, missing] = [await user.send("DELETE", file(at, photo)), await user.send("DELETE", file(at, createId()))];
        expect([hidden.status, hidden.text], user.name).toEqual([404, missing.text]);
        const [entity, unknown] = [await user.send("GET", listUrl(at, item.id)), await user.send("GET", listUrl(at, createId()))];
        expect(entity.text).toBe(unknown.text);
        const content = [await s.raw(user, "GET", file(at, photo, "/content")), await s.raw(user, "GET", file(at, createId(), "/content"))];
        expect(content[0]?.bytes.toString()).toBe(content[1]?.bytes.toString());
      }
      expect(await isDeleted(photo)).toBe(false);
      expect(await access(at, s.carlos, item, photo)).toEqual(SEEN);
    });

    it("RF-LIS-28 CA3: al pasar la lista a privada los demás dejan de verla en el acto, y al volver al hogar la recuperan", async () => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      const others = [s.ana, s.dani, s.mario, s.eva];
      for (const user of others) expect(await access(at, user, item, photo)).toEqual(SEEN);
      await s.share(at, s.carlos, list.id, "PRIVATE");
      for (const user of others) expect(await access(at, user, item, photo), user.name).toEqual(HIDDEN);
      expect((await s.dani.send("DELETE", file(at, photo))).status).toBe(404);
      expect(await access(at, s.carlos, item, photo)).toEqual(SEEN);
      await s.share(at, s.carlos, list.id, "HOUSEHOLD");
      for (const user of others) expect(await access(at, user, item, photo), user.name).toEqual(SEEN);
    });

    it("RF-LIS-28 CA3: si un ADMIN se queda la lista, la foto deja de verla también quien la subió", async () => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      await s.share(at, s.dani, list.id, "PRIVATE");
      expect(await access(at, s.carlos, item, photo)).toEqual(HIDDEN);
      expect(await access(at, s.dani, item, photo)).toEqual(SEEN);
      // Tampoco puede borrarla: ni la tocaría ni sabría si sigue ahí.
      expect((await s.carlos.send("DELETE", file(at, photo))).status).toBe(404);
      expect([await isDeleted(photo), await pointerOf(item)]).toEqual([false, photo]);
      await s.ok(s.dani.send("DELETE", file(at, photo)));
    });

    it("RF-LIS-28 CA2: la foto que usan dos elementos sigue viva al borrar uno de ellos", async () => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      const other = await s.addItem(at, s.carlos, at.shopping, { name: "Bicicleta de repuesto" });
      await s.editItem(at, s.carlos, other, { photoAttachmentId: photo });
      await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${list.id}/items/${item.id}`)));
      expect([await isDeleted(photo), await pointerOf(other)]).toEqual([false, photo]);
      expect(await access(at, s.mario, other, photo)).toEqual(SEEN);
    });

    it("RF-LIS-28 CA3, RF-NUC-71: con el módulo desactivado no la ve nadie; una foto enlazada a dos elementos la ve quien ve alguno", async () => {
      const at = await s.home();
      const { item, photo } = await photographed(at, "PRIVATE");
      const shared = await s.addItem(at, s.carlos, at.shopping, { name: "Bicicleta" });
      await s.editItem(at, s.carlos, shared, { photoAttachmentId: photo });
      expect(await access(at, s.mario, shared, photo)).toEqual(SEEN);
      expect((await s.mario.send("GET", listUrl(at, item.id))).status).toBe(404);
      await s.ok(s.ana.send("PUT", H(at.id, "/modules/lists"), { enabled: false }));
      for (const user of [s.ana, s.carlos]) expect(await access(at, user, shared, photo)).toEqual(HIDDEN);
      // Quien administra tampoco puede borrarla: sin el módulo no se sabe si la vería.
      expect((await s.dani.send("DELETE", file(at, photo))).status).toBe(404);
    });

    it("RF-LIS-28 CA3, RF-NUC-167: un elemento no admite documentos del archivador (422 NOT_ATTACHABLE), ni para su propietario", async () => {
      const at = await s.home();
      for (const visibility of ["HOUSEHOLD", "PRIVATE"] as const) {
        const { item } = await photographed(at, visibility);
        for (const entityId of [item.id, createId()]) {
          const reply = await s.carlos.send("POST", H(at.id, "/documents"), { title: "Factura de la bici", kind: "other", subject: { moduleId: "lists", entityType: "listItem", entityId } });
          expect([reply.status, reply.json["data"]]).toEqual([422, expect.objectContaining({ reason: "NOT_ATTACHABLE" })]);
        }
      }
      expect(await integrationDb().selectFrom("core_document").select("id").where("householdId", "=", at.id).execute()).toEqual([]);
    });
  });

  describe("cuándo se suelta (CA2)", () => {
    it("RF-LIS-28 CA2: al borrar el elemento, vaciar marcados, cambiarla, quitarla o borrar la lista se quita el enlace y, si nada más la usa, queda borrada", async () => {
      const at = await s.home();
      const cases: Record<string, (made: Awaited<ReturnType<typeof photographed>>) => Promise<unknown>> = {
        "borrar el elemento": ({ list, item }) => s.ok(s.mario.send("DELETE", s.L(at, `/lists/${list.id}/items/${item.id}`))),
        "vaciar marcados": async ({ list, item }) => {
          await s.check(at, s.eva, item);
          expect(await s.ok(s.mario.send("POST", s.L(at, `/lists/${list.id}/clear-checked`)))).toMatchObject({ cleared: 1 });
        },
        "cambiarla": async ({ item }) => {
          const next = await s.upload(at.id, s.mario, picture);
          expect((await s.editItem(at, s.mario, item, { photoAttachmentId: next })).photoAttachmentId).toBe(next);
          expect(await linksOf(next)).toEqual([`lists.listItem.${item.id}.photo`]);
          expect((await s.raw(s.eva, "GET", file(at, next, "/content"))).status).toBe(200);
        },
        "quitarla": async ({ item }) => expect((await s.editItem(at, s.mario, item, { photoAttachmentId: null })).photoAttachmentId).toBeNull(),
        "borrar la lista": ({ list }) => s.ok(s.dani.send("DELETE", s.L(at, `/lists/${list.id}`))),
      };
      for (const [way, run] of Object.entries(cases)) {
        const made = await photographed(at);
        await run(made);
        expect(await linksOf(made.photo), way).toEqual([]);
        // Sin enlaces, ya no la ve cualquiera del hogar.
        expect((await s.raw(s.eva, "GET", file(at, made.photo, "/content"))).status, way).toBe(404);
        expect(await isDeleted(made.photo), way).toBe(true);
      }
    });

    it.each(["borrar el elemento", "vaciar marcados", "quitarla", "borrar la lista"])("RF-LIS-28 CA3: la foto de una lista privada sigue sin existir para el ADMIN y el OWNER después de %s", async (way) => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      // Conocen su identificador de cuando la lista era del hogar.
      await s.share(at, s.carlos, list.id, "PRIVATE");
      if (way === "borrar el elemento") await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${list.id}/items/${item.id}`)));
      if (way === "quitarla") await s.editItem(at, s.carlos, item, { photoAttachmentId: null });
      if (way === "borrar la lista") await s.ok(s.carlos.send("DELETE", s.L(at, `/lists/${list.id}`)));
      if (way === "vaciar marcados") {
        await s.check(at, s.carlos, item);
        await s.ok(s.carlos.send("POST", s.L(at, `/lists/${list.id}/clear-checked`)));
      }
      for (const user of [s.mario, s.dani, s.ana]) expect(await access(at, user, item, photo), user.name).toEqual(HIDDEN);
    });

    it("RF-LIS-28 CA2: editar otra cosa, marcar o reenviar la misma foto no la suelta ni duplica el enlace", async () => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      const { revision } = await s.snapshot(at, s.carlos, list.id);
      await s.editItem(at, s.mario, item, { photoAttachmentId: photo });
      expect((await s.snapshot(at, s.carlos, list.id)).revision).toBe(revision);
      expect((await s.editItem(at, s.mario, item, { name: "Bicicleta roja" })).photoAttachmentId).toBe(photo);
      await s.check(at, s.eva, item);
      expect(await linksOf(photo)).toEqual([`lists.listItem.${item.id}.photo`]);
    });

    const deliver = (at: Home, attachmentId: string) =>
      onAttachmentDeleted({
        id: `entrega-${createId()}`, event: "core.attachment.deleted", householdId: at.id, payload: { attachmentId, refs: [] },
        actor: { kind: "user", memberId: null }, occurredAt: new Date(), db: tenantDb(integrationDb(), at.id), now: new Date(),
      });

    it("RF-LIS-28 (apartado 9.2): borrar el adjunto en el núcleo quita la foto del elemento y sube la revisión; el evento tiene a Listas de suscriptor y repetir la entrega, o entregarla sin que se haya borrado, no cambia nada", async () => {
      const at = await s.home();
      const { list, item, photo } = await photographed(at);
      const other = await photographed(at, "PRIVATE");
      const { revision } = await s.snapshot(at, s.carlos, list.id);
      await deliver(at, photo);
      expect(await pointerOf(item)).toBe(photo);

      await s.ok(s.dani.send("DELETE", file(at, photo)));
      const outbox = await integrationDb().selectFrom("core_event_outbox").select(["event", "consumer"]).where("householdId", "=", at.id).where("event", "=", "core.attachment.deleted").execute();
      expect(outbox.map((row) => row.consumer)).toContain("lists");
      await deliver(at, photo);
      await deliver(at, photo);
      const after = await s.snapshot(at, s.eva, list.id);
      expect([after.revision, after.items[0]?.photoAttachmentId]).toEqual([revision + 1, null]);
      expect(await pointerOf(other.item)).toBe(other.photo);
    });

    it("RF-LIS-28 (apartado 9.2): la foto borrada con el módulo desactivado se suelta al reactivarlo, también en una lista privada, y solo esa", async () => {
      const at = await s.home();
      const [shared, own, kept] = [await photographed(at), await photographed(at, "PRIVATE"), await photographed(at)];
      const toggle = (enabled: boolean) => s.ok(s.ana.send("PUT", H(at.id, "/modules/lists"), { enabled }));
      await toggle(false);
      for (const { photo } of [shared, own]) await s.ok(s.carlos.send("DELETE", file(at, photo)));
      expect(await pointerOf(shared.item)).toBe(shared.photo);
      await toggle(true);
      expect([await pointerOf(shared.item), await pointerOf(own.item), await pointerOf(kept.item)]).toEqual([null, null, kept.photo]);
      expect((await s.snapshot(at, s.carlos, kept.list.id)).revision).toBe(2);
    });
  });

  describe("qué se admite (CA1)", () => {
    it("RF-LIS-28 CA1: un PDF, una de otro hogar, una que no se ve o que no existe dan el mismo 422 INVALID_PHOTO, y el elemento se queda como estaba", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const { list, item, photo } = await photographed(at);
      const secret = await photographed(at, "PRIVATE");
      const removed = await s.upload(at.id, s.mario, picture);
      await s.ok(s.mario.send("DELETE", file(at, removed)));
      const invalid: Array<[string, Person, string]> = [
        ["PDF", s.mario, await s.upload(at.id, s.mario, s.pdf)],
        ["de otro hogar", s.mario, await s.upload(elsewhere.id, s.mario, picture)],
        ["sin enlazar, de otra persona", s.mario, await s.upload(at.id, s.dani, picture)],
        ["de una lista privada, para un MEMBER", s.mario, secret.photo],
        ["de una lista privada, para el ADMIN", s.dani, secret.photo],
        ["de una lista privada, para el OWNER", s.ana, secret.photo],
        ["borrada", s.mario, removed],
        ["inexistente", s.mario, createId()],
      ];
      const texts = new Set<string>();
      for (const [what, user, photoAttachmentId] of invalid) {
        const reply = await user.send("PATCH", s.L(at, `/lists/${list.id}/items/${item.id}`), { photoAttachmentId, name: "No se guarda" });
        expect([reply.status, reply.code], what).toEqual([422, "INVALID_PHOTO"]);
        texts.add(reply.text);
      }
      expect(texts.size).toBe(1);
      expect((await s.snapshot(at, s.carlos, list.id)).items).toMatchObject([{ name: "Bicicleta", photoAttachmentId: photo }]);
      expect(await linksOf(photo)).toEqual([`lists.listItem.${item.id}.photo`]);
      expect(await linksOf(secret.photo)).toEqual([`lists.listItem.${secret.item.id}.photo`]);
    });

    it("RF-LIS-28 CA1: vale en cualquier tipo de lista; ponerla es editar (LIMITED, 403), y en una privada ajena o archivada no se puede", async () => {
      const at = await s.home();
      for (const type of ["SHOPPING", "TODO", "PACKING", "WISHLIST", "GENERIC"]) {
        const list = await s.newList(at, s.carlos, { name: type, type });
        const photo = await s.upload(at.id, s.carlos, picture);
        expect((await s.editItem(at, s.carlos, await s.addItem(at, s.carlos, list.id, { name: "Algo" }), { photoAttachmentId: photo })).photoAttachmentId, type).toBe(photo);
      }
      const { list, item } = await photographed(at);
      const secret = await photographed(at, "PRIVATE");
      const attempt = async (user: Person, target: ListItem) => {
        const photoAttachmentId = await s.upload(at.id, user, picture);
        const reply = await user.send("PATCH", s.L(at, `/lists/${target.listId}/items/${target.id}`), { photoAttachmentId });
        expect(await linksOf(photoAttachmentId)).toEqual([]);
        return [reply.status, reply.code];
      };
      expect(await attempt(s.eva, item)).toEqual([403, "FORBIDDEN"]);
      for (const user of [s.ana, s.dani, s.mario]) expect(await attempt(user, secret.item)).toEqual([404, "LIST_NOT_FOUND"]);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${list.id}/archive`)));
      expect(await attempt(s.carlos, item)).toEqual([409, "LIST_ARCHIVED"]);
    });
  });
});
