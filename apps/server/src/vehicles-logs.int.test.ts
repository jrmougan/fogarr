import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { sumCostsBySubject } from "@/core/costs";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startVehiclesHarness, type Home, type User, type VehiclesHarness } from "./vehicles.harness";

// Lecturas, repostajes y consumo de Vehículos contra PostgreSQL REAL (docs/spec/05-vehiculos.md,
// apartados 3.2, 3.3, 3.11 y 10), con Gastos activo salvo que se diga.

describe.skipIf(!integrationDatabaseAvailable())("vehículos: lecturas y repostajes (PostgreSQL)", () => {
  let h: VehiclesHarness;
  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_vehicles_logs");
  });
  afterAll(() => h?.stop());

  const today = todayIn("Europe/Madrid", new Date());
  const day = (days: number) => addToPlainDate(today, { days });

  async function ok(user: User, method: string, url: string, body?: unknown) {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBeLessThan(300);
    return reply.json;
  }
  async function fails(user: User, method: string, url: string, body: unknown, status: number, code?: string) {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBe(status);
    if (code) expect(reply.json.code).toBe(code);
    return reply.json;
  }
  /** Un vehículo y sus rutas: `at("/refuels")`. */
  async function garage(extra: Record<string, unknown> = {}, home?: Home) {
    const where = home ?? (await h.newHome());
    const id = await h.newVehicle(where, extra);
    const at = (rest: string) => where.V(`/vehicles/${id}${rest}`);
    return {
      home: where,
      id,
      at,
      read: (km: number, days: number, user = h.ana) => ok(user, "POST", at("/odometer-readings"), { readingDate: day(days), odometerKm: km }),
      refuel: (body: Record<string, unknown>, user = h.ana) => ok(user, "POST", at("/refuels"), body),
      current: async () => (await ok(h.ana, "GET", at(""))).currentOdometerKm as number | null,
    };
  }
  const expenseOf = async (refuelId: string) => {
    const cost = await h.costOf("refuel", refuelId);
    const expense = cost?.providerRefId ? await integrationDb().selectFrom("expenses_expense").selectAll().where("id", "=", cost.providerRefId).executeTakeFirst() : undefined;
    return { cost, expense };
  };
  const count = async (table: "vehicles_refuel" | "vehicles_odometer_reading" | "core_cost" | "expenses_expense", home: Home) =>
    (await integrationDb().selectFrom(table).select("id").where("householdId", "=", home.id).execute()).length;

  // -------------------------------------------------------------------------------------
  // Cuentakilómetros

  it("RF-VEH-07 a y d: una lectura encaja con las de antes y las de después, y la de fecha más reciente es la actual", async () => {
    const { at, read, current } = await garage();
    await read(10_000, -30);
    await read(12_000, 0);
    expect(await fails(h.ana, "POST", at("/odometer-readings"), { readingDate: day(-10), odometerKm: 12_500 }, 422, "ODOMETER_INCONSISTENT")).toMatchObject({ data: { readingDate: today, odometerKm: 12_000, relation: "LATER" } });
    expect(await fails(h.ana, "POST", at("/odometer-readings"), { readingDate: day(-10), odometerKm: 9_000 }, 422, "ODOMETER_INCONSISTENT")).toMatchObject({ data: { readingDate: day(-30), odometerKm: 10_000, relation: "EARLIER" } });
    const middle = await read(11_000, -10);
    expect(await current()).toBe(12_000);
    const list = await ok(h.ana, "GET", at("/odometer-readings?limit=2"));
    expect(list.items.map((row: { odometerKm: number }) => row.odometerKm)).toEqual([12_000, 11_000]);
    expect((await ok(h.ana, "GET", at(`/odometer-readings?limit=2&cursor=${list.nextCursor}`))).items).toMatchObject([{ odometerKm: 10_000 }]);

    await fails(h.ana, "PATCH", at(`/odometer-readings/${middle.id}`), { odometerKm: 13_000 }, 422, "ODOMETER_INCONSISTENT");
    expect(await ok(h.ana, "PATCH", at(`/odometer-readings/${middle.id}`), { odometerKm: 11_500, note: "corregida" })).toMatchObject({ odometerKm: 11_500, note: "corregida" });
    await fails(h.ana, "POST", at("/odometer-readings"), { readingDate: day(5), odometerKm: 13_000 }, 422, "VALIDATION_ERROR");
    await ok(h.ana, "DELETE", at(`/odometer-readings/${list.items[0].id}`));
    expect(await current()).toBe(11_500);
  });

  it("RF-VEH-07 c: un salto de más de 2.000 km al día se guarda con aviso", async () => {
    const { read } = await garage();
    expect((await read(10_000, -2)).warnings).toEqual([]);
    expect((await read(14_000, 0)).warnings).toEqual([]);
    expect((await read(20_000, 0)).warnings).toEqual(["ODOMETER_JUMP"]);
  });

  it("RF-VEH-07 b (repostajes): la lectura derivada sigue a su repostaje y no se toca por su cuenta", async () => {
    const { at, refuel, current, id, read } = await garage();
    await read(9_000, -20);
    const created = await refuel({ quantityMilli: 40_000, odometerKm: 10_000, refuelDate: day(-3) });
    const derived = (await ok(h.ana, "GET", at("/odometer-readings"))).items[0];
    expect(derived).toMatchObject({ source: "REFUEL", odometerKm: 10_000, readingDate: day(-3), sourcePath: `/vehicles/${id}/refuels/${created.id}`, canUpdate: false, canDelete: false });
    await fails(h.ana, "PATCH", at(`/odometer-readings/${derived.id}`), { odometerKm: 1 }, 409, "READING_IS_DERIVED");
    await fails(h.ana, "DELETE", at(`/odometer-readings/${derived.id}`), {}, 409, "READING_IS_DERIVED");

    await ok(h.ana, "PATCH", at(`/refuels/${created.id}`), { odometerKm: 10_200, refuelDate: day(-2) });
    expect((await ok(h.ana, "GET", at("/odometer-readings"))).items[0]).toMatchObject({ id: derived.id, odometerKm: 10_200, readingDate: day(-2) });
    // Un repostaje que no encaja no se guarda a medias.
    await fails(h.ana, "PATCH", at(`/refuels/${created.id}`), { odometerKm: 100, notes: "no" }, 422, "ODOMETER_INCONSISTENT");
    expect(await ok(h.ana, "GET", at(`/refuels/${created.id}`))).toMatchObject({ odometerKm: 10_200, notes: null });
    await ok(h.ana, "PATCH", at(`/refuels/${created.id}`), { odometerKm: null });
    expect(await current()).toBe(9_000);
    await ok(h.ana, "PATCH", at(`/refuels/${created.id}`), { odometerKm: 10_300 });
    expect(await current()).toBe(10_300);
    await ok(h.ana, "DELETE", at(`/refuels/${created.id}`));
    expect(await current()).toBe(9_000);
  });

  it("RF-VEH-50 (cambio de cuentakilómetros, sin millas): la cuenta sigue, y corregirlo o borrarlo revisa todas las lecturas", async () => {
    const { at, read, current, home, id } = await garage();
    await read(100_000, -60);
    await fails(h.ana, "POST", at("/odometer-readings/replacement"), { readingDate: day(-40), previousFinalKm: 90_000, odometerKm: 0 }, 422, "ODOMETER_INCONSISTENT");
    const change = await ok(h.ana, "POST", at("/odometer-readings/replacement"), { readingDate: day(-40), previousFinalKm: 101_000, odometerKm: 10 });
    expect(change).toMatchObject({ source: "REPLACEMENT", odometerKm: 10, previousFinalKm: 101_000, totalKm: 101_000 });
    expect(await read(510, -10)).toMatchObject({ odometerKm: 510, totalKm: 101_500, warnings: [] });
    expect(await current()).toBe(510);
    expect((await ok(h.ana, "GET", at(""))).usage).toEqual({ annualKm: Math.round((1_500 * 365) / 50), source: "READINGS" });

    // 100.500 ya no llega a los 101.000 que marcaba el viejo, pero sigue por encima de la de antes.
    await ok(h.ana, "PATCH", at(`/odometer-readings/${change.id}`), { previousFinalKm: 100_500 });
    await fails(h.ana, "PATCH", at(`/odometer-readings/${change.id}`), { previousFinalKm: 99_000 }, 422, "ODOMETER_INCONSISTENT");
    await fails(h.ana, "PATCH", at(`/odometer-readings/${change.id}`), { odometerKm: 600 }, 422, "ODOMETER_INCONSISTENT");
    await fails(h.ana, "DELETE", at(`/odometer-readings/${change.id}`), {}, 422, "ODOMETER_INCONSISTENT");
    const latest = (await ok(h.ana, "GET", at("/odometer-readings"))).items[0];
    await fails(h.ana, "PATCH", at(`/odometer-readings/${latest.id}`), { previousFinalKm: 5 }, 422, "VALIDATION_ERROR");
    await ok(h.ana, "DELETE", at(`/odometer-readings/${latest.id}`));

    // Solo quien lleva la bitácora de todos: ni crearlo, ni tocar uno que figure a su nombre.
    await fails(h.eva, "POST", at("/odometer-readings/replacement"), { previousFinalKm: 101_000, odometerKm: 0 }, 403, "FORBIDDEN");
    await integrationDb().updateTable("vehicles_odometer_reading").set({ createdByMemberId: home.eva }).where("id", "=", change.id).execute();
    await fails(h.eva, "DELETE", at(`/odometer-readings/${change.id}`), {}, 403, "FORBIDDEN");
    await ok(h.carlos, "DELETE", home.V(`/vehicles/${id}/odometer-readings/${change.id}`));
    expect(await current()).toBe(100_000);
  });

  // -------------------------------------------------------------------------------------
  // Repostajes

  it("RF-VEH-08 a: con dos valores se calcula el tercero, y los tres tienen que cuadrar", async () => {
    const { at, refuel } = await garage();
    expect(await refuel({ quantityMilli: 40_000, unitPriceMillis: 1_459 })).toMatchObject({ amountCents: 5_836, isFullTank: true, refuelDate: today });
    expect(await refuel({ quantityMilli: 40_000, amountCents: 6_000 })).toMatchObject({ unitPriceMillis: 1_500 });
    expect(await refuel({ unitPriceMillis: 1_500, amountCents: 6_000 })).toMatchObject({ quantityMilli: 40_000 });
    expect(await refuel({ quantityMilli: 40_000 })).toMatchObject({ amountCents: null, unitPriceMillis: null });
    await refuel({ quantityMilli: 40_000, unitPriceMillis: 1_500, amountCents: 6_060 });
    await fails(h.ana, "POST", at("/refuels"), { quantityMilli: 40_000, unitPriceMillis: 1_500, amountCents: 6_100 }, 422, "REFUEL_AMOUNTS_MISMATCH");
    await fails(h.ana, "POST", at("/refuels"), { amountCents: 6_000 }, 422, "VALIDATION_ERROR");
    await fails(h.ana, "POST", at("/refuels"), { amountCents: 6_000, unitPriceMillis: 0 }, 422, "VALIDATION_ERROR");
    await fails(h.ana, "POST", at("/refuels"), { quantityMilli: 1, amountCents: 6_000 }, 422, "REFUEL_AMOUNTS_MISMATCH");
  });

  it("RF-VEH-08 a (edición): cambiar uno rehace el precio o, si es el precio, el importe; reenviar lo mismo no cambia nada", async () => {
    const { at, refuel, home } = await garage();
    const { id } = await refuel({ quantityMilli: 40_000, unitPriceMillis: 1_459, amountCents: 5_840 });
    const patch = (body: unknown) => ok(h.ana, "PATCH", at(`/refuels/${id}`), body);
    expect(await patch({ quantityMilli: 40_000, amountCents: 5_840, unitPriceMillis: 1_459, isFullTank: true })).toMatchObject({ unitPriceMillis: 1_459, amountCents: 5_840 });
    expect(await h.activity(home, "vehicles.refuel.updated")).toHaveLength(0);
    expect(await patch({ amountCents: 6_000 })).toMatchObject({ quantityMilli: 40_000, unitPriceMillis: 1_500 });
    expect(await patch({ quantityMilli: 50_000 })).toMatchObject({ amountCents: 6_000, unitPriceMillis: 1_200 });
    expect(await patch({ unitPriceMillis: 1_000 })).toMatchObject({ quantityMilli: 50_000, amountCents: 5_000 });
    await fails(h.ana, "PATCH", at(`/refuels/${id}`), { quantityMilli: 50_000, unitPriceMillis: 1_000, amountCents: 9_000 }, 422, "REFUEL_AMOUNTS_MISMATCH");
    expect(await patch({ amountCents: null })).toMatchObject({ amountCents: null, unitPriceMillis: null, cost: null });
  });

  it("RF-VEH-08 b, RF-VEH-12 (tipo de recarga): solo las energías del vehículo, con la principal por defecto; el tipo de recarga, solo con electricidad", async () => {
    const home = await h.newHome();
    const hybrid = await garage({ fuelType: "PLUGIN_HYBRID_GASOLINE" }, home);
    const petrol = await garage({}, home);
    expect(await hybrid.refuel({ quantityMilli: 30_000 })).toMatchObject({ energyKind: "GASOLINE", chargeKind: null });
    const charge = await hybrid.refuel({ quantityMilli: 8_000, energyKind: "ELECTRICITY", chargeKind: "PUBLIC_AC" });
    expect(charge).toMatchObject({ energyKind: "ELECTRICITY", chargeKind: "PUBLIC_AC" });
    await fails(h.ana, "POST", petrol.at("/refuels"), { quantityMilli: 1_000, energyKind: "ELECTRICITY" }, 422, "ENERGY_NOT_ALLOWED");
    await fails(h.ana, "POST", petrol.at("/refuels"), { quantityMilli: 1_000, chargeKind: "HOME" }, 422, "VALIDATION_ERROR");
    await fails(h.ana, "PATCH", hybrid.at(`/refuels/${charge.id}`), { energyKind: "DIESEL" }, 422, "ENERGY_NOT_ALLOWED");
    expect(await ok(h.ana, "PATCH", hybrid.at(`/refuels/${charge.id}`), { energyKind: "GASOLINE" })).toMatchObject({ energyKind: "GASOLINE", chargeKind: null });
    expect((await ok(h.ana, "GET", hybrid.at("/refuels?energyKind=ELECTRICITY"))).items).toEqual([]);
    const trailer = await garage({ type: "TRAILER" }, home);
    await fails(h.ana, "POST", trailer.at("/refuels"), { quantityMilli: 1_000 }, 409, "SECTION_DISABLED");
  });

  // -------------------------------------------------------------------------------------
  // Consumo

  it("RF-VEH-10 a a e, RF-VEH-08 c: de lleno a lleno, con parciales, apuntes desordenados y cambio de cuentakilómetros", async () => {
    const { at, refuel, read } = await garage();
    const segments = async (query = "") => (await ok(h.ana, "GET", at(`/consumption${query}`))).energies[0];
    // Se apuntan del revés: el orden es el de las fechas.
    const third = await refuel({ refuelDate: day(-40), odometerKm: 11_100, quantityMilli: 20_000, amountCents: 3_000 });
    const second = await refuel({ refuelDate: day(-50), odometerKm: 10_600, quantityMilli: 38_400, amountCents: 6_000 });
    await refuel({ refuelDate: day(-60), odometerKm: 10_000, quantityMilli: 40_000, amountCents: 6_000 });
    const partial = await refuel({ refuelDate: day(-45), quantityMilli: 10_000, isFullTank: false });
    expect(await segments()).toMatchObject({
      energyKind: "GASOLINE",
      segments: [
        { refuelId: second.id, distanceKm: 600, quantityMilli: 38_400, consumptionMilliPer100Km: 6_400, costCentsPer100Km: 1_000 },
        { refuelId: third.id, distanceKm: 500, quantityMilli: 30_000, consumptionMilliPer100Km: 6_000, costCentsPer100Km: null },
      ],
      // (38,4 + 30) / 1.100 km, y no la media de 6,4 y 6.
      averageMilliPer100Km: 6_218,
      lastMilliPer100Km: 6_000,
      bestMilliPer100Km: 6_000,
      worstMilliPer100Km: 6_400,
      costCentsPer100Km: 1_000,
      totalQuantityMilli: 108_400,
      totalAmountCents: 15_000,
      // 150 € entre los 98,4 L que tienen importe.
      averageUnitPriceMillis: 1_524,
    });

    // Con otro cuentakilómetros, la distancia cuenta los dos.
    await ok(h.ana, "POST", at("/odometer-readings/replacement"), { readingDate: day(-30), previousFinalKm: 11_300, odometerKm: 0 });
    const fourth = await refuel({ refuelDate: day(-20), odometerKm: 200, quantityMilli: 24_000, amountCents: 3_600 });
    expect(fourth.segment).toEqual({ distanceKm: 400, quantityMilli: 24_000, consumptionMilliPer100Km: 6_000, costCentsPer100Km: 900 });

    // El tramo que se cierra en el periodo cuenta entero, aunque se abriera antes; la página tampoco lo corta.
    const recent = await segments(`?from=${day(-25)}&to=${today}`);
    expect(recent).toMatchObject({ segments: [{ refuelId: fourth.id, distanceKm: 400 }], averageMilliPer100Km: 6_000, totalQuantityMilli: 24_000, totalAmountCents: 3_600 });
    const [first] = (await ok(h.ana, "GET", at("/refuels?limit=1"))).items;
    expect(first).toMatchObject({ id: fourth.id, segment: { distanceKm: 400 } });
    expect((await ok(h.ana, "GET", at(""))).averageConsumption).toEqual([{ energyKind: "GASOLINE", averageMilliPer100Km: Math.round((92_400 * 100) / 1_500) }]);
    await fails(h.ana, "GET", at(`/consumption?from=${today}&to=${day(-1)}`), undefined, 422);

    // «Me faltó apuntar el anterior» invalida el que cierra y abre el siguiente; borrar el parcial recalcula.
    await ok(h.ana, "DELETE", at(`/refuels/${partial.id}`));
    expect((await ok(h.ana, "GET", at(`/refuels/${third.id}`))).segment).toMatchObject({ quantityMilli: 20_000, consumptionMilliPer100Km: 4_000 });
    expect(await ok(h.ana, "PATCH", at(`/refuels/${third.id}`), { missedPrevious: true })).toMatchObject({ segment: null });
    expect((await segments()).segments.map((segment: { refuelId: string }) => segment.refuelId)).toEqual([second.id, fourth.id]);
    await read(300, 0);
    expect((await segments()).segments).toHaveLength(2);
  });

  it("RF-VEH-10, RF-VEH-11 (cifras, sin gráficas): con dos energías cada una sobre la distancia total y el coste combinado es la suma", async () => {
    const { at, refuel } = await garage({ fuelType: "PLUGIN_HYBRID_GASOLINE" });
    for (const [days, km] of [[-20, 1_000], [-10, 2_000]] as const) {
      await refuel({ refuelDate: day(days), odometerKm: km, quantityMilli: 30_000, amountCents: 4_500 });
      await refuel({ refuelDate: day(days), odometerKm: km, quantityMilli: 100_000, amountCents: 2_000, energyKind: "ELECTRICITY" });
    }
    const consumption = await ok(h.ana, "GET", at("/consumption"));
    expect(consumption).toMatchObject({ from: null, to: null, currency: "EUR", combinedCostCentsPer100Km: 650, energies: [{ energyKind: "GASOLINE", averageMilliPer100Km: 3_000, costCentsPer100Km: 450 }, { energyKind: "ELECTRICITY", averageMilliPer100Km: 10_000, costCentsPer100Km: 200 }] });
    expect(consumption.months.reduce((sum: number, month: { amountCents: number }) => sum + month.amountCents, 0)).toBe(13_000);
  });

  // -------------------------------------------------------------------------------------
  // Costes

  it("RF-VEH-09, RF-VEH-39 a, c, d y f: el gasto nace con el repostaje, lo sigue en los dos sentidos y se va con él", async () => {
    const { at, refuel, home, id: vehicleId } = await garage();
    const ticket = await h.ana.upload(home);
    const created = await refuel({ quantityMilli: 40_000, amountCents: 6_000, receiptAttachmentIds: [ticket], cost: { paidByMemberId: home.berta } });
    expect(created).toMatchObject({ receiptAttachmentIds: [ticket], expenseNotCreated: null });
    const { cost, expense } = await expenseOf(created.id);
    expect(cost).toMatchObject({ status: "LINKED", amountCents: 6_000, subjectType: "vehicle", subjectId: vehicleId, categoryHint: "vehicle", description: "Repostaje · León" });
    expect(expense).toMatchObject({ amountCents: 6_000, paidByMemberId: home.berta, date: today });
    const linksOf = (refId: string) => integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refType", "=", "expense").where("refId", "=", refId).orderBy("position").execute();
    expect(await linksOf(expense?.id ?? "")).toEqual([{ attachmentId: ticket }]);

    // Desde el repostaje.
    const edited = await ok(h.ana, "PATCH", at(`/refuels/${created.id}`), { amountCents: 8_000, refuelDate: day(-1) });
    expect(edited.cost).toMatchObject({ status: "LINKED", amountCents: 8_000, date: day(-1) });
    expect((await expenseOf(created.id)).expense).toMatchObject({ id: expense?.id, amountCents: 8_000, date: day(-1), paidByMemberId: home.berta });

    // Desde Gastos: cambian el importe y el precio, no la fecha.
    await h.deliver(home);
    await ok(h.ana, "PATCH", `/api/v1/households/${home.id}/expenses/expenses/${expense?.id}`, { amountCents: 10_000, date: day(-5) });
    await h.deliver(home);
    expect(await ok(h.ana, "GET", at(`/refuels/${created.id}`))).toMatchObject({ amountCents: 10_000, unitPriceMillis: 2_500, refuelDate: day(-1), cost: { amountCents: 10_000, date: day(-5) } });

    // Un ticket que llega después va también al gasto.
    const late = await h.ana.upload(home);
    await ok(h.ana, "PATCH", at(`/refuels/${created.id}`), { receiptAttachmentIds: [ticket, late] });
    expect((await linksOf(expense?.id ?? "")).map((row) => row.attachmentId).sort()).toEqual([ticket, late].sort());

    expect((await sumCostsBySubject(await h.contextOf(h.ana, home), { moduleId: "vehicles", entityType: "vehicle", entityId: vehicleId })).totalCents).toBe((await ok(h.ana, "GET", at("/costs?all=true"))).totalCents);
    await ok(h.ana, "DELETE", at(`/refuels/${created.id}`));
    expect(await count("core_cost", home)).toBe(0);
    expect(await count("expenses_expense", home)).toBe(0);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refId", "=", created.id).execute()).toEqual([]);
  });

  it("RF-VEH-39 e y f (casos): quitar el importe quita el coste; borrar el gasto deja el importe, y borrar el repostaje puede conservarlo", async () => {
    const { at, refuel, home } = await garage();
    const { id } = await refuel({ quantityMilli: 40_000, amountCents: 6_000 });
    expect(await ok(h.ana, "PATCH", at(`/refuels/${id}`), { amountCents: null })).toMatchObject({ cost: null });
    expect([await count("core_cost", home), await count("expenses_expense", home)]).toEqual([0, 0]);
    // Al volver a tener importe, vuelve su coste, con lo que digan los ajustes.
    expect((await ok(h.ana, "PATCH", at(`/refuels/${id}`), { amountCents: 5_000 })).cost).toMatchObject({ status: "LINKED" });
    await ok(h.ana, "DELETE", `/api/v1/households/${home.id}/expenses/expenses/${(await expenseOf(id)).expense?.id}`);
    expect(await ok(h.ana, "GET", at(`/refuels/${id}`))).toMatchObject({ amountCents: 5_000, cost: { status: "DETACHED" } });

    const kept = await refuel({ quantityMilli: 10_000, amountCents: 1_500 });
    await ok(h.ana, "DELETE", at(`/refuels/${kept.id}`), { deleteExpense: false });
    expect([await count("core_cost", home), await count("expenses_expense", home)]).toEqual([1, 1]);
  });

  it("RF-VEH-09, RF-VEH-12 b, RF-VEH-39 b: una recarga en casa no pasa a Gastos salvo que se pida, y sin Gastos el coste existe igual", async () => {
    const { at, refuel, home } = await garage({ fuelType: "ELECTRIC" });
    const cents = { quantityMilli: 10_000, amountCents: 200 };
    const status = async (body: Record<string, unknown>) => (await h.costOf("refuel", (await refuel({ ...cents, ...body })).id))?.status;
    expect(await status({ chargeKind: "HOME" })).toBe("UNLINKED");
    expect(await status({ chargeKind: "HOME", cost: { createExpense: true } })).toBe("LINKED");
    expect(await status({ chargeKind: "PUBLIC_DC" })).toBe("LINKED");
    expect(await status({ cost: { createExpense: false } })).toBe("UNLINKED");
    await ok(h.ana, "PUT", home.V("/settings"), { createExpenseByDefault: { refuel: false, homeCharge: true } });
    expect(await status({ chargeKind: "HOME" })).toBe("LINKED");
    expect(await status({})).toBe("UNLINKED");
    expect((await h.costOf("refuel", (await refuel(cents)).id))?.description).toBe("Recarga · León");

    await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", home.id).where("moduleId", "=", "expenses").execute();
    const alone = await refuel({ ...cents, cost: { createExpense: true } });
    expect(await ok(h.ana, "GET", at(`/refuels/${alone.id}`))).toMatchObject({ amountCents: 200, cost: { status: "UNLINKED", amountCents: 200 } });
  });

  it("RF-VEH-39 c: si el gasto no admite el cambio, tampoco se guarda el repostaje; si no se pudo crear, se dice por qué", async () => {
    const { at, refuel, home } = await garage();
    const { id } = await refuel({ quantityMilli: 40_000, amountCents: 6_000, odometerKm: 1_000 });
    await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    await fails(h.ana, "PATCH", at(`/refuels/${id}`), { amountCents: 7_000, odometerKm: 2_000 }, 409, "COST_LOCKED_SETTLING");
    expect(await ok(h.ana, "GET", at(`/refuels/${id}`))).toMatchObject({ amountCents: 6_000, odometerKm: 1_000 });
    await ok(h.ana, "PATCH", at(`/refuels/${id}`), { notes: "sin tocar el importe" });
    expect(await refuel({ quantityMilli: 10_000, amountCents: 1_500 })).toMatchObject({ amountCents: 1_500, expenseNotCreated: "POLICY" });
  });

  // -------------------------------------------------------------------------------------
  // Altas que se encolan

  it("RF-VEH-08 e, RNF-VEH-07: el mismo `id` con la misma entrada es el mismo repostaje, también a la vez, editado o con el vehículo archivado", async () => {
    const { at, home } = await garage();
    const body = { id: createId(), quantityMilli: 40_000, amountCents: 6_000, odometerKm: 1_000, station: "Repsol" };
    const replies = await Promise.all(Array.from({ length: 4 }, () => h.ana.send("POST", at("/refuels"), body)));
    expect(replies.map((reply) => reply.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(replies.map((reply) => reply.json.id))).toEqual(new Set([body.id]));
    const totals = async () => [await count("vehicles_refuel", home), await count("vehicles_odometer_reading", home), await count("core_cost", home), await count("expenses_expense", home), (await h.activity(home, "vehicles.refuel.recorded")).length];
    expect(await totals()).toEqual([1, 1, 1, 1, 1]);

    await ok(h.ana, "PATCH", at(`/refuels/${body.id}`), { station: "Cepsa" });
    expect(await ok(h.ana, "POST", at("/refuels"), body)).toMatchObject({ id: body.id, station: "Cepsa" });
    expect(await fails(h.ana, "POST", at("/refuels"), { ...body, amountCents: 6_100 }, 409, "CONFLICT")).toMatchObject({ data: { reason: "log-id-reused" } });
    // En otro vehículo, o en otro hogar, es otra alta.
    const sibling = await garage({}, home);
    await fails(h.ana, "POST", sibling.at("/refuels"), body, 409, "CONFLICT");
    expect(await fails(h.ana, "POST", (await garage()).at("/refuels"), body, 409, "CONFLICT")).toMatchObject({ data: { reason: "log-id-reused" } });
    await fails(h.ana, "POST", at("/refuels"), { ...body, id: "NO-VALE" }, 422, "VALIDATION_ERROR");

    await ok(h.ana, "POST", at("/archive"), {});
    expect(await ok(h.ana, "POST", at("/refuels"), body)).toMatchObject({ id: body.id, canUpdate: false });
    await fails(h.ana, "POST", at("/refuels"), { ...body, id: createId() }, 409, "VEHICLE_ARCHIVED");
    expect(await totals()).toEqual([1, 1, 1, 1, 1]);
  });

  it("RF-VEH-07 f (servidor), RNF-VEH-07: la lectura con `id` de cliente tampoco se duplica", async () => {
    const { at, home } = await garage();
    const body = { id: createId(), odometerKm: 5_000, readingDate: day(-1) };
    const replies = await Promise.all(Array.from({ length: 3 }, () => h.ana.send("POST", at("/odometer-readings"), body)));
    expect(replies.map((reply) => [reply.status, reply.json.id])).toEqual(Array.from({ length: 3 }, () => [201, body.id]));
    expect(await count("vehicles_odometer_reading", home)).toBe(1);
    expect(await fails(h.ana, "POST", at("/odometer-readings"), { ...body, odometerKm: 5_001 }, 409, "CONFLICT")).toMatchObject({ data: { reason: "log-id-reused" } });
    await fails(h.ana, "POST", (await garage()).at("/odometer-readings"), body, 409, "CONFLICT");
    await ok(h.ana, "POST", at("/archive"), {});
    expect((await ok(h.ana, "POST", at("/odometer-readings"), body)).id).toBe(body.id);
  });

  it("RNF-VEH-07: con la misma `Idempotency-Key` se repite la respuesta, avisos incluidos", async () => {
    const { at, home, read } = await garage();
    await read(100, -1);
    const send = () => h.ana.send("POST", at("/refuels"), { quantityMilli: 40_000, odometerKm: 90_000 }, { "idempotency-key": "clave-de-prueba-0123456789" });
    const [one, two] = [await send(), await send()];
    expect(one.json).toMatchObject({ warnings: ["ODOMETER_JUMP"] });
    expect(two.json).toEqual(one.json);
    expect(await count("vehicles_refuel", home)).toBe(1);
  });

  it("RF-VEH-09 b (servidor): el ticket que llega tarde se enlaza una vez, también al gasto, y repetirlo vale aun archivado", async () => {
    const { at, refuel, home } = await garage();
    const { id } = await refuel({ quantityMilli: 40_000, amountCents: 6_000 });
    const [ticket, other] = [await h.ana.upload(home), await h.ana.upload(home)];
    const add = (attachmentId: string, user = h.ana) => user.send("POST", at(`/refuels/${id}/attachments`), { attachmentId });
    const replies = await Promise.all([add(ticket), add(ticket)]);
    expect(replies.map((reply) => [reply.status, reply.json.receiptAttachmentIds])).toEqual([[200, [ticket]], [200, [ticket]]]);
    expect(await h.activity(home, "vehicles.refuel.updated")).toHaveLength(1);
    const links = await integrationDb().selectFrom("core_attachment_link").select(["refType", "role"]).where("attachmentId", "=", ticket).orderBy("refType").execute();
    expect(links).toEqual([{ refType: "expense", role: "receipt" }, { refType: "refuel", role: "receipt" }]);
    expect((await add(await h.ana.upload(await h.newHome()))).status).toBe(404);
    expect((await add(ticket, h.eva)).status).toBe(403);

    await ok(h.ana, "POST", at("/archive"), {});
    expect((await add(ticket)).status).toBe(200);
    expect((await add(other)).json).toMatchObject({ code: "VEHICLE_ARCHIVED" });
  });

  // -------------------------------------------------------------------------------------
  // Permisos, aislamiento y recordatorios

  it("RF-VEH-07, RF-VEH-08 (permisos): LIMITED apunta y corrige lo suyo; lo de otros, solo MEMBER o más", async () => {
    const { at, refuel, read } = await garage();
    const [hers, his] = [await refuel({ quantityMilli: 1_000 }, h.eva), await refuel({ quantityMilli: 2_000 }, h.carlos)];
    expect(hers).toMatchObject({ canUpdate: true, canDelete: true });
    const seen = (await ok(h.eva, "GET", at("/refuels"))).items;
    expect(new Map(seen.map((row: { id: string; canUpdate: boolean }) => [row.id, row.canUpdate]))).toEqual(new Map([[hers.id, true], [his.id, false]]));
    await ok(h.eva, "PATCH", at(`/refuels/${hers.id}`), { notes: "mío" });
    await fails(h.eva, "PATCH", at(`/refuels/${his.id}`), { notes: "x" }, 403, "FORBIDDEN");
    await fails(h.eva, "DELETE", at(`/refuels/${his.id}`), {}, 403, "FORBIDDEN");
    await ok(h.carlos, "PATCH", at(`/refuels/${hers.id}`), { notes: "de Eva" });
    await ok(h.eva, "DELETE", at(`/refuels/${hers.id}`));

    const [own, other] = [await read(100, -1, h.eva), await read(200, 0, h.carlos)];
    await ok(h.eva, "PATCH", at(`/odometer-readings/${own.id}`), { odometerKm: 110 });
    await fails(h.eva, "PATCH", at(`/odometer-readings/${other.id}`), { odometerKm: 210 }, 403, "FORBIDDEN");
    await fails(h.eva, "DELETE", at(`/odometer-readings/${other.id}`), {}, 403, "FORBIDDEN");
    await ok(h.eva, "DELETE", at(`/odometer-readings/${own.id}`));
    await ok(h.carlos, "DELETE", at(`/odometer-readings/${other.id}`));
  });

  it("RNF-VEH-03 y 04: lo de otro hogar, o de otro vehículo del mismo, responde 404 en todas las rutas", async () => {
    const mine = await garage();
    const sibling = await garage({}, mine.home);
    const foreign = await garage();
    const [refuel, reading] = [await sibling.refuel({ quantityMilli: 1_000, amountCents: 100 }), await sibling.read(100, 0)];
    const [farRefuel, farReading] = [await foreign.refuel({ quantityMilli: 1_000 }), await foreign.read(100, 0)];
    const attachmentId = await h.ana.upload(mine.home);
    const children = (refuelId: string, readingId: string) =>
      [
        ["GET", `/refuels/${refuelId}`, undefined],
        ["PATCH", `/refuels/${refuelId}`, { notes: "x" }],
        ["DELETE", `/refuels/${refuelId}`, {}],
        ["POST", `/refuels/${refuelId}/attachments`, { attachmentId }],
        ["PATCH", `/odometer-readings/${readingId}`, { odometerKm: 1 }],
        ["DELETE", `/odometer-readings/${readingId}`, {}],
      ] as const;
    // Hijo de otro vehículo, o de otro hogar, bajo un vehículo propio.
    for (const [method, path, body] of [...children(refuel.id, reading.id), ...children(farRefuel.id, farReading.id)]) await fails(h.ana, method, mine.at(path), body, 404, "NOT_FOUND");
    // El vehículo de otro hogar, bajo el propio.
    const far = (path: string) => mine.home.V(`/vehicles/${foreign.id}${path}`);
    for (const [method, path, body] of [
      ...children(farRefuel.id, farReading.id),
      ["GET", "/refuels", undefined],
      ["POST", "/refuels", { quantityMilli: 1_000 }],
      ["GET", "/odometer-readings", undefined],
      ["POST", "/odometer-readings", { odometerKm: 1 }],
      ["POST", "/odometer-readings/replacement", { odometerKm: 1, previousFinalKm: 1 }],
      ["GET", "/consumption", undefined],
    ] as const) await fails(h.ana, method, far(path), body, 404, "NOT_FOUND");
    await fails(h.ana, "POST", mine.at("/refuels"), { quantityMilli: 1_000, amountCents: 100, cost: { paidByMemberId: foreign.home.ana } }, 422);
    await fails(h.ana, "POST", mine.at("/refuels"), { quantityMilli: 1_000, receiptAttachmentIds: [await h.ana.upload(foreign.home)] }, 404);
    expect((await ok(h.ana, "GET", mine.at("/refuels"))).items).toEqual([]);
  });

  it("RF-VEH-07 e, RF-VEH-36 (con repostajes): apuntar kilómetros recalcula los planes sin duplicar su recordatorio", async () => {
    const { at, read, refuel } = await garage();
    await read(60_000, -100);
    const plan = await ok(h.ana, "POST", at("/service-plans"), { title: "Aceite", intervalKm: 15_000, baselineDate: day(-100), baselineOdometerKm: 60_000 });
    const planNow = async () => (await ok(h.ana, "GET", at("/service-plans"))).items[0];
    const pending = async () => (await h.reminders("servicePlan", plan.id)).filter((reminder) => reminder.status === "PENDING");
    expect(await planNow()).toMatchObject({ status: "OK", needsReadings: true });
    expect(await pending()).toEqual([]);

    const first = await refuel({ quantityMilli: 40_000, odometerKm: 70_000 });
    expect(await planNow()).toMatchObject({ status: "OK", remainingKm: 5_000, estimatedKmDueDate: day(50) });
    expect(await pending()).toMatchObject([{ dueDate: day(50) }]);
    await ok(h.ana, "PATCH", at(`/refuels/${first.id}`), { odometerKm: 74_200 });
    expect(await planNow()).toMatchObject({ status: "DUE_SOON", remainingKm: 800 });
    await refuel({ quantityMilli: 40_000, odometerKm: 75_001 });
    expect(await planNow()).toMatchObject({ status: "OVERDUE" });
    expect(await h.reminders("servicePlan", plan.id)).toHaveLength(1);
    expect((await ok(h.ana, "GET", at(""))).upcoming).toMatchObject([{ kind: "SERVICE", title: "Aceite", status: "OVERDUE" }]);
  });
});
