import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { BillDetail, InterventionDetail } from "@fogarr/module-maintenance/contract";
import type { Contract, CostReport } from "@fogarr/module-maintenance/domain/types";
import { upload } from "@/core/attachments";
import { sumCostsBySubject } from "@/core/costs";
import type { HouseholdContext } from "@/core/kernel";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { getBill, updateBill } from "@/modules/maintenance/server/bills.service";
import { getContract, updateContract } from "@/modules/maintenance/server/contracts.service";
import { getCostReport } from "@/modules/maintenance/server/reports.service";
import { startTasksHarness, type Home, type TasksHarness, type User } from "./maintenance-tasks.harness";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { withoutGenerated } from "@/core/testing/generated";

// Recibos (RF-MAN-47), su coste (RF-MAN-41) e informe de costes (RF-MAN-42), por la API HTTP y contra
// PostgreSQL REAL, con Gastos activo. Ana es OWNER; Berta, ADMIN; Carlos, MEMBER; Eva, LIMITED.

const PDF = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: recibos e informe de costes (PostgreSQL)", () => {
  let h: TasksHarness;
  beforeAll(async () => {
    h = await startTasksHarness("fogarr_man_reports");
  });
  afterAll(async () => {
    await h?.stop();
  });

  const today = () => todayIn("Europe/Madrid", new Date());
  const day = (days: number) => addToPlainDate(today(), { days });

  async function ok<T>(user: User, method: string, url: string, body?: unknown): Promise<T> {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBeLessThan(300);
    return reply.json as T;
  }
  async function fails(user: User, method: string, url: string, body: unknown, status: number, code?: string): Promise<void> {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBe(status);
    if (code) expect(reply.json.code).toBe(code);
  }
  const contractOf = async (home: Home, body: Record<string, unknown> = {}) => (await ok<Contract>(h.carlos, "POST", home.M("/contracts"), { kind: "ELECTRICITY", name: "Luz", ...body })).id;
  const bill = (home: Home, contractId: string, body: Record<string, unknown> = {}) => ok<BillDetail>(h.carlos, "POST", home.M(`/contracts/${contractId}/bills`), { issuedOn: today(), amountCents: 5000, ...body });
  const edit = (home: Home, id: string, body: Record<string, unknown>) => ok<BillDetail>(h.carlos, "PATCH", home.M(`/bills/${id}`), body);
  const contract = (home: Home, id: string, user = h.carlos) => ok<Contract>(user, "GET", home.M(`/contracts/${id}`));
  const costRow = (id: string) => integrationDb().selectFrom("core_cost").selectAll().where("sourceId", "=", id).executeTakeFirst();
  const expenses = (home: Home) => integrationDb().selectFrom("expenses_expense").selectAll().where("householdId", "=", home.id).orderBy("amountCents").execute();
  const stored = (id: string) => integrationDb().selectFrom("maintenance_contract_bill").selectAll().where("id", "=", id).executeTakeFirst();

  it("RF-MAN-47 (a y c): un recibo registra su coste con el contrato como sujeto y crea su gasto salvo que se pida que no", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home);
    const plain = await bill(home, contractId, { createExpense: false, periodStart: day(-60), periodEnd: day(-30), consumptionMilli: 12_345, consumptionUnit: "kWh", notes: "Lectura real" });
    expect(plain).toMatchObject({ contractId, contractName: "Luz", amountCents: 5000, consumptionMilli: 12_345, consumptionUnit: "kWh", currency: "EUR", createdByMemberId: home.carlos, cost: { amountCents: 5000, status: "UNLINKED" } });
    expect(await costRow(plain.id)).toMatchObject({ sourceType: "contractBill", subjectType: "contract", subjectId: contractId, categoryHint: "utilities", date: today(), description: "Luz" });
    expect(await expenses(home)).toEqual([]);

    // Sin decir nada, se crea (decisión del 2026-12-21).
    const file = (await upload(await h.contextOf(h.carlos, home), new File([PDF], "recibo.pdf", { type: "application/pdf" }))).id;
    const shared = await bill(home, contractId, { paidByMemberId: home.ana, invoiceAttachmentIds: [file] });
    expect(shared).toMatchObject({ attachmentCount: 1, cost: { status: "LINKED", paidByMemberId: home.ana } });
    const [expense] = await expenses(home);
    expect(expense).toMatchObject({ amountCents: 5000, paidByMemberId: home.ana, originType: "contractBill", originId: shared.id });
    // La factura pasa al gasto (un PDF, como adjunto; no como foto del ticket).
    expect(await integrationDb().selectFrom("core_attachment_link").select("refType").where("attachmentId", "=", file).where("refId", "=", expense?.id ?? "").execute()).toEqual([{ refType: "expense" }]);
    expect((await integrationDb().selectFrom("expenses_category").select("key").where("id", "=", expense?.categoryId ?? "").executeTakeFirstOrThrow()).key).toBe("utilities");
    // Editar sin decir nada no lo crea; «Añadir a Gastos» después, sí.
    expect(await edit(home, plain.id, { notes: "Corregida" })).toMatchObject({ cost: { status: "UNLINKED" } });
    expect(await expenses(home)).toHaveLength(1);
    expect(await edit(home, plain.id, { createExpense: true })).toMatchObject({ cost: { status: "LINKED" } });
    expect(await expenses(home)).toHaveLength(2);
    expect(await verifyHouseholdLedger(integrationDb(), home.id)).toEqual([]);
  });

  it("RF-MAN-47 (c): si el hogar no puede crear el gasto (saldando cuentas, Gastos desactivado o importe 0), el recibo se guarda sin él", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home);
    const household = () => integrationDb().updateTable("core_household").where("id", "=", home.id);
    await household().set({ status: "SETTLING" }).execute();
    const settling = await bill(home, contractId);
    expect(settling.cost).toMatchObject({ status: "UNLINKED", warning: { code: "COST_NOT_LINKED" } });
    await household().set({ status: "ACTIVE" }).execute();

    const module = () => integrationDb().updateTable("core_household_module").where("householdId", "=", home.id).where("moduleId", "=", "expenses");
    await module().set({ enabled: false }).execute();
    const disabled = await bill(home, contractId, { amountCents: 6000 });
    await module().set({ enabled: true }).execute();
    const zero = await bill(home, contractId, { amountCents: 0 });

    for (const saved of [settling, disabled, zero]) {
      expect(await stored(saved.id), saved.id).toBeDefined();
      expect(await costRow(saved.id)).toMatchObject({ status: "UNLINKED" });
    }
    expect(await expenses(home)).toEqual([]);
  });

  it("RF-MAN-47 (validación): consumo con su unidad o ninguno, y un periodo que no termina antes de empezar, también al editar", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home);
    const url = home.M(`/contracts/${contractId}/bills`);
    const base = { issuedOn: today(), amountCents: 1 };
    await fails(h.carlos, "POST", url, { ...base, consumptionMilli: 5 }, 422);
    await fails(h.carlos, "POST", url, { ...base, consumptionUnit: "m3" }, 422);
    await fails(h.carlos, "POST", url, { ...base, periodStart: day(0), periodEnd: day(-1) }, 422);
    await fails(h.carlos, "POST", url, { issuedOn: today() }, 400);
    const { id } = await bill(home, contractId, { periodStart: day(-30), consumptionMilli: 5, consumptionUnit: "m3" });
    await fails(h.carlos, "PATCH", home.M(`/bills/${id}`), { periodEnd: day(-31) }, 422);
    await fails(h.carlos, "PATCH", home.M(`/bills/${id}`), { consumptionUnit: null }, 422);
    expect(await edit(home, id, { consumptionMilli: null, consumptionUnit: null, periodEnd: day(-30) })).toMatchObject({ consumptionMilli: null, consumptionUnit: null, periodEnd: day(-30) });
    expect((await contract(home, contractId)).billCount).toBe(1);
  });

  it("RF-MAN-47 (b): la ficha trae los 12 últimos y el coste y el consumo por año; la lista pagina; un contrato de baja admite el último recibo", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home, { kind: "GAS", name: "Gas" });
    for (let month = 1; month <= 12; month += 1) await bill(home, contractId, { issuedOn: `2024-${String(month).padStart(2, "0")}-15`, amountCents: 1000 + month, consumptionMilli: 100, consumptionUnit: "m3" });
    await bill(home, contractId, { issuedOn: "2023-12-31", amountCents: 700, consumptionMilli: 5, consumptionUnit: "kWh" });
    await bill(home, contractId, { issuedOn: "2023-01-01", amountCents: 300, consumptionMilli: 5, consumptionUnit: "m3" });
    await ok(h.carlos, "POST", home.M(`/contracts/${contractId}/end`), { endedOn: "2025-01-10" });
    await bill(home, contractId, { issuedOn: "2025-01-15", amountCents: 50 });

    const seen = await contract(home, contractId);
    expect(seen.billCount).toBe(15);
    expect(seen.recentBills).toHaveLength(12);
    expect(seen.recentBills[0]?.issuedOn).toBe("2025-01-15");
    expect(seen.byYear).toEqual([
      { year: 2025, totalCents: 50, consumptionMilli: null, consumptionUnit: null },
      { year: 2024, totalCents: 12_078, consumptionMilli: 1200, consumptionUnit: "m3" },
      // Dos unidades distintas no se suman.
      { year: 2023, totalCents: 1000, consumptionMilli: null, consumptionUnit: null },
    ]);
    const pages: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: BillDetail[]; nextCursor: string | null } = await ok(h.carlos, "GET", home.M(`/contracts/${contractId}/bills?limit=4${cursor ? `&cursor=${cursor}` : ""}`));
      pages.push(...page.items.map((item) => item.issuedOn));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toHaveLength(15);
    expect(pages).toEqual([...pages].sort().reverse());
    const { totalCents } = await sumCostsBySubject(await h.contextOf(h.ana, home), { moduleId: "maintenance", entityType: "contract", entityId: contractId });
    expect(seen.byYear?.reduce((sum, item) => sum + item.totalCents, 0)).toBe(totalCents);
  });

  it("RF-MAN-41 (b, recibos): editar el importe o la fecha cambia el gasto; lo que el gasto ya no admite se rechaza entero", async () => {
    const home = await h.newHome();
    const { id } = await bill(home, await contractOf(home), { createExpense: true });
    expect(await edit(home, id, { amountCents: 6000, issuedOn: day(-3) })).toMatchObject({ amountCents: 6000, issuedOn: day(-3), cost: { amountCents: 6000, date: day(-3) } });
    expect(await expenses(home)).toMatchObject([{ amountCents: 6000, date: day(-3) }]);
    await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    await fails(h.carlos, "PATCH", home.M(`/bills/${id}`), { notes: "X", amountCents: 1 }, 409, "COST_LOCKED_SETTLING");
    await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", home.id).execute();
    expect(await stored(id)).toMatchObject({ amountCents: 6000, notes: null });
    // Guardar lo mismo no deja rastro.
    const { length } = await h.activity(home, "maintenance.contractBill.updated");
    await edit(home, id, { amountCents: 6000, issuedOn: day(-3), createExpense: false });
    expect(await h.activity(home, "maintenance.contractBill.updated")).toHaveLength(length);
    expect(withoutGenerated(JSON.stringify([...(await h.activity(home, "maintenance.contractBill.recorded")), ...(await h.activity(home, "maintenance.contractBill.updated"))]))).not.toMatch(/6000|5000|Luz/);
  });

  it("RF-MAN-41 (c, recibos): corregir el gasto actualiza el recibo aunque el evento llegue atrasado o repetido", async () => {
    const home = await h.newHome();
    const { id } = await bill(home, await contractOf(home), { createExpense: true });
    const [expense] = await expenses(home);
    const correct = (amountCents: number) => ok(h.ana, "PATCH", `/api/v1/households/${home.id}/expenses/expenses/${expense?.id}`, { amountCents });
    await correct(5200);
    // Reenviar el importe que se veía, con la corrección aún por llegar, no la deshace.
    expect(await edit(home, id, { amountCents: 5000, notes: "Pagado" })).toMatchObject({ notes: "Pagado", cost: { amountCents: 5200 } });
    const [stale] = (await h.outbox(home)).filter((row) => row.event === "core.cost.updated");
    await correct(5300);
    if (!stale) throw new Error("sin evento");
    await h.deliverRow(home, stale);
    expect((await stored(id))?.amountCents).toBe(5300);
    await h.deliver(home);
    await h.deliverRow(home, stale);
    expect((await stored(id))?.amountCents).toBe(5300);
    // En otro hogar, no toca nada.
    await integrationDb().updateTable("maintenance_contract_bill").set({ amountCents: 1 }).where("id", "=", id).execute();
    await h.deliverRow(await h.newHome(), stale);
    expect((await stored(id))?.amountCents).toBe(1);
  });

  it("RF-MAN-41 (d, recibos): borrar un recibo o su contrato borra costes, gastos y adjuntos; con `deleteExpense: false`, los gastos se quedan", async () => {
    const home = await h.newHome();
    const [first, second] = [await contractOf(home), await contractOf(home, { name: "Agua", kind: "WATER" })];
    const single = await bill(home, first, { createExpense: true, amountCents: 1 });
    await ok(h.carlos, "DELETE", home.M(`/bills/${single.id}`), {});
    expect([await costRow(single.id), await expenses(home)]).toEqual([undefined, []]);

    const file = (await upload(await h.contextOf(h.carlos, home), new File([PDF], "recibo.pdf", { type: "application/pdf" }))).id;
    const mine = [await bill(home, first, { createExpense: true, amountCents: 10, invoiceAttachmentIds: [file] }), await bill(home, first, { createExpense: true, amountCents: 20 }), await bill(home, first, { amountCents: 30 })];
    const others = [await bill(home, second, { createExpense: true, amountCents: 40 })];
    await ok(h.berta, "DELETE", home.M(`/contracts/${first}`), {});
    for (const { id } of mine) expect([await stored(id), await costRow(id)]).toEqual([undefined, undefined]);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refId", "=", mine[0]?.id ?? "").execute()).toEqual([]);
    expect((await expenses(home)).map((row) => row.amountCents)).toEqual([40]);
    await ok(h.berta, "DELETE", home.M(`/contracts/${second}`), { deleteExpense: false });
    expect(await costRow(others[0]?.id ?? "")).toBeUndefined();
    expect((await expenses(home)).map((row) => row.amountCents)).toEqual([40]);
    // Una línea por contrato en la actividad; la del recibo suelto, aparte.
    expect(await h.activity(home, "maintenance.contractBill.deleted")).toHaveLength(1);
    expect(await h.activity(home, "maintenance.contract.deleted")).toHaveLength(2);
    expect(await verifyHouseholdLedger(integrationDb(), home.id)).toEqual([]);
  });

  it("RF-MAN-47 (a la vez): borrar el contrato mientras se le apunta un recibo o se corrige su gasto no deja costes sueltos ni un 500", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home);
    const linked = [await bill(home, contractId, { createExpense: true, amountCents: 10 }), await bill(home, contractId, { createExpense: true, amountCents: 20 })];
    const rows = await expenses(home);
    const held = await holdInTransaction((trx) => trx.selectFrom("maintenance_contract").select("id").where("id", "=", contractId).forUpdate().execute());
    const removing = h.berta.send("DELETE", home.M(`/contracts/${contractId}`), {});
    await waitForLockWaiters(1);
    const late = h.carlos.send("POST", home.M(`/contracts/${contractId}/bills`), { issuedOn: today(), amountCents: 30 });
    await waitForLockWaiters(2);
    await held.release();
    const edits = rows.map((row) => h.ana.send("PATCH", `/api/v1/households/${home.id}/expenses/expenses/${row.id}`, { amountCents: 99 }));
    const editing = linked.map((item) => h.carlos.send("PATCH", home.M(`/bills/${item.id}`), { amountCents: 77 }));
    const replies = await Promise.all([removing, late, ...edits, ...editing]);
    expect(replies.filter((reply) => reply.status >= 500).map((reply) => reply.text)).toEqual([]);
    expect(replies[0]?.status).toBe(200);
    expect(await integrationDb().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
    expect(await verifyHouseholdLedger(integrationDb(), home.id)).toEqual([]);
  });

  it("RF-MAN-47 y RF-MAN-42 (permisos): LIMITED no ve recibos ni el informe; sin permiso de costes no hay importes ni se escriben", async () => {
    const home = await h.newHome();
    const contractId = await contractOf(home, { amountCents: 777 });
    const { id } = await bill(home, contractId);
    for (const [method, rest, body] of [["GET", `/contracts/${contractId}/bills`], ["GET", `/bills/${id}`], ["POST", `/contracts/${contractId}/bills`, { issuedOn: today(), amountCents: 1 }], ["PATCH", `/bills/${id}`, { notes: "X" }], ["DELETE", `/bills/${id}`, {}], ["GET", "/reports/costs?groupBy=year"]] as const) {
      await fails(h.eva, method, home.M(rest), body, 403);
    }
    // Ningún rol lee contratos sin leer costes; la regla se comprueba con un contexto recortado.
    const full = await h.contextOf(h.carlos, home);
    const COSTS = "maintenance.intervention.readCosts";
    const blind: HouseholdContext = { ...full, can: (key) => key !== COSTS && full.can(key), denial: (key) => (key === COSTS ? "role" : full.denial(key)) };
    const seen = await getContract(blind, { contractId }, h.t);
    expect(seen).toMatchObject({ amountCents: null, byYear: null, recentBills: [{ amountCents: null }] });
    expect(await getBill(blind, { householdId: home.id, billId: id }, h.t)).toMatchObject({ amountCents: null, cost: null });
    await expect(updateContract(blind, { householdId: home.id, contractId, amountCents: 1 }, h.t)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateBill(blind, { householdId: home.id, billId: id, amountCents: 1 }, h.t)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await updateBill(blind, { householdId: home.id, billId: id, notes: "Ok" }, h.t)).toMatchObject({ notes: "Ok", amountCents: null });
  });

  it("RF-MAN-42 (a): los totales son la suma de los trabajos y los recibos del filtro, y coinciden con la lista y con los costes del núcleo", async () => {
    const home = await h.newHome();
    const pueblo = (await ok<{ id: string }>(h.ana, "POST", home.M("/properties"), { name: "Pueblo" })).id;
    const caldera = await h.newAsset(home, "Caldera", { categoryKey: "boiler", purchasePriceCents: 999_999 });
    const termo = await h.newAsset(home, "Termo", { categoryKey: "waterHeater", propertyId: pueblo });
    const work = (body: Record<string, unknown>, cents?: number) =>
      ok<InterventionDetail>(h.carlos, "POST", home.M("/interventions"), { title: "Trabajo", ...body, ...(cents === undefined ? {} : { cost: { amountCents: cents, createExpense: false } }) });
    await work({ assetId: caldera, performedOn: "2024-12-31" }, 9000);
    await work({ assetId: caldera, performedOn: "2025-01-01" }, 1000);
    await work({ assetId: termo, performedOn: "2025-06-01" }, 500);
    await work({ performedOn: "2025-06-02" }, 200);
    await work({ performedOn: "2025-06-03" });
    await work({ performedOn: "2025-06-03" }, 0);
    const [luz, agua] = [await contractOf(home), await contractOf(home, { kind: "WATER", name: "Agua", propertyId: pueblo })];
    await bill(home, luz, { issuedOn: "2024-12-31", amountCents: 3000 });
    await bill(home, luz, { issuedOn: "2025-02-01", amountCents: 4000 });
    await bill(home, agua, { issuedOn: "2025-02-01", amountCents: 600 });
    // Otro hogar con lo suyo.
    const other = await h.newHome();
    await bill(other, await contractOf(other), { amountCents: 88_888 });

    const report = (query: string) => ok<CostReport>(h.carlos, "GET", home.M(`/reports/costs?${query}`));
    expect(await report("groupBy=asset")).toEqual({
      currency: "EUR",
      totalCents: 18_300,
      rows: [
        { key: caldera, label: "Caldera", interventionsCents: 10_000, billsCents: 0, allocatedCents: 0, totalCents: 10_000 },
        { key: "contracts", label: "Contratos y recibos", interventionsCents: 0, billsCents: 7600, allocatedCents: 0, totalCents: 7600 },
        { key: termo, label: "Termo", interventionsCents: 500, billsCents: 0, allocatedCents: 0, totalCents: 500 },
        { key: "none", label: "Sin elemento", interventionsCents: 200, billsCents: 0, allocatedCents: 0, totalCents: 200 },
      ],
    });
    const byCategory = await report("groupBy=category");
    expect(byCategory.rows.map((row) => [row.key, row.label, row.totalCents])).toEqual([["boiler", "Caldera", 10_000], ["contracts", "Contratos y recibos", 7600], ["waterHeater", "Termo", 500], ["none", "Sin elemento", 200]]);
    expect((await report("groupBy=year")).rows).toEqual([
      { key: "2025", label: "2025", interventionsCents: 1700, billsCents: 4600, allocatedCents: 0, totalCents: 6300 },
      { key: "2024", label: "2024", interventionsCents: 9000, billsCents: 3000, allocatedCents: 0, totalCents: 12_000 },
    ]);
    const byProperty = await report("groupBy=property");
    expect(byProperty.rows.map((row) => [row.key, row.interventionsCents, row.billsCents])).toEqual([[home.propertyId, 10_200, 7000], [pueblo, 500, 600]]);
    expect(byProperty.rows[1]?.label).toBe("Pueblo");

    const ctx = await h.contextOf(h.ana, home);
    const subjects = [["asset", caldera], ["asset", termo], ["property", home.propertyId], ["property", pueblo], ["contract", luz], ["contract", agua]] as const;
    for (const filter of ["", `&propertyId=${pueblo}`, "&from=2025-01-01&to=2025-02-01", `&propertyId=${home.propertyId}&to=2024-12-31`]) {
      const totals = await Promise.all((["asset", "category", "year", "property"] as const).map((group) => report(`groupBy=${group}${filter}`)));
      expect(new Set(totals.map((item) => item.totalCents)).size, filter).toBe(1);
      const list = await ok<{ totalCostCents: number }>(h.carlos, "GET", home.M(`/interventions?limit=1${filter}`));
      expect(totals[0]?.rows.reduce((sum, row) => sum + row.interventionsCents, 0), filter).toBe(list.totalCostCents);
    }
    const sums = await Promise.all(subjects.map(([entityType, entityId]) => sumCostsBySubject(ctx, { moduleId: "maintenance", entityType, entityId })));
    expect(sums.reduce((sum, item) => sum + item.totalCents, 0)).toBe(18_300);

    // Los recibos exigen además leer contratos.
    const partial = { ...ctx, can: (key: string) => key !== "maintenance.contract.read" && ctx.can(key) };
    expect(await getCostReport(partial, { householdId: home.id, groupBy: "category" }, h.t)).toMatchObject({ totalCents: 10_700 });
    expect(await ok<CostReport>(h.carlos, "GET", (await h.newHome()).M("/reports/costs?groupBy=year"))).toEqual({ currency: "EUR", rows: [], totalCents: 0 });
  });
});
