import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import type { OcrProviderId } from "@fogarr/module-expenses/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { runOcrChain } from "@/modules/expenses/server/ocr/chain";
import { OcrProviderError, type ReceiptOcrProvider } from "@/modules/expenses/server/ocr/provider";
import { purgeReceiptScans } from "@/modules/expenses/server/receipt-scans-purge.job";
import { saveScan } from "@/modules/expenses/server/receipt-scans.service";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Salud del OCR y purga de respuestas (docs/spec/02-gastos.md, RF-GAS-30) contra PostgreSQL REAL. Las lecturas
// pasan por la cadena de proveedores de verdad, con proveedores que aciertan o fallan, y se guardan con `saveScan`.

const TICKET = JSON.stringify({ store: "ULTRAMARINOS PACA", date: "2026-12-07", category: "food", items: [{ description: "ANCHOAS", quantity: 1, unitPrice: 4, total: 4 }], total: 4 });

describe.skipIf(!integrationDatabaseAvailable())("gastos: salud del OCR (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const mcp = createMcpHarness(() => app);
  const db = () => integrationDb();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_ocr_health");
    deps = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off" }));
    app = createApp(deps);
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  const provider = (id: OcrProviderId, works: boolean): ReceiptOcrProvider => ({
    id,
    model: "modelo",
    defaultImageFormat: "webp",
    isConfigured: () => true,
    extract: async () => {
      if (!works) throw new OcrProviderError("HTTP_500", 500);
      return TICKET;
    },
  });
  let clock = Date.UTC(2030, 0, 1);
  /** Una lectura con esa cadena: `["gemini", false]` es un proveedor que falla. */
  async function read(home: McpPerson, chain: Array<[OcrProviderId, boolean]>, now = new Date((clock += 1_000))): Promise<string> {
    const outcome = await runOcrChain({ providers: chain.map(([id, works]) => provider(id, works)), imageFor: async () => Buffer.from("x"), imageFormat: null, prompt: "", categoryKeys: ["food"], latestDate: "2030-12-31", timeoutMs: 1_000 });
    const id = createId();
    await tenantDb(db(), home.householdId).transaction((tx) =>
      saveScan({ householdId: home.householdId, db: tx, actor: { kind: "user", memberId: home.memberId }, now }, { id, attachmentId: createId(), reading: { outcome, durationMs: 1 }, createdByMemberId: home.memberId }),
    );
    return id;
  }
  async function times(count: number, home: McpPerson, chain: Array<[OcrProviderId, boolean]>): Promise<void> {
    for (let index = 0; index < count; index += 1) await read(home, chain);
  }
  const FAIL: Array<[OcrProviderId, boolean]> = [["gemini", false]];
  const GOOD: Array<[OcrProviderId, boolean]> = [["gemini", true]];
  const notices = (home: McpPerson) =>
    db().selectFrom("core_notification").select(["recipientMemberId", "refType", "params", "titleKey"]).where("householdId", "=", home.householdId).where("type", "=", "expenses.ocr.degraded").execute();
  const count = async (home: McpPerson) => (await notices(home)).filter((row) => row.recipientMemberId === home.memberId).length;
  const newHome = () => mcp.household({ modules: ["expenses"] });

  it("RF-GAS-30 CA2, RF-GAS-60: a la quinta lectura fallida seguida avisa a `OWNER` y `ADMIN`, sin entidad ni contenido; la cuarta no y la sexta y la séptima no repiten", async () => {
    const home = await newHome();
    const admin = await mcp.join(home.householdId, "ADMIN");
    await mcp.join(home.householdId, "MEMBER");
    await times(4, home, FAIL);
    expect(await notices(home)).toEqual([]);
    await times(1, home, FAIL);
    const sent = await notices(home);
    expect(sent.map((row) => row.recipientMemberId).sort()).toEqual([home.memberId, admin.memberId].sort());
    for (const row of sent) expect(row).toMatchObject({ refType: null, params: { count: 5 } });
    await times(2, home, FAIL);
    expect(await notices(home)).toHaveLength(2);

    const inbox = await app.request(`/api/v1/households/${home.householdId}/notifications`, { headers: { authorization: `Bearer ${home.key}` } });
    expect((await inbox.json()) as unknown).toMatchObject({ items: [{ title: "El OCR está fallando", body: "El proveedor principal de lectura de tickets lleva 5 fallos seguidos" }] });
  });

  it("RF-GAS-30 CA2: una lectura buena del primer proveedor corta la racha, y otras cinco fallidas avisan de nuevo", async () => {
    const home = await newHome();
    await times(4, home, FAIL);
    await read(home, GOOD);
    await times(4, home, FAIL);
    expect(await count(home)).toBe(0);
    await read(home, FAIL);
    expect(await count(home)).toBe(1);
    await read(home, GOOD);
    await times(5, home, FAIL);
    expect(await count(home)).toBe(2);
  });

  it("RF-GAS-30 CA2: cuenta el fallo del primero aunque el de reserva salve la lectura; el fallo del de reserva no se mira", async () => {
    const saved = await newHome();
    await times(5, saved, [["gemini", false], ["openrouter", true]]);
    expect((await db().selectFrom("expenses_receipt_scan").select("status").where("householdId", "=", saved.householdId).execute()).every((row) => row.status !== "FAILED")).toBe(true);
    expect(await count(saved)).toBe(1);
  });

  it("RF-GAS-30 CA2: si cambia el primer proveedor, la cuenta empieza de cero", async () => {
    const home = await newHome();
    await times(4, home, FAIL);
    await times(4, home, [["openrouter", false], ["gemini", true]]);
    expect(await count(home)).toBe(0);
    await read(home, [["openrouter", false]]);
    expect(await count(home)).toBe(1);
    await times(4, home, FAIL);
    expect(await count(home)).toBe(1);
    await read(home, FAIL);
    expect(await count(home)).toBe(2);
  });

  it("RF-GAS-30 CA2: ocho lecturas a la vez dan un solo aviso, aunque se confirmen en otro orden; otro hogar no cuenta", async () => {
    const [home, other] = [await newHome(), await newHome()];
    await times(4, other, FAIL);
    const base = (clock += 60_000);
    await Promise.all(Array.from({ length: 8 }, (_, index) => read(home, FAIL, new Date(base - index))));
    // Una que empezó antes que todas y acaba la última.
    await read(home, FAIL, new Date(base - 30_000));
    expect(await count(home)).toBe(1);
    expect(await count(other)).toBe(0);
  });

  it("RF-GAS-30 CA1b: el trabajo diario borra las respuestas de más de 30 días, también en un hogar que ya no lee o está archivado, y conserva las demás y el resultado", async () => {
    const [home, archived] = [await newHome(), await newHome()];
    const now = new Date("2032-06-30T04:20:00Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
    const [old, recent] = [await read(home, GOOD, daysAgo(31)), await read(home, GOOD, daysAgo(29))];
    const closed = await read(archived, GOOD, daysAgo(31));
    await mcp.setStatus(archived.householdId, "ARCHIVED");
    const job = deps.jobs.jobs.find((candidate) => candidate.name === "expenses.receiptScans.purge");
    expect(await job?.handler()).toBe(purgeReceiptScans);
    for (let round = 0; round < 2; round += 1) await purgeReceiptScans(null, { id: createId(), attempt: 1, signal: new AbortController().signal, now });
    const rows = await db().selectFrom("expenses_receipt_scan").select(["id", "rawResponse", "result"]).where("id", "in", [old, recent, closed]).execute();
    const raw = new Map(rows.map((row) => [row.id, row.rawResponse]));
    expect([raw.get(old), raw.get(closed), raw.get(recent)]).toEqual([null, null, TICKET]);
    expect(rows.every((row) => row.result !== null)).toBe(true);
  });
});
