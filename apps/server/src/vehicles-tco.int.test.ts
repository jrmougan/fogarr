import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { sumCostsBySubject } from "@/core/costs";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";

// Coste total de propiedad, desglose y CSV, de extremo a extremo y contra PostgreSQL REAL
// (docs/spec/05-vehiculos.md, RF-VEH-40, 41 y 43 y apartado 3.14).

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const YEAR = Number(today.slice(0, 4));

describe.skipIf(!integrationDatabaseAvailable())("vehículos: coste total de propiedad y CSV (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_tco");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
  });

  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const at = (car: string, rest = "") => home.V(`/vehicles/${car}${rest}`);
  const post = async (car: string, rest: string, body: Record<string, unknown>, status = 201) => ok(await h.ana.send("POST", at(car, rest), body), status);
  const tco = async (car: string, query = "") => ok(await h.ana.send("GET", at(car, `/tco${query}`)));
  const breakdown = async (car: string, query: string) => ok(await h.ana.send("GET", at(car, `/costs${query}`)));
  const spend = async (body: Record<string, unknown>) => String(ok(await h.ana.send("POST", `/api/v1/households/${home.id}/expenses/expenses`, body), 201).id);
  const allocate = async (car: string, expenseId: string) => ok(await h.ana.send("POST", `/api/v1/households/${home.id}/costs/allocate`, { expenseId, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: car } }));
  const sum = (items: ReadonlyArray<{ amountCents: number }>) => items.reduce((total, item) => total + item.amountCents, 0);
  /** El fichero: `send` solo sabe de JSON. */
  async function download(user: User, car: string, kind: string) {
    const ctx = await h.contextOf(user, home);
    const { exportVehicle } = await import("@/modules/vehicles/server/csv-export.service");
    const { headers, body } = await exportVehicle(ctx, { householdId: home.id, vehicleId: car, kind: kind as "refuels" | "costs" }, h.t);
    const bytes = Buffer.from(await body.arrayBuffer());
    return { headers, type: body.type, bytes, lines: bytes.toString("utf8").replace(/^\ufeff/, "").split("\r\n") };
  }

  /** Un coche comprado hace 100 días con UN registro de cada tipo dentro del periodo. */
  async function fullHistory(): Promise<{ car: string; inside: number; before: number }> {
    const car = await h.newVehicle(home, { purchaseDate: day(-100), purchasePriceCents: 1_800_000, purchaseOdometerKm: 40_000, estimatedValueCents: 1_650_001 });
    // Antes de la compra: no son de este dueño.
    await post(car, "/service-records", { title: "Revisión previa", serviceDate: day(-101), amountCents: 5_555 });
    // Desordenados a propósito, uno el mismo día de la compra y otro hoy.
    await post(car, "/refuels", { refuelDate: day(-10), quantityMilli: 40_000, amountCents: 6_037, odometerKm: 43_000 });
    await post(car, "/refuels", { refuelDate: day(-60), quantityMilli: 38_000, amountCents: 5_801, odometerKm: 41_500 });
    await post(car, "/refuels", { refuelDate: day(-100), quantityMilli: 10_000, amountCents: 1_499 });
    await post(car, "/refuels", { refuelDate: day(-30), quantityMilli: 10_000 });
    await post(car, "/service-records", { title: "Aceite", serviceDate: day(-50), amountCents: 9_533 });
    await post(car, "/service-records", { title: "Embrague", kind: "REPAIR", serviceDate: day(-40), amountCents: 61_003, cost: { createExpense: false } });
    await post(car, "/service-records", { title: "Ruedas", kind: "TYRES", serviceDate: day(-35), amountCents: 24_999 });
    await post(car, "/inspections", { result: "FAVORABLE", inspectionDate: day(-20), validUntilDate: day(700), amountCents: 4_507 });
    // Pagado hoy, empieza el mes que viene: cuenta hoy (criterio de caja).
    await post(car, "/insurance-policies", { insurerContactId: await h.newContact(home, "Mutua", ["insurer"]), startDate: day(30), endDate: day(394), amountCents: 32_051, paidOn: today });
    const tax = await post(car, "/tax-payments", { year: YEAR, amountCents: 1, dueDate: day(5) });
    await post(car, `/tax-payments/${tax.id}/pay`, { amountCents: 6_823, paidOn: day(-2) }, 200);
    const fine = await post(car, "/fines", { description: "Velocidad", fullAmountCents: 10_000, offenseDate: day(-15) });
    await post(car, `/fines/${fine.id}/pay`, { amountCents: 5_007 }, 200);
    await post(car, "/fines", { description: "Sin pagar", fullAmountCents: 77_777, offenseDate: day(-3) });
    await post(car, "/other-costs", { kind: "TOLL", description: "Peaje", amountCents: 1_231, costDate: day(-9) });
    const mats = await spend({ description: "Alfombrillas", amountCents: 3_457, date: day(-8) });
    await allocate(car, mats);
    await allocate(car, mats);
    return { car, before: 5_555, inside: 6_037 + 5_801 + 1_499 + 9_533 + 61_003 + 24_999 + 4_507 + 32_051 + 6_823 + 5_007 + 1_231 + 3_457 };
  }

  it("RF-VEH-40 c y RF-VEH-41: cuadra al céntimo con los registros, con el desglose y con el núcleo; cada cosa cuenta una vez", async () => {
    const { car, inside, before } = await fullHistory();
    const result = await tco(car);
    expect(result).toMatchObject({ from: day(-100), to: today, currency: "EUR", usageCents: inside, purchasePriceCents: 1_800_000, currentValueCents: 1_650_001, depreciationBasis: "ESTIMATE", depreciationCents: 149_999, totalCents: inside + 149_999, distanceKm: 3_000, months: 3 });
    expect(result.costMillisPerKm).toBe(Math.round(((inside + 149_999) * 10) / 3_000));
    expect(result.costCentsPerMonth).toBe(Math.round((inside + 149_999) / 3));

    const period = await breakdown(car, `?from=${result.from}&to=${result.to}`);
    expect(period.totalCents).toBe(result.usageCents);
    expect(period.categories).toEqual(result.categories);
    expect(sum(period.entries)).toBe(result.usageCents);
    expect(result.categories.reduce((total: number, item: { totalCents: number }) => total + item.totalCents, 0)).toBe(result.usageCents);
    expect(Object.fromEntries(result.categories.map((item: { category: string; totalCents: number }) => [item.category, item.totalCents]))).toEqual({
      FUEL: 6_037 + 5_801 + 1_499, SERVICE: 9_533, REPAIR: 61_003, TYRES: 24_999, INSPECTION: 4_507, INSURANCE: 32_051, TAX: 6_823, FINE: 5_007, OTHER: 1_231, ALLOCATED: 3_457,
    });
    expect((await breakdown(car, "?all=true")).totalCents).toBe(inside + before);
    const ctx = await h.contextOf(h.ana, home);
    const subject = { moduleId: "vehicles", entityType: "vehicle", entityId: car } as const;
    expect((await sumCostsBySubject(ctx, subject)).totalCents).toBe(inside + before);
    expect((await sumCostsBySubject(ctx, subject, { from: result.from, to: result.to })).totalCents).toBe(result.usageCents);
  });

  it("RF-VEH-28 b y RF-VEH-40: sin multas baja justo lo que suman", async () => {
    const { car, inside } = await fullHistory();
    const without = await tco(car, "?includeFines=false");
    expect(without).toMatchObject({ usageCents: inside - 5_007, totalCents: inside - 5_007 + 149_999 });
    expect(without.categories.map((item: { category: string }) => item.category)).not.toContain("FINE");
    expect((await tco(car, "?includeFines=true")).usageCents).toBe(inside);
  });

  it("RF-VEH-40 b y RF-VEH-50: la distancia cuenta los cambios de cuentakilómetros y no depende del orden en que se apuntó", async () => {
    const car = await h.newVehicle(home, { purchaseDate: day(-300), purchaseOdometerKm: 90_000 });
    const read = (odometerKm: number, readingDate: PlainDate) => post(car, "/odometer-readings", { odometerKm, readingDate });
    await read(98_000, day(-100));
    await read(93_000, day(-200));
    expect((await tco(car)).distanceKm).toBe(8_000);
    await post(car, "/odometer-readings/replacement", { previousFinalKm: 99_000, odometerKm: 5, readingDate: day(-50) });
    await read(1_005, day(-10));
    await read(505, day(-30));
    await post(car, "/other-costs", { description: "Peaje", amountCents: 10_000 });
    // 9.000 con el viejo y 1.000 con el nuevo, aunque ahora marque 1.005.
    expect(await tco(car)).toMatchObject({ distanceKm: 10_000, costMillisPerKm: 10, depreciationCents: null, totalCents: 10_000 });
  });

  it("RF-VEH-40 (vendido) y RF-VEH-04 d: hasta el día de la venta y con su precio, aunque valiera otra cosa; restaurado, vuelve a hoy", async () => {
    const car = await h.newVehicle(home, { purchaseDate: day(-400), purchasePriceCents: 1_000_000, purchaseOdometerKm: 10_000, estimatedValueCents: 1 });
    await post(car, "/other-costs", { description: "Antes", amountCents: 2_000, costDate: day(-30) });
    await post(car, "/other-costs", { description: "El mismo día", amountCents: 300, costDate: day(-20) });
    await post(car, "/other-costs", { description: "Después", amountCents: 50_000, costDate: day(-19) });
    await post(car, "/archive", { reason: "SOLD", disposalDate: day(-20), salePriceCents: 1_100_000, finalOdometerKm: 30_000 }, 200);
    const sold = await tco(car);
    // Ganó valor: la depreciación resta.
    expect(sold).toMatchObject({ to: day(-20), usageCents: 2_300, depreciationBasis: "SALE", currentValueCents: 1_100_000, depreciationCents: -100_000, totalCents: -97_700, distanceKm: 20_000, months: 12 });
    expect((await breakdown(car, `?from=${sold.from}&to=${sold.to}`)).totalCents).toBe(sold.usageCents);
    ok(await h.eva.send("GET", at(car, "/tco")));
    await post(car, "/restore", {}, 200);
    expect(await tco(car)).toMatchObject({ to: today, usageCents: 52_300, depreciationBasis: "ESTIMATE", depreciationCents: 999_999, distanceKm: 0 });
  });

  it("RF-VEH-40 e: el seguro pagado unos días antes de recoger el coche cuenta, y sigue cuadrando con el desglose", async () => {
    const insurer = await h.newContact(home, "Seguros Mar", ["insurer"]);
    const car = await h.newVehicle(home, { purchaseDate: day(-20) });
    const policy = { insurerContactId: insurer, coverage: "THIRD_PARTY", amountCents: 40_000 };
    await post(car, "/insurance-policies", { ...policy, startDate: day(-20), endDate: day(340), paidOn: day(-21) });
    // La del dueño anterior, no.
    await post(car, "/insurance-policies", { ...policy, startDate: day(-400), endDate: day(-35), paidOn: day(-25) });
    const since = await tco(car);
    expect(since).toMatchObject({ from: day(-21), usageCents: 40_000, months: 1 });
    expect((await breakdown(car, `?from=${since.from}&to=${since.to}`)).totalCents).toBe(40_000);
  });

  it("RF-VEH-40 d: dado de baja como chatarra sin precio, vale 0 aunque quedara una estimación", async () => {
    const car = await h.newVehicle(home, { purchaseDate: day(-400), purchasePriceCents: 500_000, estimatedValueCents: 80_000 });
    await post(car, "/archive", { reason: "SCRAPPED", disposalDate: day(-1) }, 200);
    expect(await tco(car)).toMatchObject({ depreciationBasis: "SALE", currentValueCents: 0, depreciationCents: 500_000 });
  });

  it("RF-VEH-40 a y b: sin compra suma todo el historial y no inventa ni valor, ni meses, ni coste por kilómetro; recién comprado no divide entre cero", async () => {
    const bare = await h.newVehicle(home);
    await post(bare, "/other-costs", { description: "Muy antiguo", amountCents: 700, costDate: "2001-02-03" });
    await post(bare, "/odometer-readings", { odometerKm: 5_000 });
    expect(await tco(bare)).toEqual({
      from: null, to: today, currency: "EUR", purchasePriceCents: null, currentValueCents: null, depreciationBasis: null, depreciationCents: null,
      usageCents: 700, totalCents: 700, categories: [{ category: "OTHER", totalCents: 700, count: 1 }], distanceKm: null, months: null, costMillisPerKm: null, costCentsPerMonth: null,
    });
    // Precio sin valor actual: faltan datos, no es una pérdida total.
    const priced = await h.newVehicle(home, { name: "Moto", purchaseDate: today, purchasePriceCents: 500_000, purchaseOdometerKm: 100 });
    expect(await tco(priced)).toMatchObject({ usageCents: 0, totalCents: 0, depreciationCents: null, currentValueCents: null, categories: [], distanceKm: 0, costMillisPerKm: null, months: 1, costCentsPerMonth: 0 });
  });

  it("RNF-NUC-01, RF-VEH-40 y RF-VEH-43 (acceso): desde otro hogar, 404; LIMITED ve el coste total pero no exporta", async () => {
    const car = await h.newVehicle(home);
    const foreign = await h.newHome();
    for (const path of ["/tco", "/export.csv?kind=costs", "/export.csv?kind=refuels"]) expect((await h.ana.send("GET", foreign.V(`/vehicles/${car}${path}`))).status, path).toBe(404);
    ok(await h.eva.send("GET", at(car, "/tco")));
    expect((await h.eva.send("GET", at(car, "/export.csv?kind=costs"))).status).toBe(403);
    expect((await h.ana.send("GET", at(car, "/export.csv?kind=otra"))).status).toBe(400);
  });

  it("RF-VEH-43 a: los costes en CSV suman lo mismo que el desglose; con `;`, coma decimal, BOM y las fórmulas desactivadas", async () => {
    const { car, inside, before } = await fullHistory();
    await post(car, "/other-costs", { description: '=HYPERLINK("http://x";"y")', amountCents: 5, costDate: day(-1) });
    const file = await download(h.carlos, car, "costs");
    expect([...file.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(file.type).toBe("text/csv;charset=utf-8");
    expect(file.headers).toMatchObject({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
    expect(file.headers["content-disposition"]).toContain(`fogarr-costes-vehiculo-${today}.csv`);
    const [head, ...rows] = file.lines.filter((line) => line !== "");
    expect(head).toBe("Fecha;Categoría;Concepto;Importe;Moneda");
    expect(rows).toHaveLength(14);
    const cents = rows.map((row) => Number((/;(-?\d+),(\d\d);EUR$/.exec(row) ?? []).slice(1).join("")));
    expect(cents.reduce((total, value) => total + value, 0)).toBe(inside + before + 5);
    expect(rows).toContain(`${day(-8)};Gastos imputados;Alfombrillas;34,57;EUR`);
    expect(rows).toContain(`${today};Seguro;Seguro;320,51;EUR`);
    expect(rows).toContain(`${day(-1)};Otros;"'=HYPERLINK(""http://x"";""y"")";0,05;EUR`);
  });

  it("RF-VEH-43 a: los repostajes en CSV, también los que no tienen importe; vale con el hogar archivado", async () => {
    const car = await h.newVehicle(home);
    await post(car, "/refuels", { refuelDate: day(-2), quantityMilli: 40_120, amountCents: 5_854, odometerKm: 50_000, station: "+Barata; Vigo", notes: "Línea 1\nLínea 2" });
    await post(car, "/refuels", { refuelDate: day(-1), quantityMilli: 5_000, isFullTank: false });
    // Por HTTP, tal como lo descarga la web.
    const response = await integrationExport(car);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain(`attachment; filename="fogarr-repostajes-${today}.csv"`);
    const text = await response.text();
    expect(text).toContain("Fecha;Energía;Cantidad;Unidad;Precio por unidad;Importe;Moneda;Kilómetros;Depósito lleno;Falta el anterior;Tipo de recarga;Estación;Notas\r\n");
    expect(text).toContain(`${day(-1)};Gasolina;5,000;L;;;EUR;;No;No;;;\r\n`);
    expect(text).toContain(`${day(-2)};Gasolina;40,120;L;1,459;58,54;EUR;50000;Sí;No;;"'+Barata; Vigo";"Línea 1\nLínea 2"\r\n`);

    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED", archivedAt: new Date() }).where("id", "=", home.id).execute();
    expect((await download(h.carlos, car, "refuels")).lines.filter((line) => line.startsWith(String(YEAR)) || line.startsWith(String(YEAR - 1)))).toHaveLength(2);
    expect((await integrationExport(car)).status).toBe(200);
    await expect(download(h.eva, car, "refuels")).rejects.toMatchObject({ status: 403 });
  });

  async function integrationExport(car: string): Promise<Response> {
    const response = await h.app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://fogarr.test", "x-forwarded-for": "192.0.2.7" },
      body: JSON.stringify({ email: "ana@fogarr.test", password: "contraseña-larga-de-prueba" }),
    });
    const cookie = (response.headers.getSetCookie().find((value) => value.startsWith("__Secure-fogarr_session=")) ?? "").split(";")[0] ?? "";
    return h.app.request(at(car, "/export.csv?kind=refuels"), { headers: { cookie, origin: "https://fogarr.test", "x-forwarded-for": "192.0.2.7" } });
  }
});
