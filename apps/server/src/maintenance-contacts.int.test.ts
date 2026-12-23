import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import type { ContactHistory, HistoryEntry, Intervention } from "@fogarr/module-maintenance/domain/types";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import type { McpPerson } from "@/core/testing/mcp";
import { day, startIssuesHarness, today, type IssuesHarness } from "./maintenance-issues.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Historial de un elemento y de un contacto contra PostgreSQL REAL (docs/spec/06-mantenimiento.md,
// RF-MAN-40, RF-MAN-43 y RF-MAN-44).

type History = { items: HistoryEntry[]; nextCursor: string | null };

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: historiales y contactos (PostgreSQL)", () => {
  let h: IssuesHarness;
  beforeAll(async () => {
    h = await startIssuesHarness("fogarr_man_contacts");
  });
  afterAll(() => h?.stop());

  const titleOf = (entry: HistoryEntry) => entry.intervention?.title ?? entry.issue?.title;
  const work = (person: McpPerson, body: Record<string, unknown>) => h.ok<Intervention>(person, "POST", h.M("/interventions"), { title: "Trabajo", ...body });
  /** Lee el historial entero, de `limit` en `limit`. */
  async function all(person: McpPerson, url: string, limit: number): Promise<HistoryEntry[]> {
    const items: HistoryEntry[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: History = await h.ok<History>(person, "GET", h.M(`${url}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`));
      expect(page.items.length).toBeLessThanOrEqual(limit);
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    return items;
  }
  /** Una incidencia abierta en otro momento: su día es el del alta. */
  async function openedAt(person: McpPerson, createdAt: string, body: Record<string, unknown>): Promise<string> {
    const { id } = await h.open(person, body);
    await integrationDb().updateTable("maintenance_issue").set({ createdAt: new Date(createdAt) }).where("id", "=", id).execute();
    return id;
  }

  it("RF-MAN-40: el historial de un elemento mezcla trabajos e incidencias por día, igual con cualquier tamaño de página", async () => {
    const { ana, asset, join } = await h.newHome();
    const assetId = asset.id;
    // 23:30 UTC del 9 de enero ya es día 10 en Madrid, que es la zona del hogar.
    await openedAt(ana, "2026-01-09T23:30:00Z", { title: "I-10 enero", assetId });
    await work(ana, { title: "T-9 enero", performedOn: "2026-01-09", assetId });
    await work(ana, { title: "T-10 enero", performedOn: "2026-01-10", assetId });
    await openedAt(ana, "2026-01-09T10:00:00Z", { title: "I-9 enero", assetId });
    for (let index = 0; index < 4; index += 1) {
      await work(ana, { title: `T-febrero ${index}`, performedOn: "2026-02-01", assetId });
      await openedAt(ana, `2026-02-01T0${index}:00:00Z`, { title: `I-febrero ${index}`, assetId });
    }
    await work(ana, { title: "De otro sitio" });
    const url = `/assets/${assetId}/history`;
    const expected = ["T-febrero 3", "T-febrero 2", "T-febrero 1", "T-febrero 0", "I-febrero 3", "I-febrero 2", "I-febrero 1", "I-febrero 0", "T-10 enero", "I-10 enero", "T-9 enero", "I-9 enero"];
    for (const limit of [1, 2, 3, 5, 100]) expect((await all(ana, url, limit)).map(titleOf), `de ${limit} en ${limit}`).toEqual(expected);
    const [first] = (await all(ana, url, 100)).slice(9);
    expect(first).toMatchObject({ type: "ISSUE", date: "2026-01-10", intervention: null });

    // El mismo instante en las dos tablas (resolver con su trabajo) no pierde ni repite ninguna.
    const same = new Date("2026-03-01T10:00:00Z");
    await integrationDb().updateTable("maintenance_intervention").set({ createdAt: same, performedOn: "2026-03-01" }).where("assetId", "=", assetId).execute();
    await integrationDb().updateTable("maintenance_issue").set({ createdAt: same }).where("assetId", "=", assetId).execute();
    for (const limit of [1, 5]) expect(new Set((await all(ana, url, limit)).map(titleOf)).size).toBe(12);

    // Borrar la última vista entre dos páginas no corta la lista.
    const page = await h.ok<History>(ana, "GET", h.M(`${url}?limit=3`));
    const last = page.items.at(-1)?.intervention?.id;
    await h.ok(ana, "DELETE", h.M(`/interventions/${last}`));
    expect((await h.ok<History>(ana, "GET", h.M(`${url}?limit=100&cursor=${encodeURIComponent(page.nextCursor ?? "")}`))).items).toHaveLength(9);
    for (const cursor of ["x", "2026-99-99~1~1~x", last]) expect(await h.ok(ana, "GET", h.M(`${url}?cursor=${cursor}`))).toEqual({ items: [], nextCursor: null });

    // Sin acceso a los importes, el historial de LIMITED no los lleva.
    const eva = await join("LIMITED");
    await work(ana, { title: "Cara", assetId, cost: { amountCents: 98765 } });
    expect(withoutGenerated(JSON.stringify(await all(eva, url, 100)))).not.toContain("98765");
  });

  /** Un contrato con ese contacto y dos recibos, escritos a mano: lo que cuenta aquí es la suma. */
  async function contractWith(homeId: string, propertyId: string, contactId: string, amounts: readonly number[]): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("maintenance_contract").values({ id, householdId: homeId, propertyId, kind: "SERVICE_CONTRACT", name: "Mantenimiento de la caldera", contactId }).execute();
    for (const amountCents of amounts) await integrationDb().insertInto("maintenance_contract_bill").values({ id: createId(), householdId: homeId, contractId: id, issuedOn: today(), amountCents }).execute();
    return id;
  }

  it("RF-MAN-44: el historial con un contacto trae sus trabajos, incidencias y contratos, y lo pagado según quién mira", async () => {
    const { ana, property, asset, homeId, join } = await h.newHome();
    const [carlos, eva] = [await join("MEMBER"), await join("LIMITED")];
    const [contactId, other] = [await h.contact(ana), await h.contact(ana, "Otra empresa")];
    const read = (person: McpPerson, id = contactId) => h.ok<ContactHistory>(person, "GET", h.M(`/contacts/${id}/history`));
    expect(await read(ana)).toEqual({ contact: { id: contactId, name: "Fontanería Ruiz", kinds: ["plumber"], phone: null, archived: false }, items: [], nextCursor: null, contracts: [], totalPaidCents: 0, currency: "EUR" });

    await work(ana, { title: "Revisión", contactId, assetId: asset.id, performedOn: day(-3), cost: { amountCents: 4000 } });
    await work(ana, { title: "Reparación", contactId, performedOn: day(-1), cost: { amountCents: 500, createExpense: false } });
    await work(ana, { title: "De otro", contactId: other, cost: { amountCents: 9 } });
    await h.open(ana, { contactId, title: "Avería" });
    await contractWith(homeId, property.id, contactId, [1000, 2000]);
    await contractWith(homeId, property.id, other, [7]);

    const seen = await read(carlos);
    expect(seen.items.map(titleOf)).toEqual(["Avería", "Reparación", "Revisión"]);
    expect(seen.items[2]).toMatchObject({ type: "INTERVENTION", date: day(-3), intervention: { assetName: "Caldera", costCents: 4000 } });
    expect(seen.totalPaidCents).toBe(7500);
    const limited = await read(eva);
    expect(limited).toMatchObject({ totalPaidCents: null, contracts: [] });
    expect(limited.items).toHaveLength(3);
    expect(withoutGenerated(JSON.stringify(limited))).not.toMatch(/4000|7500/);
    expect((await all(ana, `/contacts/${contactId}/history`, 1)).map(titleOf)).toEqual(["Avería", "Reparación", "Revisión"]);
  });

  it("RF-MAN-44 (contratos): salen los suyos, y solo los suyos", async () => {
    const { ana, property, homeId } = await h.newHome();
    const [contactId, other] = [await h.contact(ana), await h.contact(ana, "Otra empresa")];
    const id = await contractWith(homeId, property.id, contactId, []);
    await contractWith(homeId, property.id, other, []);
    expect((await h.ok<ContactHistory>(ana, "GET", h.M(`/contacts/${contactId}/history`))).contracts.map((contract) => contract.id)).toEqual([id]);
  });

  it("RF-MAN-43, RF-MAN-44 (e), RNF-NUC-01: un contacto de otro hogar responde 404, igual que uno que no existe", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    const theirs = await h.contact(other.ana);
    await work(other.ana, { contactId: theirs });
    const missing = await h.send(home.ana, "GET", h.M(`/contacts/${createId()}/history`));
    expect(missing.status).toBe(404);
    expect(await h.send(home.ana, "GET", h.M(`/contacts/${theirs}/history`))).toEqual(missing);
    expect((await h.send(home.ana, "GET", h.M(`/contacts/${theirs}/history`), undefined, other.homeId)).status).toBe(404);
  });

  it("RF-MAN-43 (d), RF-NUC-166: los usos de un contacto cuentan incidencias y contratos; borrarlo deja las fichas sin él y los totales iguales", async () => {
    const { ana, property, homeId, join } = await h.newHome();
    const contactId = await h.contact(ana);
    const issue = await h.open(ana, { contactId });
    const { id } = await work(ana, { contactId, cost: { amountCents: 300 } });
    const contractId = await contractWith(homeId, property.id, contactId, [100]);
    type Usages = { totalCount: number; groups: Array<{ items: Array<{ ref: { entityType: string; entityId: string } }> }> };
    const usages = await h.ok<Usages>(ana, "GET", `/contacts/${contactId}/usages`);
    expect(usages.totalCount).toBe(3);
    // LIMITED ve lo que puede ver, no el contrato.
    const seen = JSON.stringify(await h.ok<Usages>(await join("LIMITED"), "GET", `/contacts/${contactId}/usages`));
    expect([seen.includes(issue.id), seen.includes(id), seen.includes(contractId)]).toEqual([true, true, false]);
    // Archivado, los enlaces siguen.
    await h.ok(ana, "PATCH", `/contacts/${contactId}`, { archived: true });
    expect(await h.ok<ContactHistory>(ana, "GET", h.M(`/contacts/${contactId}/history`))).toMatchObject({ contact: { archived: true }, totalPaidCents: 400 });
    await h.ok(ana, "DELETE", `/contacts/${contactId}`);
    expect(await h.read(ana, issue.id)).toMatchObject({ contactId: null, contact: null });
    expect(await h.ok(ana, "GET", h.M(`/interventions/${id}`))).toMatchObject({ contactId: null, costCents: 300 });
    expect((await h.send(ana, "GET", h.M(`/contacts/${contactId}/history`))).status).toBe(404);
  });
});
