import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SearchQueryOutput } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, withTriggersDisabled, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses, systemCategoryId } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// RF-NUC-121: p95 por debajo de 1 s con 10 000 gastos y 2 000 elementos de otros módulos. En una base
// de datos propia: los gastos se siembran sin sus partes, que la búsqueda no lee.

const EXPENSES = 10_000;
const LINES = 9_000;
const BATCH = 1_000;
const SHOPS = ["Mercadona", "Gasolinera", "Farmacia", "Café Ñandú", "Alquiler", "Ferretería", "Panadería", "Restaurante"];
const PRODUCTS = ["Leche entera", "Plátanos", "Jamón", "Tornillos", "Detergente", "Café molido"];
const QUERIES = [
  "mercadona", "cafe", "jamon", "platanos", "leche mercadona", "caldera", "aceite", "gotera", "compra 1", "no existe nada",
  "ferreteria 77", "re", "tornillos restaurante", "alquiler 9999", "detergente", "coche", "bosch", "farmacia", "a e", "panaderia jamon platanos",
];

describe.skipIf(!integrationDatabaseAvailable())("búsqueda del hogar: rendimiento (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ana: McpPerson;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-search-perf-"));
  const people = createMcpHarness(() => app);

  /** Inserta `count` filas por lotes. */
  async function inBatches<T>(count: number, make: (index: number) => T, insert: (rows: T[]) => Promise<unknown>): Promise<void> {
    for (let start = 0; start < count; start += BATCH) await insert(Array.from({ length: Math.min(BATCH, count - start) }, (_, offset) => make(start + offset)));
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_search");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    const db = integrationDb();
    await seedExpenses({ db });
    ana = await people.household({ modules: registry.descriptors.map((descriptor) => descriptor.id) });
    const { householdId, memberId } = ana;
    const row = () => ({ id: createId(), householdId });
    const pick = (values: readonly string[], index: number) => values[index % values.length] as string;

    const expenseIds = Array.from({ length: EXPENSES }, () => createId());
    await withTriggersDisabled("expenses_expense", ["expenses_expense_split_sum_insert"], (trx) =>
      inBatches(
        EXPENSES,
        (index) => {
          const description = `${pick(SHOPS, index)} ${index}`;
          return { id: expenseIds[index] as string, householdId, description, descriptionSearch: normalizeText(description), amountCents: 1_000, currency: "EUR", date: `20${20 + (index % 10)}-0${1 + (index % 9)}-15`, categoryId: systemCategoryId("food"), paidByMemberId: memberId, splitStrategy: "EQUAL" as const };
        },
        (rows) => trx.insertInto("expenses_expense").values(rows).execute(),
      ),
    );
    await inBatches(
      LINES,
      (index) => ({ ...row(), expenseId: expenseIds[Math.floor(index / 3)] as string, position: index % 3, description: `${pick(PRODUCTS, index)} ${index}`, unitPriceCents: 100, totalCents: 100 }),
      (rows) => db.insertInto("expenses_receipt_line_item").values(rows).execute(),
    );

    // 2 000 elementos de otros módulos: 1 000 de listas, 400 del inventario, 100 incidencias y 500 intervenciones.
    const lists = Array.from({ length: 10 }, (_, index) => ({ ...row(), name: `Compra ${index}` }));
    await seedReplicated([householdId], async (trx) => {
      await trx.insertInto("lists_list").values(lists).execute();
      await inBatches(1_000, (index) => ({ ...row(), listId: lists[index % 10]?.id as string, name: `${pick(PRODUCTS, index)} ${index}` }), (rows) => trx.insertInto("lists_item").values(rows).execute());
    });
    const property = { ...row(), name: "Piso" };
    await db.insertInto("maintenance_property").values(property).execute();
    await inBatches(400, (index) => ({ ...row(), propertyId: property.id, name: `Caldera ${index}`, brand: "Bosch", searchText: `caldera ${index} bosch` }), (rows) => db.insertInto("maintenance_asset").values(rows).execute());
    await inBatches(100, (index) => ({ ...row(), propertyId: property.id, title: `Gotera ${index}` }), (rows) => db.insertInto("maintenance_issue").values(rows).execute());
    const vehicle = { ...row(), name: "Coche", type: "CAR" as const };
    await db.insertInto("vehicles_vehicle").values(vehicle).execute();
    await inBatches(500, (index) => ({ ...row(), vehicleId: vehicle.id, title: `Cambio de aceite ${index}`, serviceDate: "2029-01-01" }), (rows) => db.insertInto("vehicles_service_record").values(rows).execute());
  }, 120_000);
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("RF-NUC-121 (rendimiento): con 10 000 gastos y 2 000 elementos de otros módulos, el p95 queda por debajo de 1 s y ninguna fuente agota su plazo", async () => {
    const times: Array<{ q: string; ms: number }> = [];
    for (const q of QUERIES) {
      const started = performance.now();
      const response = await app.request(`/api/v1/households/${ana.householdId}/search?${new URLSearchParams({ q })}`, { headers: { authorization: `Bearer ${ana.key}` } });
      const output = (await response.json()) as SearchQueryOutput;
      times.push({ q, ms: Math.round(performance.now() - started) });
      expect(response.status, q).toBe(200);
      expect(output.errors, q).toEqual([]);
      expect(output.groups.length === 0, q).toBe(q === "no existe nada" || q === "alquiler 9999");
    }
    times.sort((a, b) => a.ms - b.ms);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]?.ms ?? Infinity;
    process.stdout.write(`búsqueda (ms): mediana ${times[Math.floor(times.length / 2)]?.ms}, p95 ${p95}, máximo ${times.at(-1)?.ms} (${times.at(-1)?.q}) · ${times.map(({ q, ms }) => `${q}=${ms}`).join(", ")}\n`);
    expect(p95).toBeLessThan(1_000);
  }, 60_000);
});
