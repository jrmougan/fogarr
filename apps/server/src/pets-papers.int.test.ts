import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { refreshPet } from "@/modules/pets/server/reminders-sync";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Imprimibles, copia de pautas y carga en bloque contra PostgreSQL REAL (docs/spec/04-mascotas.md, apartados
// 3.3, 3.4 y 3.11). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: papeles y cargas (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_papers");
  });
  afterAll(() => h?.stop());

  const DAILY = [1, 2, 3, 4, 5, 6, 7];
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
  async function setup() {
    const home = await h.newHome();
    return { home, petId: await h.newPet(home) };
  }
  const plan = (home: Home, petId: string, body: object = {}) => ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "VACCINATION", name: "Vacuna A", intervalValue: 1, intervalUnit: "YEAR", ...body });
  const pending = async (id: string) => (await h.reminders("carePlan", id)).filter((reminder) => reminder.status === "PENDING");

  it("RF-MAS-35: copia pautas de otra mascota sin fechas ni avisos, solo del mismo hogar", async () => {
    const { home, petId } = await setup();
    const other = await setup();
    const from = await h.newPet(home, { name: "Sol" });
    const source = await plan(home, from, { isRequired: true, leadTimeDays: [10], notes: "Solo de Sol" });
    await ok(h.ana, "POST", home.P("/vaccinations"), { petId: from, administeredOn: today, name: "Vacuna A", carePlanId: source.id });
    const url = home.P("/care-plans/copy");
    const { items } = await ok(h.carlos, "POST", url, { petId, carePlanIds: [source.id] });
    expect(items).toMatchObject([{ petId, kind: "VACCINATION", name: "Vacuna A", intervalValue: 1, intervalUnit: "YEAR", isRequired: true, leadTimeDays: [10], notes: null, lastDoneOn: null, nextDueDate: null, isActive: true }]);
    expect(items[0].id).not.toBe(source.id);
    expect(await h.reminders("carePlan", items[0].id)).toEqual([]);
    expect(await pending(source.id)).toHaveLength(1);

    const foreign = await plan(other.home, other.petId);
    await fails(h.ana, "POST", url, { petId, carePlanIds: [source.id, foreign.id] }, 404);
    await fails(h.ana, "POST", url, { petId, carePlanIds: [items[0].id] }, 422);
    await fails(h.ana, "POST", url, { petId: other.petId, carePlanIds: [source.id] }, 404);
    await fails(h.eva, "POST", url, { petId, carePlanIds: [source.id] }, 403);
    expect((await ok(h.ana, "GET", home.P(`/care-plans?petId=${petId}`))).items).toHaveLength(1);
  });

  it("RF-MAS-24: la carga en bloque entra entera o no entra", async () => {
    const { home, petId } = await setup();
    const url = home.P("/vaccinations/bulk");
    const good = { administeredOn: day(-400), name: "Vacuna A" };
    const foreignPlan = await plan(home, await h.newPet(home, { name: "Sol" }));
    for (const [bad, status] of [[{ ...good, administeredOn: day(2) }, 422], [{ ...good, validUntilDate: day(-500) }, 422], [{ ...good, name: "" }, 400], [{ ...good, carePlanId: foreignPlan.id }, 404]] as const) await fails(h.ana, "POST", url, { petId, items: [good, bad] }, status);
    await fails(h.eva, "POST", url, { petId, items: [good] }, 403);
    expect((await ok(h.ana, "GET", home.P(`/vaccinations?petId=${petId}`))).items).toEqual([]);
    const { items } = await ok(h.ana, "POST", url, { petId, items: [good, { ...good, administeredOn: day(-30), productName: "Producto A", batchNumber: "L1", validUntilDate: day(300) }] });
    expect(items).toMatchObject([{ administeredOn: day(-400) }, { administeredOn: day(-30), productName: "Producto A", batchNumber: "L1" }]);
    expect(JSON.stringify(await h.activity(home, "pets.vaccination.recorded"))).not.toContain("Producto A");
  });

  it("RF-MAS-24 (avisos): el historial no crea avisos de fechas pasadas, tampoco el repaso; uno al día sí avisa", async () => {
    const { home, petId } = await setup();
    const [old, current] = [await plan(home, petId), await plan(home, petId, { name: "Vacuna B" })];
    await ok(h.ana, "POST", home.P("/vaccinations/bulk"), {
      petId,
      items: [
        { administeredOn: day(-900), name: "Vacuna A", carePlanId: old.id },
        { administeredOn: day(-500), name: "Vacuna A", carePlanId: old.id },
        { administeredOn: day(-100), name: "Vacuna B", carePlanId: current.id },
      ],
    });
    const due = addToPlainDate(day(-500), { years: 1 });
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${old.id}`))).toMatchObject({ lastDoneOn: day(-500), nextDueDate: due });
    await h.source(home).db.transaction((tx) => refreshPet({ ...h.source(home), db: tx }, petId));
    expect(await pending(old.id)).toEqual([]);
    expect(await pending(current.id)).toHaveLength(1);
    // En la ficha sí se ve que está vencida.
    expect((await ok(h.ana, "GET", home.P(`/upcoming?petId=${petId}`))).items).toMatchObject([{ id: `carePlan:${old.id}`, status: "OVERDUE" }]);
  });

  /** Una mascota con algo de todo lo que sale en los papeles. */
  async function full() {
    const { home, petId } = await setup();
    const post = (rest: string, body: object) => ok(h.ana, "POST", home.P(rest), { petId, ...body });
    await post("/vaccinations", { administeredOn: today, name: "Vacuna A" });
    await post("/dewormings", { type: "EXTERNAL" });
    await post("/medications", { name: "Pastilla A", schedule: "AS_NEEDED" });
    const ended = await post("/medications", { name: "Pastilla B", schedule: "AS_NEEDED" });
    await ok(h.ana, "POST", home.P(`/medications/${ended.id}/finish`), {});
    await post("/diets", { foodName: "Pienso A", foodType: "DRY" });
    await post("/care-tasks", { kind: "WALK", title: "Paseo", daysOfWeek: DAILY, timesOfDay: ["08:00"] });
    await post("/care-tasks", { petId: null, kind: "FEEDING", title: "Agua", daysOfWeek: DAILY, timesOfDay: ["09:00"] });
    await post("/care-tasks", { petId: await h.newPet(home, { name: "Sol" }), kind: "WALK", title: "Paseo de Sol", daysOfWeek: DAILY, timesOfDay: ["08:00"] });
    await ok(h.ana, "POST", home.P("/insurance-policies"), { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId], policyNumber: "A-1", claimsPhone: "600000000", premiumCents: 98_765 });
    await post("/visits", { status: "COMPLETED", visitDate: today, cost: { amountCents: 98_765 } });
    return { home, petId };
  }

  it("RF-MAS-23 (datos): la cartilla lleva vacunas, desparasitaciones y tratamientos vigentes, sin costes", async () => {
    const { home, petId } = await full();
    const record = await ok(h.eva, "GET", home.P(`/pets/${petId}/health-record`));
    expect(record).toMatchObject({ pet: { id: petId, name: "Nube" }, vaccinations: [{ name: "Vacuna A" }], dewormings: [{ type: "EXTERNAL" }], truncated: false });
    expect(record.medications.map((item: { name: string }) => item.name)).toEqual(["Pastilla A"]);
    expect(withoutGenerated(JSON.stringify(await ok(h.ana, "GET", home.P(`/pets/${petId}/health-record`))))).not.toContain("98765");
    await fails(h.ana, "GET", (await h.newHome()).P(`/pets/${petId}/health-record`), {}, 404);
  });

  it("RF-MAS-23 (datos, muchas): la cartilla trae todas las páginas", async () => {
    const { home, petId } = await setup();
    for (let batch = 0; batch < 2; batch += 1) await ok(h.ana, "POST", home.P("/vaccinations/bulk"), { petId, items: Array.from({ length: 75 }, (_, index) => ({ administeredOn: day(-index), name: "Vacuna A" })) });
    const record = await ok(h.ana, "GET", home.P(`/pets/${petId}/health-record`));
    expect(new Set(record.vaccinations.map((item: { id: string }) => item.id)).size).toBe(150);
    expect(record.truncated).toBe(false);
  });

  it("RF-MAS-122 (datos): la ficha para cuidadores lleva dieta, rutinas, medicación y seguro, sin costes, y solo lo que el miembro ve", async () => {
    const { home, petId } = await full();
    const url = home.P(`/pets/${petId}/care-sheet`);
    const sheet = await ok(h.ana, "GET", url);
    expect(sheet).toMatchObject({ pet: { id: petId }, diet: { foodName: "Pienso A" }, medications: [{ name: "Pastilla A" }], insurance: [{ insurerName: "Aseguradora A", policyNumber: "A-1", claimsPhone: "600000000" }] });
    expect(sheet.careTasks.map((task: { title: string }) => task.title).sort()).toEqual(["Agua", "Paseo"]);
    expect(withoutGenerated(JSON.stringify(sheet))).not.toContain("98765");
    // LIMITED ve la salud pero no el seguro.
    expect(await ok(h.eva, "GET", url)).toMatchObject({ medications: [{ name: "Pastilla A" }], insurance: [] });
    // Sin `pets.health.read` no sale la medicación.
    const ctx = await h.contextOf(h.ana, home);
    const { getCareSheet } = await import("@/modules/pets/server/printables.service");
    const blind = { ...ctx, can: (permission: string) => permission !== "pets.health.read" && ctx.can(permission) };
    const hidden = await getCareSheet(blind, { householdId: home.id, petId }, h.t);
    expect(hidden.medications).toEqual([]);
    expect(JSON.stringify(hidden)).not.toContain("Pastilla A");
    expect(await integrationDb().selectFrom("pets_medication").select("id").where("petId", "=", petId).execute()).toHaveLength(2);
  });
});
