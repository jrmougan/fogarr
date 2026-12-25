import sharp from "sharp";
import { expect } from "vitest";
import type { Page } from "@fogarr/core/contract";
import type { Aisle, ItemResult, List, ListItem, ListSection, ListSnapshot, Suggestion, SuggestionListInput } from "@fogarr/module-lists/domain/types";
import { tenantDb } from "@/core/db";
import { subscribersOf } from "@/core/events";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { integrationDb } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { H, startHouseholdServer, type Person, type Reply } from "./household.harness";

// Personas, hogares y atajos de las pruebas de «Comprar mejor» (docs/spec/03-listas.md, RF-LIS-20, 24,
// 25, 27 y 28), sobre el arranque real de `household.harness.ts`.

/** Ana (OWNER), Dani (ADMIN), Carlos y Mario (MEMBER) y Eva (LIMITED). */
export interface Home {
  id: string;
  ana: string;
  dani: string;
  carlos: string;
  mario: string;
  eva: string;
  /** «Compra», la del hogar con la que nace (RF-LIS-06). */
  shopping: string;
}

export async function startListsServer(prefix: string, extraEnv: Record<string, string> = {}) {
  const h = await startHouseholdServer(prefix, extraEnv);
  const [ana, dani, carlos, mario, eva] = [await h.person("Ana"), await h.person("Dani"), await h.person("Carlos"), await h.person("Mario"), await h.person("Eva")];

  async function home(name = "Casa"): Promise<Home> {
    const id = await h.household(ana, name);
    const owner = await h.memberOf(id, ana);
    const born = await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    return {
      id,
      ana: String(owner?.id),
      dani: await h.join(id, dani, "ADMIN"),
      carlos: await h.join(id, carlos, "MEMBER"),
      mario: await h.join(id, mario, "MEMBER"),
      eva: await h.join(id, eva, "LIMITED"),
      shopping: born.id,
    };
  }

  /** Contexto de hogar, como el que recibe un servicio; con `now`, a la hora que diga la prueba. */
  const contextOf = async (at: Home, user: Person, now = new Date()): Promise<HouseholdContext> =>
    (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, at.id, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;

  const L = (at: Home, rest = "") => H(at.id, `/lists${rest}`);

  async function ok<T = Record<string, unknown>>(reply: Promise<Reply>): Promise<T> {
    const result = await reply;
    expect(result.status, result.text).toBeLessThan(300);
    return result.json as T;
  }

  const newList = (at: Home, user: Person, body: Record<string, unknown>) => ok<List>(user.send("POST", L(at, "/lists"), body));
  const addItem = async (at: Home, user: Person, listId: string, body: Record<string, unknown>): Promise<ListItem> => (await ok<ItemResult>(user.send("POST", L(at, `/lists/${listId}/items`), body))).item;
  const editItem = async (at: Home, user: Person, item: Pick<ListItem, "id" | "listId">, body: Record<string, unknown>): Promise<ListItem> =>
    (await ok<ItemResult>(user.send("PATCH", L(at, `/lists/${item.listId}/items/${item.id}`), body))).item;
  const check = (at: Home, user: Person, item: Pick<ListItem, "id" | "listId">) => ok(user.send("POST", L(at, `/lists/${item.listId}/items/${item.id}/check`)));
  const addSection = async (at: Home, user: Person, listId: string, body: Record<string, unknown>): Promise<ListSection> => (await ok<{ section: ListSection }>(user.send("POST", L(at, `/lists/${listId}/sections`), body))).section;
  const snapshot = (at: Home, user: Person, listId: string) => ok<ListSnapshot>(user.send("GET", L(at, `/lists/${listId}`)));
  const share = (at: Home, user: Person, listId: string, visibility: "HOUSEHOLD" | "PRIVATE") => ok(user.send("PATCH", L(at, `/lists/${listId}`), { visibility, sharedWithMemberIds: [] }));

  /** Con quién se comparte: `RESTRICTED` con esos miembros. */
  const restrict = (at: Home, user: Person, listId: string, sharedWithMemberIds: string[]) => ok<List>(user.send("PATCH", L(at, `/lists/${listId}`), { visibility: "RESTRICTED", sharedWithMemberIds }));
  const setMembers = (at: Home, user: Person, listId: string, memberIds: string[]) => user.send("PUT", L(at, `/lists/${listId}/members`), { memberIds });

  /** Entrega a Listas los eventos que esperan en ese hogar, como haría la cola, que aquí está parada. */
  async function deliver(at: Pick<Home, "id">, options: { times?: number } = {}): Promise<number> {
    const rows = await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", at.id).where("consumer", "=", "lists").returningAll().execute();
    for (const row of rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
      const subscriber = subscribersOf(registry.manifests).find((candidate) => candidate.event === row.event && candidate.consumer === "lists");
      const handler = await subscriber?.handler();
      for (let time = 0; time < (options.times ?? 1); time += 1) {
        await handler?.({ id: row.id, event: row.event, householdId: at.id, payload: row.payload, actor: { kind: row.actorKind as "user", memberId: row.actorMemberId }, occurredAt: row.occurredAt, db: tenantDb(integrationDb(), at.id), now: new Date() });
      }
    }
    return rows.length;
  }

  const suggestionsReply = (at: Home, user: Person, query: SuggestionListInput = {}) =>
    user.send("GET", L(at, `/suggestions?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])).toString()}`));
  const suggestions = async (at: Home, user: Person, query: SuggestionListInput = {}): Promise<Suggestion[]> => (await ok<Page<Suggestion>>(suggestionsReply(at, user, query))).items;
  const suggested = async (at: Home, user: Person, query: SuggestionListInput = {}): Promise<string[]> => (await suggestions(at, user, query)).map((item) => item.name);
  const aisles = async (at: Home, user: Person): Promise<Aisle[]> => (await ok<Page<Aisle>>(user.send("GET", L(at, "/aisles")))).items;
  /** El historial del hogar, tal como está guardado. */
  const history = (at: Home) => integrationDb().selectFrom("lists_item_history").selectAll().where("householdId", "=", at.id).orderBy("type").orderBy("normalizedName").execute();

  /** Una petición sin cuerpo o con un fichero, con la respuesta en bytes. */
  async function raw(user: Person, method: string, url: string, form?: FormData): Promise<{ status: number; type: string | null; bytes: Buffer }> {
    const response = await h.app.request(url, { method, headers: { origin: "https://fogarr.test", cookie: user.cookie }, ...(form ? { body: form } : {}) });
    return { status: response.status, type: response.headers.get("content-type"), bytes: Buffer.from(await response.arrayBuffer()) };
  }
  async function upload(householdId: string, user: Person, data: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(data)], "foto.jpg"));
    const reply = await raw(user, "POST", H(householdId, "/attachments"), form);
    expect(reply.status, reply.bytes.toString()).toBe(201);
    return String((JSON.parse(reply.bytes.toString()) as { id: string }).id);
  }
  const image = () => sharp({ create: { width: 60, height: 40, channels: 3, background: "#3366cc" } }).jpeg().toBuffer();
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

  return {
    ...h, ana, dani, carlos, mario, eva, home, contextOf, L, ok, newList, addItem, editItem, check, addSection, snapshot, share, restrict, setMembers, deliver,
    suggestionsReply, suggestions, suggested, aisles, history, raw, upload, image, pdf,
  };
}
export type ListsServer = Awaited<ReturnType<typeof startListsServer>>;
