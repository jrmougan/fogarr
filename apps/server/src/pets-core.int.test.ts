import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { petsExporter } from "@/modules/pets/server/export";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Fichas, estados, permisos, aislamiento, agenda y exportación de Mascotas contra PostgreSQL REAL
// (docs/spec/04-mascotas.md, apartados 3.1, 3.11 y 11). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: fichas (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_core");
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
  const names = async (home: Home, query = ""): Promise<string[]> => (await ok(h.ana, "GET", home.P(`/pets${query}`))).items.map((item: { name: string }) => item.name);
  const get = (home: Home, id: string, user = h.ana) => ok(user, "GET", home.P(`/pets/${id}`));
  const pending = async (type: string, id: string) => (await h.reminders(type, id)).filter((reminder) => reminder.status === "PENDING");

  it("RF-MAS-01 a y b: con nombre y especie basta; la lista va por nombre, paginada, y lo dado de alta queda en la actividad", async () => {
    const home = await h.newHome();
    const id = await h.newPet(home, { name: "Zar" });
    await h.newPet(home, { name: "Álamo" });
    await h.newPet(home, { name: "bruma" });
    expect(await names(home)).toEqual(["Álamo", "bruma", "Zar"]);
    const first = await ok(h.ana, "GET", home.P("/pets?limit=2"));
    expect(await names(home, `?limit=2&cursor=${first.nextCursor}`)).toEqual(["Zar"]);
    expect(await names(home, "?cursor=no-existe")).toEqual([]);
    expect(await get(home, id)).toMatchObject({ name: "Zar", speciesKey: "dog", speciesName: "Perro", sex: "UNKNOWN", status: "ACTIVE", isNeutered: null, nextCare: null, overdueCount: 0, upcoming: [], activeMedications: [], weightGrams: null });
    expect((await h.activity(home, "pets.pet.created")).find((entry) => entry.refId === id)).toMatchObject({ refType: "pet", summaryParams: { pet: "Zar" } });
  });

  it("RF-MAS-02 b: con «otra» hay que decir cuál, y al cambiar de especie se olvida", async () => {
    const home = await h.newHome();
    await fails(h.ana, "POST", home.P("/pets"), { name: "Rara", speciesKey: "other" }, 422);
    await fails(h.ana, "POST", home.P("/pets"), { name: "Rara", speciesKey: "dragon" }, 400);
    const id = await h.newPet(home, { name: "Rara", speciesKey: "other", speciesCustom: "Erizo" });
    expect(await get(home, id)).toMatchObject({ speciesName: "Erizo", speciesCustom: "Erizo" });
    await fails(h.ana, "PATCH", home.P(`/pets/${id}`), { speciesCustom: null }, 422);
    expect(await ok(h.ana, "PATCH", home.P(`/pets/${id}`), { speciesKey: "cat" })).toMatchObject({ speciesName: "Gato", speciesCustom: null });
  });

  it("RF-MAS-03 (sin la edad): el nacimiento es una fecha civil que no puede ser futura", async () => {
    const home = await h.newHome();
    await fails(h.ana, "POST", home.P("/pets"), { name: "Nube", speciesKey: "dog", birthDate: day(1) }, 422);
    const id = await h.newPet(home, { birthDate: "2020-02-29", isBirthDateApproximate: true });
    expect(await get(home, id)).toMatchObject({ birthDate: "2020-02-29", isBirthDateApproximate: true });
  });

  it("RF-MAS-04 a y b: el microchip se normaliza y no se repite en el hogar, tampoco con dos altas a la vez; en otro hogar sí vale", async () => {
    const home = await h.newHome();
    const id = await h.newPet(home, { microchipNumber: "941 000-012 345 678" });
    expect((await get(home, id)).microchipNumber).toBe("941000012345678");
    await fails(h.ana, "POST", home.P("/pets"), { name: "Copia", speciesKey: "dog", microchipNumber: "941000012345678" }, 409, "PET_MICROCHIP_DUPLICATED");
    const other = await h.newPet(home, { name: "Otra" });
    await fails(h.ana, "PATCH", home.P(`/pets/${other}`), { microchipNumber: "941000012345678" }, 409, "PET_MICROCHIP_DUPLICATED");
    await fails(h.ana, "PATCH", home.P(`/pets/${other}`), { microchipNumber: "12345" }, 422);
    const both = await Promise.all(["A", "B"].map((name) => h.ana.send("POST", home.P("/pets"), { name, speciesKey: "dog", microchipNumber: "AAA000000001" })));
    expect(both.map((reply) => reply.status).sort()).toEqual([201, 409]);
    await h.newPet(await h.newHome(), { microchipNumber: "941000012345678" });
    // El número no sale en la actividad.
    await ok(h.ana, "PATCH", home.P(`/pets/${other}`), { microchipNumber: "BBB000000001", allergies: "Alergia A" });
    const [entry] = await h.activity(home, "pets.pet.updated");
    expect(JSON.stringify(entry)).not.toMatch(/BBB000000001|Alergia A/);
  });

  it("RF-MAS-04 c y d: «Falta la identificación» sale solo en las especies de los ajustes", async () => {
    const home = await h.newHome();
    const dog = await h.newPet(home);
    const fish = await h.newPet(home, { name: "Pez", speciesKey: "fish" });
    expect((await get(home, dog)).missingIdentification).toBe(true);
    expect((await get(home, fish)).missingIdentification).toBe(false);
    await ok(h.ana, "PATCH", home.P("/settings"), { identificationRequiredSpecies: ["cat"] });
    expect((await get(home, dog)).missingIdentification).toBe(false);
  });

  it("RF-MAS-05 a y b: la foto se enlaza con el papel `avatar`; cambiarla o quitarla suelta la anterior", async () => {
    const home = await h.newHome();
    const [one, two] = [await h.ana.upload(home), await h.ana.upload(home)];
    const id = await h.newPet(home, { photoAttachmentId: one });
    expect((await get(home, id)).photoAttachmentId).toBe(one);
    await ok(h.ana, "PATCH", home.P(`/pets/${id}`), { photoAttachmentId: two });
    expect(await integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role"]).where("refId", "=", id).execute()).toEqual([{ attachmentId: two, role: "avatar" }]);
    expect((await ok(h.ana, "PATCH", home.P(`/pets/${id}`), { photoAttachmentId: null })).photoAttachmentId).toBeNull();
    expect((await h.ana.send("PATCH", home.P(`/pets/${id}`), { photoAttachmentId: await h.ana.upload(await h.newHome()) })).status).toBe(404);
  });

  it("RF-MAS-06 a, b y d: pesajes en gramos, de último a primero, con la variación del anterior también entre páginas", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const weigh = (weightGrams: number, measuredOn?: string) => ok(h.eva, "POST", home.P("/weights"), { petId, weightGrams, ...(measuredOn ? { measuredOn } : {}) });
    expect(await weigh(10_250, day(-20))).toMatchObject({ changeGrams: null, measuredOn: day(-20), canDelete: false });
    const last = await weigh(11_000);
    expect(last).toMatchObject({ measuredOn: today, changeGrams: 750 });
    // Uno olvidado, apuntado tarde.
    expect(await weigh(10_500, day(-10))).toMatchObject({ changeGrams: 250 });
    const list = await ok(h.ana, "GET", home.P(`/weights?petId=${petId}&limit=2`));
    expect(list.items.map((item: Record<string, unknown>) => [item["weightGrams"], item["changeGrams"]])).toEqual([[11_000, 500], [10_500, 250]]);
    expect((await ok(h.ana, "GET", home.P(`/weights?petId=${petId}&limit=2&cursor=${list.nextCursor}`))).items).toMatchObject([{ weightGrams: 10_250, changeGrams: null }]);
    expect(await get(home, petId)).toMatchObject({ weightGrams: 11_000, weighedOn: today });
    await fails(h.ana, "POST", home.P("/weights"), { petId, weightGrams: 0 }, 400);
    await fails(h.ana, "POST", home.P("/weights"), { petId, weightGrams: 10, measuredOn: day(5) }, 422);
    await fails(h.eva, "DELETE", home.P(`/weights/${last.id}`), {}, 403);
    await fails(h.carlos, "DELETE", home.P(`/weights/${last.id}`), {}, 403);
    await ok(h.berta, "DELETE", home.P(`/weights/${last.id}`));
    expect((await get(home, petId)).weightGrams).toBe(10_500);
  });

  it("RF-MAS-80, RF-MAS-81 y RF-MAS-82 (sin capturar la foto en el cliente): los papeles son del archivador, la póliza no la ve un LIMITED, avisan 30 y 7 días antes y la ficha enlaza pasaporte y cartilla", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const D = `/api/v1/households/${home.id}/documents`;
    const add = (kind: string, extra: Record<string, unknown> = {}) =>
      ok(h.ana, "POST", D, { title: `Papel ${kind}`, kind, subject: { moduleId: "pets", entityType: "pet", entityId: petId }, ...extra });
    const passport = await add("pets.passport", { expiresOn: day(60), attachmentIds: [await h.ana.upload(home), await h.ana.upload(home)] });
    const booklet = await add("pets.healthBooklet");
    const policy = await add("pets.insurancePolicy", { expiresOn: day(60) });
    for (const kind of ["pets.microchipCertificate", "pets.registration", "pets.pedigree", "pets.adoptionContract", "pets.license", "pets.labResult", "pets.prescription", "other"]) await add(kind);
    const seen = async (user: User) => (await ok(user, "GET", `${D}?limit=100`)).items.map((item: { id: string }) => item.id);
    expect(await seen(h.ana)).toHaveLength(11);
    expect(await seen(h.eva)).toHaveLength(10);
    await fails(h.eva, "GET", `${D}/${policy.id}`, undefined, 404);

    expect(await get(home, petId, h.eva)).toMatchObject({ passportDocumentId: passport.id, healthBookletDocumentId: booklet.id });
    const expiry = async () => integrationDb().selectFrom("core_reminder").select(["status", "dueDate", "leadTimes"]).where("householdId", "=", home.id).where("kind", "=", "core.document.expiry").where("refId", "=", passport.id).where("status", "=", "PENDING").execute();
    expect(await expiry()).toEqual([{ status: "PENDING", dueDate: day(60), leadTimes: [43_200, 10_080] }]);
    await ok(h.ana, "PATCH", `${D}/${passport.id}`, { expiresOn: null });
    expect(await expiry()).toEqual([]);
  });

  it("RF-MAS-07: fallecida deja de avisar, se cierra lo suyo y se archivan sus documentos; al volver solo vuelven los documentos", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "VACCINATION", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR", nextDueDate: day(20) });
    const visit = await ok(h.ana, "POST", home.P("/visits"), { petId, status: "SCHEDULED", visitDate: day(5), startTime: "10:00" });
    const seen = await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: day(-1), followUpDate: day(30) });
    const medication = await ok(h.ana, "POST", home.P("/medications"), { petId, name: "Pastilla A", schedule: "DAILY_TIMES", timesOfDay: ["09:00"] });
    const document = await ok(h.ana, "POST", `/api/v1/households/${home.id}/documents`, { title: "Papel A", kind: "pets.passport", subject: { moduleId: "pets", entityType: "pet", entityId: petId }, expiresOn: day(15) });
    expect(await get(home, petId)).toMatchObject({ passportDocumentId: document.id, activeMedications: [{ name: "Pastilla A" }] });
    expect(await pending("vetVisit", seen.id)).toHaveLength(1);

    // Perdida: todo sigue igual.
    expect(await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "LOST" })).toMatchObject({ status: "LOST", statusDate: today });
    expect(await pending("carePlan", plan.id)).toHaveLength(1);
    expect(await names(home)).toEqual(["Nube"]);

    const gone = await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "DECEASED", statusDate: day(-2) });
    expect(gone).toMatchObject({ status: "DECEASED", statusDate: day(-2), nextCare: null, upcoming: [], activeMedications: [], passportDocumentId: null });
    for (const [type, id] of [["carePlan", plan.id], ["vetVisit", visit.id], ["vetVisit", seen.id], ["medication", medication.id]]) expect(await pending(type, id), type).toEqual([]);
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${plan.id}`))).toMatchObject({ isActive: false, canUpdate: false });
    expect(await ok(h.ana, "GET", home.P(`/visits/${visit.id}`))).toMatchObject({ status: "CANCELLED" });
    expect([await names(home), await names(home, "?scope=FORMER"), await names(home, "?scope=ALL")]).toEqual([[], ["Nube"], ["Nube"]]);
    // El historial se consulta, y no admite cuidados nuevos.
    expect((await ok(h.ana, "GET", home.P(`/pets/${petId}/timeline`))).items).toHaveLength(3);
    await fails(h.ana, "POST", home.P("/weights"), { petId, weightGrams: 100 }, 409, "PET_NOT_ACTIVE");
    await fails(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta B", intervalValue: 1, intervalUnit: "DAY" }, 409, "PET_NOT_ACTIVE");
    await fails(h.ana, "PATCH", home.P(`/care-plans/${plan.id}`), { isActive: true }, 409, "PET_NOT_ACTIVE");

    expect(await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "ACTIVE" })).toMatchObject({ status: "ACTIVE", passportDocumentId: document.id });
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${plan.id}`))).toMatchObject({ isActive: false });
    for (const [type, id] of [["carePlan", plan.id], ["vetVisit", visit.id], ["vetVisit", seen.id], ["medication", medication.id]]) expect(await pending(type, id), type).toEqual([]);
    // Reactivar la pauta la devuelve a los avisos.
    await ok(h.ana, "PATCH", home.P(`/care-plans/${plan.id}`), { isActive: true });
    expect(await pending("carePlan", plan.id)).toMatchObject([{ dueDate: day(20) }]);
    expect((await h.activity(home, "pets.pet.statusChanged")).map((entry) => entry.summaryParams)).toEqual([{ pet: "Nube" }, { pet: "Nube" }, { pet: "Nube" }]);
  });

  it("RF-MAS-01 (responsable): cambiarlo pasa los avisos a la persona nueva; quitarlo, a todos", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home, { primaryCarerMemberId: home.carlos });
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta A", intervalValue: 1, intervalUnit: "MONTH", nextDueDate: day(10) });
    const assignees = async () => (await pending("carePlan", plan.id)).map((reminder) => reminder.assignees);
    expect(await assignees()).toEqual([[home.carlos]]);
    await ok(h.ana, "PATCH", home.P(`/pets/${petId}`), { primaryCarerMemberId: home.berta });
    expect(await assignees()).toEqual([[home.berta]]);
    await ok(h.ana, "PATCH", home.P(`/pets/${petId}`), { primaryCarerMemberId: null });
    expect(await assignees()).toEqual([[]]);
    await fails(h.ana, "PATCH", home.P(`/pets/${petId}`), { primaryCarerMemberId: "no-existe" }, 422);
  });

  it("RNF-MAS-13 (mascotas): 50 en casa como mucho, también con dos altas a la vez y al volver una", async () => {
    const home = await h.newHome();
    const gone = await h.newPet(home, { name: "Vuelve" });
    await ok(h.ana, "PUT", home.P(`/pets/${gone}/status`), { status: "REHOMED" });
    await integrationDb().insertInto("pets_pet").values(Array.from({ length: 49 }, (_, index) => ({ id: `${home.id}-${index}`, householdId: home.id, name: `M${index}`, speciesKey: "dog" }))).execute();
    const both = await Promise.all(["A", "B"].map((name) => h.ana.send("POST", home.P("/pets"), { name, speciesKey: "dog" })));
    expect(both.map((reply) => reply.status).sort()).toEqual([201, 422]);
    await fails(h.ana, "PUT", home.P(`/pets/${gone}/status`), { status: "ACTIVE" }, 422);
  });

  it("RF-MAS-60, RF-MAS-61 y RF-MAS-62 a: el veterinario habitual sale de la agenda, y la agenda sabe dónde se usa", async () => {
    const home = await h.newHome();
    const contactId = await h.newContact(home, "Clínica A");
    const petId = await h.newPet(home, { primaryVetContactId: contactId });
    expect((await get(home, petId)).primaryVetContact).toMatchObject({ id: contactId, name: "Clínica A", archived: false });
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, contactId });
    await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", contactId });
    await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "EXTERNAL", contactId });
    const usages = await ok(h.ana, "GET", `/api/v1/households/${home.id}/contacts/${contactId}/usages`);
    expect(usages).toMatchObject({ totalCount: 4, incomplete: false });
    expect(usages.groups[0].items.map((item: { ref: { entityType: string } }) => item.ref.entityType).sort()).toEqual(["deworming", "pet", "vaccination", "vetVisit"]);
    await fails(h.ana, "PATCH", home.P(`/pets/${petId}`), { primaryVetContactId: await h.newContact(await h.newHome(), "Ajena") }, 404);
  });

  it("RF-MAS-11: el cumpleaños sale en la agenda solo con fecha exacta, en casa y con el ajuste puesto; el 29 de febrero, el 28", async () => {
    const home = await h.newHome();
    await h.newPet(home, { name: "Exacta", birthDate: "2020-02-29" });
    await h.newPet(home, { name: "Más o menos", birthDate: "2020-02-20", isBirthDateApproximate: true });
    const gone = await h.newPet(home, { name: "Se fue", birthDate: "2020-02-21" });
    await ok(h.ana, "PUT", home.P(`/pets/${gone}/status`), { status: "REHOMED" });
    const birthdays = async (from: string, to: string) => (await ok(h.ana, "GET", `/api/v1/households/${home.id}/calendar?from=${from}&to=${to}`)).items.map((item: { date: string; title: string }) => [item.date, item.title]);
    expect(await birthdays("2027-02-01", "2027-03-31")).toEqual([["2027-02-28", "Cumpleaños de Exacta: 7 años"]]);
    expect(await birthdays("2028-02-01", "2028-03-31")).toEqual([["2028-02-29", "Cumpleaños de Exacta: 8 años"]]);
    expect(await birthdays("2020-02-01", "2020-03-31")).toEqual([]);
    await ok(h.ana, "PATCH", home.P("/settings"), { birthdayReminders: false });
    expect(await birthdays("2027-02-01", "2027-03-31")).toEqual([]);
  });

  it("RF-MAS-22 y RF-NUC-104 (agenda): lo ya hecho sale como hecho, sin decir qué ni por qué", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: day(-3), startTime: "10:30", reason: "SURGERY", diagnosis: "Diagnóstico A" });
    await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", administeredOn: day(-2) });
    await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "INTERNAL", administeredOn: day(-1) });
    const agenda = await ok(h.eva, "GET", `/api/v1/households/${home.id}/calendar?from=${day(-10)}&to=${today}`);
    expect(agenda.errors ?? []).toEqual([]);
    expect(agenda.items.map((item: Record<string, unknown>) => [item["date"], item["title"], item["done"]])).toEqual([
      [day(-3), "Veterinario · Nube", true],
      [day(-2), "Vacuna · Nube", true],
      [day(-1), "Desparasitación · Nube", true],
    ]);
    expect(JSON.stringify(agenda)).not.toMatch(/Diagnóstico A|Vacuna A/);
  });

  it("RF-MAS-01 c y RNF-MAS-01: desde otro hogar, cada ruta de fichas, salud y costes responde 404", async () => {
    const [home, foreign] = [await h.newHome(), await h.newHome()];
    const petId = await h.newPet(home);
    const mine = await h.newPet(foreign);
    const id = async (path: string, body: object) => (await ok(h.ana, "POST", home.P(path), { petId, ...body })).id as string;
    const plan = await id("/care-plans", { kind: "OTHER", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR" });
    const vaccination = await id("/vaccinations", { name: "Vacuna A" });
    const deworming = await id("/dewormings", { type: "BOTH" });
    const visit = await id("/visits", { status: "SCHEDULED", visitDate: day(3) });
    const weight = await id("/weights", { weightGrams: 100 });
    const calls: Array<[string, string, object?]> = [
      ["GET", `/pets/${petId}`], ["PATCH", `/pets/${petId}`, { name: "X" }], ["PUT", `/pets/${petId}/status`, { status: "LOST" }], ["GET", `/pets/${petId}/timeline`], ["GET", `/pets/${petId}/costs`],
      ["GET", `/weights?petId=${petId}`], ["POST", "/weights", { petId, weightGrams: 1 }], ["DELETE", `/weights/${weight}`], ["GET", `/upcoming?petId=${petId}`],
      ["POST", "/care-plans", { petId, kind: "OTHER", name: "X", intervalValue: 1, intervalUnit: "DAY" }], ["GET", `/care-plans/${plan}`], ["PATCH", `/care-plans/${plan}`, { name: "X" }], ["DELETE", `/care-plans/${plan}`],
      ["POST", "/vaccinations", { petId, name: "X" }], ["POST", "/vaccinations", { petId: mine, name: "X", carePlanId: plan }], ["POST", "/vaccinations", { petId: mine, name: "X", visitId: visit }],
      ["GET", `/vaccinations/${vaccination}`], ["PATCH", `/vaccinations/${vaccination}`, { name: "X" }], ["DELETE", `/vaccinations/${vaccination}`],
      ["POST", "/dewormings", { petId, type: "BOTH" }], ["GET", `/dewormings/${deworming}`], ["PATCH", `/dewormings/${deworming}`, { form: "X" }], ["DELETE", `/dewormings/${deworming}`],
      ["POST", "/visits", { petId, status: "SCHEDULED", visitDate: today }], ["GET", `/visits/${visit}`], ["PATCH", `/visits/${visit}`, { notes: "X" }], ["POST", `/visits/${visit}/complete`, {}], ["POST", `/visits/${visit}/cancel`, {}], ["DELETE", `/visits/${visit}`],
      ["GET", `/entities/pet/${petId}`], ["GET", `/entities/vetVisit/${visit}`], ["GET", `/entities/carePlan/${plan}`],
    ];
    for (const [method, path, body] of calls) expect((await h.ana.send(method, foreign.P(path), body)).status, `${method} ${path}`).toBe(404);
    // Las listas sin mascota no enseñan nada del otro hogar.
    for (const path of ["/care-plans", "/vaccinations", "/dewormings", "/visits"]) expect((await ok(h.ana, "GET", foreign.P(path))).items, path).toEqual([]);
    expect(await names(foreign)).toEqual(["Nube"]);
    expect(await get(home, petId)).toMatchObject({ name: "Nube", status: "ACTIVE" });
  });

  it("RNF-MAS-02: LIMITED lee y pesa, y no escribe nada más; con el módulo desactivado, 404", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const make = async (path: string, body: object) => (await ok(h.ana, "POST", home.P(path), { petId, ...body })).id as string;
    const plan = await make("/care-plans", { kind: "OTHER", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR" });
    const vaccination = await make("/vaccinations", { name: "Vacuna A" });
    const deworming = await make("/dewormings", { type: "BOTH" });
    const visit = await make("/visits", { status: "SCHEDULED", visitDate: day(3) });
    const writes: Array<[string, string, object?]> = [
      ["POST", "/pets", { name: "X", speciesKey: "dog" }], ["PATCH", `/pets/${petId}`, { name: "X" }], ["PUT", `/pets/${petId}/status`, { status: "LOST" }],
      ["POST", "/care-plans", { petId, kind: "OTHER", name: "X", intervalValue: 1, intervalUnit: "DAY" }], ["PATCH", `/care-plans/${plan}`, { name: "X" }], ["DELETE", `/care-plans/${plan}`],
      ["POST", "/vaccinations", { petId, name: "X" }], ["PATCH", `/vaccinations/${vaccination}`, { name: "X" }], ["DELETE", `/vaccinations/${vaccination}`],
      ["POST", "/dewormings", { petId, type: "BOTH" }], ["PATCH", `/dewormings/${deworming}`, { form: "X" }], ["DELETE", `/dewormings/${deworming}`],
      ["POST", "/visits", { petId, status: "SCHEDULED", visitDate: today }], ["PATCH", `/visits/${visit}`, { notes: "X" }], ["POST", `/visits/${visit}/complete`, {}], ["POST", `/visits/${visit}/cancel`, {}], ["DELETE", `/visits/${visit}`],
      ["GET", `/pets/${petId}/costs`],
    ];
    for (const [method, path, body] of writes) expect((await h.eva.send(method, home.P(path), body)).status, `${method} ${path}`).toBe(403);
    for (const path of ["/pets", `/pets/${petId}`, `/pets/${petId}/timeline`, `/weights?petId=${petId}`, "/care-plans", "/care-plan-templates?speciesKey=dog", "/vaccinations", "/dewormings", "/visits", `/visits/${visit}`, "/upcoming"]) await ok(h.eva, "GET", home.P(path));
    // Un MEMBER borra lo suyo y no lo de otro.
    await fails(h.carlos, "DELETE", home.P(`/vaccinations/${vaccination}`), {}, 403);
    const own = await ok(h.carlos, "POST", home.P("/vaccinations"), { petId, name: "Vacuna B" });
    await ok(h.carlos, "DELETE", home.P(`/vaccinations/${own.id}`));

    await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", home.id).where("moduleId", "=", "pets").execute();
    for (const [method, path, body] of writes) expect((await h.ana.send(method, home.P(path), body)).status, `${method} ${path}`).toBe(404);
  });

  it("RNF-MAS-15 (rutas): cada registro sabe qué pantalla lo muestra", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR" });
    const vaccination = await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A" });
    const visit = await ok(h.ana, "POST", home.P("/visits"), { petId, status: "SCHEDULED", visitDate: day(1) });
    const path = async (type: string, id: string) => ok(h.eva, "GET", home.P(`/entities/${type}/${id}`));
    expect(await path("pet", petId)).toEqual({ petId, path: `/pets/${petId}` });
    expect(await path("carePlan", plan.id)).toEqual({ petId, path: `/pets/${petId}?tab=health&carePlan=${plan.id}` });
    expect(await path("vaccination", vaccination.id)).toEqual({ petId, path: `/pets/${petId}?tab=health&record=${vaccination.id}` });
    expect(await path("vetVisit", visit.id)).toEqual({ petId, path: `/pets/visits/${visit.id}` });
    await fails(h.ana, "GET", home.P(`/entities/toString/${petId}`), undefined, 404);
    await fails(h.ana, "GET", home.P(`/entities/vaccination/${petId}`), undefined, 404);
  });

  it("RF-MAS-125 (exportar): `pets.json` lleva todas las tablas del módulo, solo de su hogar, y declara sus entidades", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    await h.newPet(other, { name: "Ajena" });
    const petId = await h.newPet(home);
    await ok(h.ana, "POST", home.P("/weights"), { petId, weightGrams: 100 });
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR" });
    const visit = await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, diagnosis: "Diagnóstico A", carePlanId: plan.id });
    const vaccination = await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", targets: ["A", "B"] });
    const deworming = await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "EXTERNAL" });
    const collections: Record<string, Array<Record<string, unknown>>> = {};
    const entities: Record<string, string[]> = {};
    const scope = { ...h.source(home), signal: new AbortController().signal } as unknown as Parameters<typeof petsExporter.export>[0];
    await petsExporter.export(scope, {
      collection: async (name: string, rows: AsyncIterable<Record<string, unknown>>) => {
        const list = (collections[name] ??= []);
        for await (const row of rows) list.push(row);
      },
      entities: (type: string, ids: readonly string[]) => void (entities[type] ??= []).push(...ids),
    } as unknown as Parameters<typeof petsExporter.export>[1]);
    expect(Object.keys(collections).sort()).toEqual(["careLogs", "carePlans", "careTaskAssignees", "careTasks", "dewormings", "diets", "insurancePolicies", "insurancePolicyPets", "medicationDoses", "medications", "pets", "serviceRecords", "supplies", "supplyPurchases", "vaccinations", "vetVisits", "weights"]);
    expect(collections["pets"]).toMatchObject([{ id: petId, name: "Nube" }]);
    expect(collections["carePlans"]).toMatchObject([{ id: plan.id, lastDoneOn: today, nextDueDate: addToPlainDate(today, { years: 1 }) }]);
    expect(collections["vetVisits"]).toMatchObject([{ id: visit.id, diagnosis: "Diagnóstico A", visitDate: today }]);
    expect(collections["vaccinations"]).toMatchObject([{ targets: ["A", "B"] }]);
    expect(entities).toEqual({ pet: [petId], carePlan: [plan.id], vaccination: [vaccination.id], deworming: [deworming.id], vetVisit: [visit.id] });
  });
});
