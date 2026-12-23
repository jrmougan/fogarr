import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SearchQueryOutput } from "@fogarr/core/contract";
import { buildPermissionIndex, evaluatePermission, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses, systemCategoryId } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { withoutGenerated } from "@/core/testing/generated";

// `providers.search` de los módulos instalados (RF-NUC-120 a RF-NUC-122, RF-GAS-62, RF-LIS-30,
// RF-MAN-51, RF-MAS-123 y 05-vehiculos.md, 8.5) contra PostgreSQL REAL y por la API. Lo que hace el
// núcleo con un proveedor que falla o devuelve de más se prueba en `search.int.test.ts`.

const ORIGIN = "https://fogarr.test";
const MODULES = registry.descriptors.map((descriptor) => descriptor.id);
/** Importe de todo lo sembrado que lo admite: no puede salir en ningún resultado. */
const AMOUNT = 987_654;

const db = integrationDb;
const row = (home: McpPerson) => ({ id: createId(), householdId: home.householdId });

async function addExpense(home: McpPerson, description: string, options: { date?: string; lines?: string[] } = {}): Promise<string> {
  const base = row(home);
  await db()
    .transaction()
    .execute(async (trx) => {
      await trx
        .insertInto("expenses_expense")
        .values({ ...base, description, descriptionSearch: normalizeText(description), amountCents: AMOUNT, currency: "EUR", date: options.date ?? "2030-01-05", categoryId: systemCategoryId("food"), paidByMemberId: home.memberId, splitStrategy: "EQUAL" })
        .execute();
      await trx.insertInto("expenses_split").values({ ...row(home), expenseId: base.id, memberId: home.memberId, amountCents: AMOUNT }).execute();
      for (const [position, line] of (options.lines ?? []).entries()) {
        await trx.insertInto("expenses_receipt_line_item").values({ ...row(home), expenseId: base.id, position, description: line, unitPriceCents: AMOUNT, totalCents: AMOUNT }).execute();
      }
    });
  return base.id;
}
async function addList(home: McpPerson, name: string, extra: { ownerMemberId?: string; archivedAt?: Date } = {}): Promise<string> {
  const base = row(home);
  await seedReplicated([home.householdId], (trx) =>
    trx.insertInto("lists_list").values({ ...base, name, visibility: extra.ownerMemberId ? "PRIVATE" : "HOUSEHOLD", ownerMemberId: extra.ownerMemberId ?? null, archivedAt: extra.archivedAt ?? null }).execute(),
  );
  return base.id;
}
async function addItem(home: McpPerson, listId: string, name: string, isChecked = false): Promise<string> {
  const base = row(home);
  await seedReplicated([home.householdId], (trx) => trx.insertInto("lists_item").values({ ...base, listId, name, isChecked, estimatedPriceCents: AMOUNT }).execute());
  return base.id;
}
async function addProperty(home: McpPerson, archivedAt: Date | null = null): Promise<string> {
  const base = row(home);
  await db().insertInto("maintenance_property").values({ ...base, name: "Piso", archivedAt }).execute();
  return base.id;
}
async function addAsset(home: McpPerson, propertyId: string, name: string, extra: { brand?: string; model?: string; serialNumber?: string; retiredOn?: string } = {}): Promise<string> {
  const base = row(home);
  const { brand = null, model = null, serialNumber = null, retiredOn = null } = extra;
  await db()
    .insertInto("maintenance_asset")
    .values({ ...base, propertyId, name, brand, model, serialNumber, purchasePriceCents: AMOUNT, status: retiredOn ? "RETIRED" : "IN_USE", retiredOn, searchText: normalizeText([name, brand, model, serialNumber].filter(Boolean).join(" ")) })
    .execute();
  return base.id;
}
async function addContract(home: McpPerson, propertyId: string, name: string, extra: { contractNumber?: string; contactId?: string; endedOn?: string } = {}): Promise<string> {
  const base = row(home);
  await db()
    .insertInto("maintenance_contract")
    .values({ ...base, propertyId, kind: "SERVICE_CONTRACT", name, contractNumber: extra.contractNumber ?? null, contactId: extra.contactId ?? null, amountCents: AMOUNT, status: extra.endedOn ? "ENDED" : "ACTIVE", endedOn: extra.endedOn ?? null })
    .execute();
  return base.id;
}
async function addIssue(home: McpPerson, propertyId: string, title: string, resolvedOn: string | null = null): Promise<string> {
  const base = row(home);
  await db().insertInto("maintenance_issue").values({ ...base, propertyId, title, estimatedCostCents: AMOUNT, status: resolvedOn ? "RESOLVED" : "OPEN", resolvedOn }).execute();
  return base.id;
}
async function addPet(home: McpPerson, name: string, extra: { microchipNumber?: string; deceased?: boolean } = {}): Promise<string> {
  const base = row(home);
  await db()
    .insertInto("pets_pet")
    .values({ ...base, name, speciesKey: "dog", breed: "Mestizo", microchipNumber: extra.microchipNumber ?? null, ...(extra.deceased ? { status: "DECEASED" as const, archivedAt: new Date() } : {}) })
    .execute();
  return base.id;
}
async function addVehicle(home: McpPerson, name: string, extra: { plate?: string; make?: string; model?: string; archivedAt?: Date } = {}): Promise<string> {
  const base = row(home);
  await db().insertInto("vehicles_vehicle").values({ ...base, name, type: "CAR", purchasePriceCents: AMOUNT, ...extra }).execute();
  return base.id;
}
async function addServiceRecord(home: McpPerson, vehicleId: string, title: string): Promise<string> {
  const base = row(home);
  await db().insertInto("vehicles_service_record").values({ ...base, vehicleId, title, serviceDate: "2030-01-05", amountCents: AMOUNT }).execute();
  return base.id;
}

/** Siembra UNA entidad con `word` en su texto y devuelve la ruta esperada, relativa al hogar. */
type Case = (home: McpPerson, word: string) => Promise<string>;
const CASES: Record<string, Case> = {
  "expenses.expense": async (home, word) => `/expenses/${await addExpense(home, `Compra ${word}`)}`,
  "lists.list": async (home, word) => `/lists/${await addList(home, `Lista ${word}`)}`,
  // Un elemento no tiene pantalla propia: lleva a su lista.
  "lists.listItem": async (home, word) => {
    const listId = await addList(home, "Compra");
    await addItem(home, listId, `Leche ${word}`);
    return `/lists/${listId}`;
  },
  "maintenance.asset": async (home, word) => `/maintenance/assets/${await addAsset(home, await addProperty(home), `Caldera ${word}`)}`,
  "maintenance.contract": async (home, word) => `/maintenance/contracts/${await addContract(home, await addProperty(home), `Luz ${word}`)}`,
  "maintenance.issue": async (home, word) => `/maintenance/issues/${await addIssue(home, await addProperty(home), `Gotera ${word}`)}`,
  "pets.pet": async (home, word) => `/pets/${await addPet(home, `Toby ${word}`)}`,
  "vehicles.vehicle": async (home, word) => `/vehicles/${await addVehicle(home, `Coche ${word}`)}`,
  "vehicles.serviceRecord": async (home, word) => {
    const vehicleId = await addVehicle(home, "Coche");
    return `/vehicles/${vehicleId}/service-records/${await addServiceRecord(home, vehicleId, `Aceite ${word}`)}`;
  },
};

let wordCount = 0;
/** Una palabra que no está en ningún otro texto. */
const uniqueWord = () => `zorro${String.fromCharCode(97 + Math.floor(wordCount / 26), 97 + (wordCount++ % 26))}`;

describe.skipIf(!integrationDatabaseAvailable())("búsqueda del hogar: los módulos (PostgreSQL)", () => {
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-search-modules-"));
  const people = createMcpHarness(() => app);

  beforeAll(async () => {
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: process.env["DATABASE_URL"], FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: db() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Busca y comprueba, de paso, que ninguna fuente falla y que no sale ningún importe. */
  async function search(person: McpPerson, q: string): Promise<SearchQueryOutput["groups"]> {
    const response = await app.request(`/api/v1/households/${person.householdId}/search?${new URLSearchParams({ q })}`, { headers: { authorization: `Bearer ${person.key}`, origin: ORIGIN } });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(withoutGenerated(body)).not.toMatch(/9[.,]?876[.,]?54|Cents/);
    const output = JSON.parse(body) as SearchQueryOutput;
    expect(output.errors).toEqual([]);
    return output.groups;
  }
  const titles = async (person: McpPerson, q: string) => (await search(person, q)).flatMap((group) => group.items.map((item) => item.title));
  const home = (modules: readonly string[] = MODULES) => people.household({ modules });

  it("RF-NUC-122 (cobertura): todo tipo que un módulo busca tiene aquí su caso", async () => {
    const searched: string[] = [];
    for (const { descriptor, providers } of registry.manifests) {
      const provider = await providers?.search?.();
      searched.push(...descriptor.entities.filter((entity) => provider?.entities[entity.type] === "searched").map((entity) => `${descriptor.id}.${entity.type}`));
    }
    expect(Object.keys(CASES).sort()).toEqual(searched.sort());
  });

  it.each(Object.keys(CASES))("RF-NUC-122 (%s): lo encuentra quien puede verlo, con su ruta; ni otro hogar, ni sin acceso al módulo, ni con él desactivado, ni sin su permiso de lectura", async (key) => {
    const [moduleId, entityType] = key.split(".") as [ModuleId, string];
    const ana = await home();
    const eva = await home();
    const word = uniqueWord();
    const href = await CASES[key]?.(ana, word);

    const groups = await search(ana, word);
    expect(groups).toMatchObject([{ id: moduleId, hasMore: false, items: [{ ref: { moduleId, entityType }, href: `/h/${ana.householdId}${href}` }] }]);
    expect(groups[0]?.items).toHaveLength(1);
    expect(groups[0]?.items[0]?.title).toContain(word);

    expect(await search(eva, word)).toEqual([]);

    const none = await people.join(ana.householdId, "MEMBER", "Sin acceso");
    await db().insertInto("core_member_module_access").values({ householdId: ana.householdId, memberId: none.memberId, moduleId, access: "NONE" }).execute();
    expect(await search(none, word)).toEqual([]);

    // Quién puede sale del descriptor, no de esta prueba.
    const readPermission = registry.descriptors.find(({ id }) => id === moduleId)?.entities.find(({ type }) => type === entityType)?.readPermission;
    const subject = { role: "LIMITED" as const, householdStatus: "ACTIVE" as const, enabledModules: new Set(MODULES) };
    const allowed = readPermission === undefined || evaluatePermission(buildPermissionIndex(registry.descriptors), subject, readPermission);
    const limited = await people.join(ana.householdId, "LIMITED", "Limitado");
    expect(await search(limited, word)).toHaveLength(allowed ? 1 : 0);

    await people.setModule(ana.householdId, moduleId, false);
    expect(await search(ana, word)).toEqual([]);
  });

  it("RF-GAS-62: por la descripción o por una línea del ticket sale el gasto, una sola vez, con su categoría; primero los que empiezan por lo buscado y, entre ellos, los más recientes", async () => {
    const ana = await home();
    await addExpense(ana, "Mercadona", { lines: ["Plátano de Canarias", "Plátano macho", "Jamón"] });
    await addExpense(ana, "Plátanos viejos", { date: "2029-01-01" });
    await addExpense(ana, "Plátanos nuevos", { date: "2029-06-01" });
    await addExpense(ana, "Tarta de plátano", { date: "2030-06-01" });
    expect(await titles(ana, "PLATANO")).toEqual(["Plátanos nuevos", "Plátanos viejos", "Tarta de plátano", "Mercadona"]);
    // Cada palabra en un sitio: la tienda en la descripción y el producto en el ticket.
    const groups = await search(ana, "jamon mercadona");
    expect(groups[0]?.items).toMatchObject([{ title: "Mercadona", subtitle: "Comida" }]);
    expect(await titles(ana, "jamon tarta")).toEqual([]);
  });

  it("RF-GAS-07, RF-GAS-62: la lista de gastos, adonde lleva «ver más», encuentra lo mismo que la búsqueda", async () => {
    const ana = await home();
    await addExpense(ana, "Mercadona", { lines: ["Leche entera", "Jamón"] });
    await addExpense(ana, "Panadería");
    for (const text of ["jamon", "leche mercadona", "PANADERIA", "leche panaderia"]) {
      const response = await app.request(`/api/v1/households/${ana.householdId}/expenses/expenses?${new URLSearchParams({ q: text })}`, { headers: { authorization: `Bearer ${ana.key}` } });
      expect(response.status).toBe(200);
      const list = (await response.json()) as { items: Array<{ description: string }> };
      expect(list.items.map((item) => item.description)).toEqual(await titles(ana, text));
    }
  });

  it("RF-LIS-02 CA1 (búsqueda): una lista privada y sus elementos solo los encuentra su dueña; ni el OWNER ni el recuento la delatan", async () => {
    const ana = await home();
    const luis = await people.join(ana.householdId, "MEMBER", "Luis");
    const secret = await addList(ana, "Regalo secreto", { ownerMemberId: luis.memberId });
    for (let index = 1; index <= 6; index += 1) await addItem(ana, secret, `Regalo ${index}`);
    expect(await search(ana, "regalo")).toEqual([]);
    // Con cinco visibles, las siete ocultas no gastan el límite ni anuncian que haya más.
    const shared = await addList(ana, "Fiesta");
    for (let index = 1; index <= 5; index += 1) await addItem(ana, shared, `Un regalo ${index}`);
    const groups = await search(ana, "regalo");
    expect(groups[0]?.items.map((item) => item.subtitle)).toEqual(Array.from({ length: 5 }, () => "Fiesta"));
    expect(groups[0]).toMatchObject({ hasMore: false, moreHref: null });
    expect(await titles(luis, "regalo secreto")).toEqual(["Regalo secreto"]);
    expect((await search(luis, "regalo"))[0]?.hasMore).toBe(true);
  });

  it("RF-LIS-30 (búsqueda): elementos pendientes con el nombre de su lista; ni los marcados ni nada de una lista archivada", async () => {
    const ana = await home();
    const shopping = await addList(ana, "Compra");
    await addItem(ana, shopping, "Café molido");
    await addItem(ana, shopping, "Café en grano", true);
    const old = await addList(ana, "Cafés de 2020", { archivedAt: new Date() });
    await addItem(ana, old, "Café viejo");
    const groups = await search(ana, "cafe");
    expect(groups[0]?.items).toMatchObject([{ title: "Café molido", subtitle: "Compra", href: `/h/${ana.householdId}/lists/${shopping}` }]);
    expect(groups[0]?.items).toHaveLength(1);
  });

  it("RF-MAN-51: elementos por marca, modelo y número de serie; contratos por compañía y número; solo lo que enseñan sus listados", async () => {
    const ana = await home();
    const piso = await addProperty(ana);
    const sold = await addProperty(ana, new Date());
    await addAsset(ana, piso, "Lavadora", { brand: "Bosch", model: "Serie 6", serialNumber: "SN-4477" });
    await addAsset(ana, piso, "Lavadora vieja", { brand: "Bosch", retiredOn: "2029-01-01" });
    await addAsset(ana, sold, "Lavadora vendida", { brand: "Bosch" });
    expect((await search(ana, "bosch"))[0]?.items).toMatchObject([{ title: "Lavadora", subtitle: "Bosch Serie 6 · Piso" }]);
    expect(await titles(ana, "sn-4477 lavadora")).toEqual(["Lavadora"]);

    const contactId = createId();
    await db().insertInto("core_contact").values({ id: contactId, householdId: ana.householdId, name: "Iberdrola", kinds: ["other"], searchText: "iberdrola" } as never).execute();
    await addContract(ana, piso, "Luz", { contactId, contractNumber: "ES-0099" });
    await addContract(ana, piso, "Luz antigua", { contactId, endedOn: "2029-01-01" });
    const contracts = async (person: McpPerson, q: string) => (await search(person, q)).filter((group) => group.id === "maintenance").flatMap((group) => group.items);
    expect(await contracts(ana, "iberdrola")).toMatchObject([{ title: "Luz", subtitle: "Iberdrola" }]);
    expect(await contracts(ana, "es-0099")).toHaveLength(1);
    const limited = await people.join(ana.householdId, "LIMITED", "Limitado");
    for (const q of ["luz", "iberdrola", "es-0099"]) expect(await contracts(limited, q), q).toEqual([]);

    await addIssue(ana, piso, "Gotera en el baño");
    await addIssue(ana, piso, "Gotera arreglada", "2029-01-01");
    expect(await titles(ana, "gotera")).toEqual(["Gotera en el baño"]);
  });

  it("RF-MAS-123: mascotas por nombre o microchip, se escriba como se escriba; un medicamento no lo encuentra nadie, y las que ya no están en casa no salen", async () => {
    const ana = await home();
    const petId = await addPet(ana, "Ñoño", { microchipNumber: "941000012345678" });
    await addPet(ana, "Ñoño primero", { deceased: true });
    await db().insertInto("pets_medication").values({ ...row(ana), petId, name: "Fenobarbital", reason: "Epilepsia", schedule: "AS_NEEDED", startDate: "2030-01-01" }).execute();
    for (const q of ["nono", "941000012345678", "941 000 012 345 678", "941-000-012"]) expect(await titles(ana, q), q).toEqual(["Ñoño"]);
    for (const q of ["fenobarbital", "epilepsia"]) expect(await search(ana, q), q).toEqual([]);
    // Lo que al quitar separadores queda en nada no encuentra todo.
    expect(await search(ana, "--")).toEqual([]);
  });

  it("RF-NUC-120 (vehículos): por matrícula con o sin separadores, marca y modelo; intervenciones por título con su vehículo; nada de un vehículo archivado", async () => {
    const ana = await home();
    const leon = await addVehicle(ana, "Coche de Ana", { plate: "1234ABC", make: "Seat", model: "León" });
    const sold = await addVehicle(ana, "Seat viejo", { plate: "9999ZZZ", make: "Seat", archivedAt: new Date() });
    await addServiceRecord(ana, leon, "Cambio de aceite");
    await addServiceRecord(ana, sold, "Aceite y filtros");
    for (const q of ["1234ABC", "1234 abc", "1234-ABC", "seat leon", "leon 1234"]) expect(await titles(ana, q), q).toEqual(["Coche de Ana"]);
    expect((await search(ana, "aceite"))[0]?.items).toMatchObject([{ title: "Cambio de aceite", subtitle: "Coche de Ana" }]);
    expect(await titles(ana, "aceite filtros")).toEqual([]);
    expect(await search(ana, "..")).toEqual([]);
  });
});
