import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startVehiclesHarness, type Home, type User, type VehiclesHarness } from "./vehicles.harness";

// Ficha, garaje, conductores y archivado de Vehículos contra PostgreSQL REAL
// (docs/spec/05-vehiculos.md, apartados 3.1, 3.6 y 10). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("vehículos: ficha y garaje (PostgreSQL)", () => {
  let h: VehiclesHarness;
  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_vehicles");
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
  const garage = async (home: Home, query = "", user = h.ana): Promise<string[]> => (await ok(user, "GET", home.V(`/vehicles${query}`))).items.map((item: { name: string }) => item.name);
  const pending = async (id: string) => (await h.reminders("vehicle", id)).filter((reminder) => reminder.status === "PENDING");

  it("RF-VEH-01 a, b y e: con tipo y nombre basta; la matrícula se normaliza y queda en la actividad sin ella", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home, { plate: " 1234-bcd ", make: "Seat", modelYear: 2020, fiscalHorsepower: 11.52, quickFacts: { oilSpec: "5W-30" } });
    const vehicle = await ok(h.ana, "GET", home.V(`/vehicles/${id}`));
    expect(vehicle).toMatchObject({ type: "CAR", name: "León", plate: "1234BCD", make: "Seat", fuelType: "GASOLINE", tracksOdometer: true, fiscalHorsepower: 11.52, quickFacts: { oilSpec: "5W-30" }, status: "OK", drivers: [], isMine: false });
    expect(await garage(home)).toEqual(["León"]);
    const [entry] = await h.activity(home, "vehicles.vehicle.created");
    expect(entry).toMatchObject({ refType: "vehicle", refId: id, summaryParams: { name: "León" } });
    expect(JSON.stringify(entry)).not.toContain("1234BCD");
  });

  it("RF-VEH-01 c: dos vehículos sin archivar no comparten matrícula, ni al crear, ni al editar, ni a la vez", async () => {
    const home = await h.newHome();
    await h.newVehicle(home, { plate: "1234BCD" });
    await fails(h.ana, "POST", home.V("/vehicles"), { type: "CAR", name: "Otro", plate: "1234 bcd" }, 409, "VEHICLE_PLATE_TAKEN");
    const other = await h.newVehicle(home, { name: "Otro" });
    await fails(h.ana, "PATCH", home.V(`/vehicles/${other}`), { plate: "1234BCD" }, 409, "VEHICLE_PLATE_TAKEN");
    const both = await Promise.all(["A", "B"].map((name) => h.ana.send("POST", home.V("/vehicles"), { type: "CAR", name, plate: "9999ZZZ" })));
    expect(both.map((reply) => reply.status).sort()).toEqual([201, 409]);
    // En otro hogar, la misma matrícula vale.
    await h.newVehicle(await h.newHome(), { plate: "1234BCD" });
  });

  it("RF-VEH-01 d, RF-VEH-26 c: un bastidor sospechoso o una matrícula rara avisan y no impiden guardar", async () => {
    const home = await h.newHome();
    const created = await ok(h.ana, "POST", home.V("/vehicles"), { type: "CAR", name: "Raro", vin: "vsszzz5fzjr00000o", plate: "AB 123 CDE" });
    expect(created).toMatchObject({ vin: "VSSZZZ5FZJR00000O", plate: "AB123CDE" });
    expect(created.warnings.sort()).toEqual(["PLATE_FORMAT_UNUSUAL", "VIN_SUSPICIOUS"]);
    // Reenviar lo mismo ya no avisa; con el perfil genérico, ninguna matrícula es rara.
    expect((await ok(h.ana, "PATCH", home.V(`/vehicles/${created.id}`), { plate: "AB123CDE", vin: "VSSZZZ5FZJR00000O" })).warnings).toEqual([]);
    expect(await h.activity(home, "vehicles.vehicle.updated")).toEqual([]);
    await ok(h.ana, "PUT", home.V("/settings"), { countryProfile: "GENERIC" });
    expect((await ok(h.ana, "PATCH", home.V(`/vehicles/${created.id}`), { plate: "XX-1" })).warnings).toEqual([]);
  });

  it("RF-VEH-02: cada tipo nace con sus secciones, y cualquiera se activa a mano", async () => {
    const home = await h.newHome();
    const bike = await ok(h.ana, "POST", home.V("/vehicles"), { type: "BICYCLE", name: "Bici" });
    expect(bike).toMatchObject({ fuelType: "NONE", plate: null, tracksOdometer: false, tracksEnergy: false, hasInspection: false, hasInsurance: false, hasTax: false });
    expect(await ok(h.ana, "POST", home.V("/vehicles"), { type: "EBIKE", name: "Eléctrica", hasInsurance: true })).toMatchObject({ fuelType: "ELECTRIC", hasInsurance: true, hasInspection: false });
    await fails(h.ana, "POST", home.V("/vehicles"), { type: "BICYCLE", name: "Con km", currentOdometerKm: 10 }, 409, "SECTION_DISABLED");
    expect(await garage(home)).toEqual(["Bici", "Eléctrica"]);
    await fails(h.ana, "POST", home.V(`/vehicles/${bike.id}/odometer-readings`), { odometerKm: 10 }, 409, "SECTION_DISABLED");
    await ok(h.ana, "PATCH", home.V(`/vehicles/${bike.id}`), { tracksOdometer: true });
    await ok(h.ana, "POST", home.V(`/vehicles/${bike.id}/odometer-readings`), { odometerKm: 10 });
  });

  it("RF-VEH-07 (compra y kilómetros actuales): la compra es la primera lectura y sigue a la ficha; lo de hoy, una lectura manual", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home, { purchaseDate: day(-400), purchaseOdometerKm: 10_000, currentOdometerKm: 30_000 });
    const readings = async () => (await ok(h.ana, "GET", home.V(`/vehicles/${id}/odometer-readings`))).items.map((row: Record<string, unknown>) => [row["readingDate"], row["odometerKm"], row["source"], row["sourcePath"], row["canUpdate"]]);
    expect(await readings()).toEqual([[today, 30_000, "MANUAL", null, true], [day(-400), 10_000, "PURCHASE", `/vehicles/${id}`, false]]);
    expect(await ok(h.ana, "GET", home.V(`/vehicles/${id}`))).toMatchObject({ currentOdometerKm: 30_000, currentOdometerDate: today, purchaseOdometerKm: 10_000 });

    await fails(h.ana, "PATCH", home.V(`/vehicles/${id}`), { purchaseOdometerKm: 40_000 }, 422, "ODOMETER_INCONSISTENT");
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { purchaseOdometerKm: 12_000 });
    expect((await readings())[1]).toEqual([day(-400), 12_000, "PURCHASE", `/vehicles/${id}`, false]);
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { purchaseDate: null });
    expect(await readings()).toHaveLength(1);
    await fails(h.ana, "PATCH", home.V(`/vehicles/${id}`), { purchaseDate: day(30) }, 422);
  });

  it("RF-VEH-03 (sin averías): el garaje pone delante lo vencido, luego lo propio y por nombre, también entre páginas; los archivados, aparte", async () => {
    const home = await h.newHome();
    await h.newVehicle(home, { name: "Álamo" });
    await h.newVehicle(home, { name: "bici" });
    await h.newVehicle(home, { name: "Coche", drivers: [{ memberId: home.ana }] });
    await h.newVehicle(home, { name: "Zeta", nextInspectionDate: day(-3) });
    const gone = await h.newVehicle(home, { name: "Vendido" });
    await ok(h.ana, "POST", home.V(`/vehicles/${gone}/archive`), {});

    expect(await garage(home)).toEqual(["Zeta", "Coche", "Álamo", "bici"]);
    expect(await garage(home, "", h.berta)).toEqual(["Zeta", "Álamo", "bici", "Coche"]);
    expect(await garage(home, "?archived=true")).toEqual(["Vendido"]);
    const first = await ok(h.ana, "GET", home.V("/vehicles?limit=3"));
    expect(first.items).toHaveLength(3);
    expect(first.items[0]).toMatchObject({ status: "OVERDUE", overdueCount: 1, nextDue: { kind: "INSPECTION", title: "ITV", dueDate: day(-3) } });
    expect(await garage(home, `?limit=3&cursor=${first.nextCursor}`)).toEqual(["bici"]);
    expect(await garage(home, "?cursor=no-existe")).toEqual([]);
  });

  it("RF-VEH-33 a: «Míos» enseña solo los que conduce quien mira", async () => {
    const home = await h.newHome();
    await h.newVehicle(home, { name: "De Ana", drivers: [{ memberId: home.ana }] });
    await h.newVehicle(home, { name: "De Berta", drivers: [{ memberId: home.berta }] });
    expect(await garage(home, "?mine=true")).toEqual(["De Ana"]);
    expect(await garage(home, "?mine=true", h.berta)).toEqual(["De Berta"]);
    expect(await garage(home, "?mine=false")).toHaveLength(2);
  });

  it("RF-VEH-06 a (foto): se enlaza con el papel `avatar`, se cambia y se quita", async () => {
    const home = await h.newHome();
    const [one, two] = [await h.ana.upload(home), await h.ana.upload(home)];
    const id = await h.newVehicle(home, { photoAttachmentId: one });
    const photo = async () => (await ok(h.ana, "GET", home.V(`/vehicles/${id}`))).photoAttachmentId;
    expect(await photo()).toBe(one);
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { photoAttachmentId: two });
    expect(await photo()).toBe(two);
    expect(await integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role"]).where("refId", "=", id).execute()).toEqual([{ attachmentId: two, role: "avatar" }]);
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { photoAttachmentId: null });
    expect(await photo()).toBeNull();
  });

  it("RF-VEH-20, RF-VEH-34 a (ITV a mano): la fecha del perfil solo se sugiere; la confirmada crea UN aviso, que se mueve con ella", async () => {
    const home = await h.newHome();
    const registered = addToPlainDate(today, { years: -1 });
    const id = await h.newVehicle(home, { firstRegistrationDate: registered });
    const suggested = addToPlainDate(registered, { years: 4 });
    expect(await ok(h.ana, "GET", home.V(`/vehicles/${id}`))).toMatchObject({ nextInspectionDate: null, nextInspectionSource: null, suggestedInspectionDate: suggested });
    expect(await pending(id)).toEqual([]);

    expect(await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { nextInspectionDate: suggested })).toMatchObject({ nextInspectionSource: "MANUAL", suggestedInspectionDate: null });
    expect(await pending(id)).toMatchObject([{ dueDate: suggested, kind: "vehicles.itv", leadTimes: [43_200, 10_080, 1_440] }]);
    // Otras escrituras no lo duplican.
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { name: "León rojo" });
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/odometer-readings`), { odometerKm: 1_000 });
    expect(await h.reminders("vehicle", id)).toHaveLength(1);

    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { nextInspectionDate: day(100) });
    expect((await pending(id)).map((reminder) => reminder.dueDate)).toEqual([day(100)]);
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { isInspectionExempt: true });
    expect(await pending(id)).toEqual([]);
    expect(await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { isInspectionExempt: false, nextInspectionDate: null })).toMatchObject({ nextInspectionSource: null, suggestedInspectionDate: suggested });
  });

  it("RF-VEH-32: solo miembros activos, con un principal; sus avisos van a ellos y al irse uno le sigue el más antiguo", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home, { nextInspectionDate: day(200) });
    const url = home.V(`/vehicles/${id}/drivers`);
    const put = async (drivers: unknown) => (await ok(h.ana, "PUT", url, { drivers })).drivers;
    expect((await pending(id))[0]?.assignees).toEqual([]);

    expect(await put([{ memberId: home.berta }, { memberId: home.carlos }, { memberId: home.eva }])).toEqual([{ memberId: home.berta, isPrimary: true }, { memberId: home.carlos, isPrimary: false }, { memberId: home.eva, isPrimary: false }]);
    expect((await pending(id))[0]?.assignees).toEqual([home.berta, home.carlos, home.eva].sort());
    const outsider = await h.newHome();
    await fails(h.ana, "PUT", url, { drivers: [{ memberId: outsider.ana }] }, 422);
    await fails(h.ana, "PUT", url, { drivers: [{ memberId: home.ana }, { memberId: home.ana }] }, 422);
    await fails(h.ana, "PUT", url, { drivers: [{ memberId: home.ana, isPrimary: true }, { memberId: home.berta, isPrimary: true }] }, 422);

    // Cambiar el principal no quita antigüedad a los demás.
    expect(await put([{ memberId: home.eva, isPrimary: true }, { memberId: home.carlos }, { memberId: home.berta }])).toEqual([{ memberId: home.eva, isPrimary: true }, { memberId: home.berta, isPrimary: false }, { memberId: home.carlos, isPrimary: false }]);
    await ok(h.ana, "DELETE", `/api/v1/households/${home.id}/members/${home.eva}`);
    await h.deliver(home);
    const after = await ok(h.ana, "GET", home.V(`/vehicles/${id}`));
    expect(after.drivers).toEqual([{ memberId: home.berta, isPrimary: true }, { memberId: home.carlos, isPrimary: false }]);
    expect((await pending(id))[0]?.assignees).toEqual([home.berta, home.carlos].sort());
    await fails(h.ana, "PUT", url, { drivers: [{ memberId: home.eva }] }, 422);
    expect(await put([])).toEqual([]);
  });

  it("RF-VEH-04 a, b y d (dato de la venta): archivar guarda la venta, calla los avisos, archiva sus documentos y deja la ficha en solo lectura", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home, { nextInspectionDate: day(60), currentOdometerKm: 50_000 });
    const refuel = await ok(h.ana, "POST", home.V(`/vehicles/${id}/refuels`), { quantityMilli: 40_000, amountCents: 6_000 });
    const document = await ok(h.ana, "POST", `/api/v1/households/${home.id}/documents`, { title: "Permiso", kind: "vehicles.registrationCertificate", subject: { moduleId: "vehicles", entityType: "vehicle", entityId: id }, expiresOn: day(90) });

    const sold = await ok(h.ana, "POST", home.V(`/vehicles/${id}/archive`), { reason: "SOLD", salePriceCents: 500_000, finalOdometerKm: 50_100 });
    expect(sold).toMatchObject({ archiveReason: "SOLD", disposalDate: today, salePriceCents: 500_000, currentOdometerKm: 50_100, upcoming: [], status: "OK" });
    expect(sold.archivedAt).not.toBeNull();
    expect(await pending(id)).toEqual([]);
    const documentRow = () => integrationDb().selectFrom("core_document").select("archivedAt").where("id", "=", document.id).executeTakeFirstOrThrow();
    expect((await documentRow()).archivedAt).not.toBeNull();

    // Se consulta, pero no se escribe.
    expect((await ok(h.ana, "GET", home.V(`/vehicles/${id}/refuels`))).items).toMatchObject([{ id: refuel.id, canUpdate: false, canDelete: false }]);
    for (const [method, path, body] of [
      ["PATCH", "", { name: "Otro" }],
      ["POST", "/archive", {}],
      ["PUT", "/drivers", { drivers: [] }],
      ["POST", "/odometer-readings", { odometerKm: 60_000 }],
      ["POST", "/odometer-readings/replacement", { previousFinalKm: 60_000, odometerKm: 0 }],
      ["POST", "/refuels", { quantityMilli: 1_000 }],
      ["PATCH", `/refuels/${refuel.id}`, { notes: "x" }],
      ["DELETE", `/refuels/${refuel.id}`, {}],
    ] as const) await fails(h.ana, method, home.V(`/vehicles/${id}${path}`), body, 409, "VEHICLE_ARCHIVED");

    // Vuelve con sus avisos y sus documentos, sin los datos de la venta ni su lectura.
    const back = await ok(h.ana, "POST", home.V(`/vehicles/${id}/restore`));
    expect(back).toMatchObject({ archivedAt: null, archiveReason: null, disposalDate: null, salePriceCents: null, currentOdometerKm: 50_000 });
    expect((await pending(id)).map((reminder) => reminder.dueDate)).toEqual([day(60)]);
    expect((await documentRow()).archivedAt).toBeNull();
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/restore`));
    expect(await h.activity(home, "vehicles.vehicle.restored")).toHaveLength(1);
  });

  it("RF-VEH-04 c, RF-VEH-01 c: un archivado libera su matrícula y no vuelve mientras la tenga otro", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home, { plate: "1234BCD" });
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/archive`), {});
    const heir = await h.newVehicle(home, { name: "Nuevo", plate: "1234BCD" });
    await fails(h.ana, "POST", home.V(`/vehicles/${id}/restore`), {}, 409, "VEHICLE_PLATE_TAKEN");
    await ok(h.ana, "PATCH", home.V(`/vehicles/${heir}`), { plate: null });
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/restore`));
  });

  it("RF-VEH-07b, RF-VEH-14: la ficha estima el uso con las lecturas y, si no bastan, con lo declarado", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home);
    const usage = async () => (await ok(h.ana, "GET", home.V(`/vehicles/${id}`))).usage;
    expect(await usage()).toBeNull();
    await ok(h.ana, "PATCH", home.V(`/vehicles/${id}`), { estimatedAnnualKm: 12_000 });
    expect(await usage()).toEqual({ annualKm: 12_000, source: "DECLARED" });
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/odometer-readings`), { readingDate: day(-100), odometerKm: 1_000 });
    await ok(h.ana, "POST", home.V(`/vehicles/${id}/odometer-readings`), { odometerKm: 3_000 });
    expect(await usage()).toEqual({ annualKm: 7_300, source: "READINGS" });
  });

  it("RF-VEH-01, RF-VEH-04 (permisos): LIMITED solo mira la ficha; MEMBER la lleva entera", async () => {
    const home = await h.newHome();
    const id = await h.newVehicle(home);
    for (const [method, path, body] of [
      ["POST", "/vehicles", { type: "CAR", name: "x" }],
      ["PATCH", `/vehicles/${id}`, { name: "x" }],
      ["POST", `/vehicles/${id}/archive`, {}],
      ["POST", `/vehicles/${id}/restore`, {}],
      ["PUT", `/vehicles/${id}/drivers`, { drivers: [] }],
    ] as const) await fails(h.eva, method, home.V(path), body, 403, "FORBIDDEN");
    await ok(h.eva, "GET", home.V(`/vehicles/${id}`));
    await ok(h.carlos, "PATCH", home.V(`/vehicles/${id}`), { name: "Carlos" });
    await ok(h.carlos, "POST", home.V(`/vehicles/${id}/archive`), {});
    await ok(h.carlos, "POST", home.V(`/vehicles/${id}/restore`));
  });

  it("RNF-VEH-03: un vehículo, un miembro o un adjunto de otro hogar no existen aquí", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    const foreign = await h.newVehicle(other);
    for (const [method, path, body] of [
      ["GET", "", undefined],
      ["PATCH", "", { name: "x" }],
      ["POST", "/archive", {}],
      ["POST", "/restore", {}],
      ["PUT", "/drivers", { drivers: [] }],
    ] as const) await fails(h.ana, method, home.V(`/vehicles/${foreign}${path}`), body, 404, "NOT_FOUND");
    expect(await garage(home, `?cursor=${foreign}`)).toEqual([]);
    await fails(h.ana, "POST", home.V("/vehicles"), { type: "CAR", name: "x", photoAttachmentId: await h.ana.upload(other) }, 404);
    await fails(h.ana, "POST", home.V("/vehicles"), { type: "CAR", name: "x", drivers: [{ memberId: other.ana }] }, 422);
    expect(await garage(home)).toEqual([]);
  });
});
