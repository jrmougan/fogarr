import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { zonedInstant } from "@fogarr/core/lib/dates";
import { renderWithApp } from "@/testing/render";
import { CareTab } from "../components/care-tab";
import { MedicationSection } from "../components/medication-section";
import { careTask, created, daysFromToday, fakeServer, household, limited, medication, medicationDetail, page, pet, TODAY, todayItem, todayView, unconfirmedDose, upcoming } from "../testing/fixtures";
import { PetsTodayWidget } from "../widgets/today-widget";
import { PetsUpcomingWidget } from "../widgets/upcoming-widget";
import { CarePage, CareTaskNewPage, CareTaskPage } from "./care-pages";
import { parseHomeSearch, parseNewForPetSearch } from "./daily-search";
import { MedicationEditPage, MedicationNewPage } from "./medication-form-pages";
import { MedicationPage } from "./medication-page";
import { PetsHomePage } from "./pets-home-page";

// El día a día de Mascotas: inicio, medicación, rutinas y widgets, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const save = async () => userEvent.click(await button("Guardar"));
const at = (time: string, days = 0) => zonedInstant(daysFromToday(days), time, "Europe/Madrid").toISOString();
beforeEach(() => window.localStorage.clear());

describe("inicio de Mascotas", () => {
  it("RF-MAS-05 (web, estado vacío): sin mascotas, invita a añadir la primera a quien puede", async () => {
    const server = fakeServer({ "GET /pets/pets": () => page([]) });
    const { unmount } = await renderWithApp(<PetsHomePage household={household()} search={{}} onFormer={nothing} />, { fetch: server.fetch });
    expect((await screen.findByRole("link", { name: "Añadir tu primera mascota" })).getAttribute("href")).toBe("/h/h1/pets/new");
    expect(screen.queryByTestId("pets-today")).toBeNull();
    unmount();
    await renderWithApp(<PetsHomePage household={limited()} search={{}} onFormer={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("pets-empty");
    expect(screen.queryByTestId("pet-add")).toBeNull();
  });

  it("RF-MAS-120 (web): «Hoy», las mascotas con lo vencido y los próximos cuidados con su enlace", async () => {
    const due = upcoming({ status: "OVERDUE", dueDate: daysFromToday(-2) });
    const server = fakeServer({ "GET /pets/pets": () => page([pet({ nextCare: due, overdueCount: 2, missingIdentification: true })]), "GET /pets/today": () => Response.json(todayView({ items: [todayItem()] })), "GET /pets/upcoming": () => Response.json({ items: [due] }) });
    await renderWithApp(<PetsHomePage household={household()} search={{}} onFormer={nothing} />, { fetch: server.fetch });
    const card = within(await screen.findByTestId("pet-card"));
    expect(card.getByText("Vencidos: 2")).toBeTruthy();
    expect(card.getByText("Falta la identificación")).toBeTruthy();
    expect(await screen.findByTestId("today-row")).toBeTruthy();
    expect((await screen.findByRole("link", { name: "Vacuna A · Nube" })).getAttribute("href")).toBe("/h/h1/pets/p1/care-plans/cp1");
  });

  it("RF-MAS-102 (web): el aviso de una rutina la destaca; si hoy no toca, lo dice y lleva a ella", async () => {
    const server = fakeServer({ "GET /pets/today": () => Response.json(todayView({ items: [todayItem({ id: "a", careTaskId: "ct0", title: "Comida" }), todayItem()] })) });
    const { unmount } = await renderWithApp(<PetsHomePage household={household()} search={{ careTask: "ct1" }} onFormer={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-title")).toBe("Paseo de la mañana"));
    expect(document.activeElement?.getAttribute("aria-current")).toBe("true");
    unmount();
    await renderWithApp(<PetsHomePage household={household()} search={{ careTask: "ct9" }} onFormer={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("care-task-not-today")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver la rutina" }).getAttribute("href")).toBe("/h/h1/pets/care/ct9");
  });

  it("RF-MAS-07 (web, «Anteriores»): las que ya no están se ven aparte, sin pendientes", async () => {
    const onFormer = vi.fn();
    const server = fakeServer({ "GET /pets/pets": (url) => page(url.searchParams.get("scope") === "FORMER" ? [pet({ id: "p9", name: "Luna", status: "DECEASED", overdueCount: 3 })] : [pet()]) });
    const { unmount } = await renderWithApp(<PetsHomePage household={household()} search={{}} onFormer={onFormer} />, { fetch: server.fetch });
    await userEvent.click(await button("Ver anteriores"));
    expect(onFormer).toHaveBeenCalledWith(true);
    unmount();
    await renderWithApp(<PetsHomePage household={household()} search={{ former: true }} onFormer={onFormer} />, { fetch: server.fetch });
    const former = await screen.findByTestId("former-pets");
    expect(former.textContent).toContain("Luna");
    expect(former.textContent).toContain("Fallecida");
    expect(former.textContent).not.toContain("Vencidos");
  });

  it("RF-MAS-103 (web): un paseo extra se apunta con su hora y su nota, sin rutina", async () => {
    const server = fakeServer({ "POST /pets/care-logs": () => Response.json({ id: "x", petId: "p1", careTaskId: null, kind: "WALK", title: "Paseo extra", forDate: TODAY, slot: null, status: "DONE", loggedAt: at("00:00"), loggedByMemberId: "m1", notes: "Por el río", canUndo: true, alreadyLogged: false }) });
    await renderWithApp(<PetsHomePage household={household()} search={{}} onFormer={nothing} />, { fetch: server.fetch });
    await userEvent.click(await button("Apuntar otro cuidado"));
    // Para un perro, el arenero va el último.
    const kinds = within(screen.getByLabelText("Tipo")).getAllByRole("option").map((option) => option.textContent);
    expect(kinds.slice(0, 2)).toEqual(["Paseo", "Comida"]);
    expect(kinds.at(-1)).toBe("Arenero o limpieza");
    await fill(/^Qué se ha hecho/, "Paseo extra");
    await fill("Hora", "00:00");
    await fill("Notas", "Por el río");
    await save();
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/care-logs", { id: expect.any(String), petId: "p1", kind: "WALK", title: "Paseo extra", forDate: TODAY, loggedAt: at("00:00"), status: "DONE", notes: "Por el río" }]]));
    expect(await screen.findByText("Apuntado")).toBeTruthy();
  });

  it("RF-MAS-102 (enlaces, web): un parámetro que no vale se ignora", () => {
    expect(parseHomeSearch({ careTask: "ct1", former: true, otro: 1 })).toEqual({ careTask: "ct1", former: true });
    expect(parseHomeSearch({ careTask: 7, former: "no" })).toEqual({});
    expect(parseNewForPetSearch({ pet: "p1", visit: "" })).toEqual({ pet: "p1" });
  });
});

describe("medicación", () => {
  it("RF-MAS-40 (web): el alta pide lo que falta, enseña las próximas tomas y dice que no calcula dosis", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /pets/medications": () => created(medicationDetail()) });
    await renderWithApp(<MedicationNewPage household={household()} search={{ pet: "p1" }} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("dose-disclaimer")).textContent).toContain("no calcula dosis ni sustituye al veterinario");
    await save();
    expect((await screen.findByTestId("pets-form-error")).textContent).toContain("nombre del medicamento");
    await fill("Medicamento o tratamiento", "Pastilla A");
    await fill("Dosis", "½ comprimido");
    await fill("Primer día", daysFromToday(1));
    await fill("Hora 1", "08:00");
    await userEvent.click(await button("Añadir otra hora"));
    await fill("Hora 2", "20:00");
    const preview = screen.getByTestId("medication-preview");
    expect(preview.textContent).toContain("Cada día a las 08:00, 20:00");
    expect(within(preview).getAllByRole("listitem")).toHaveLength(6);
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("me1"));
    expect(server.writes[0]?.[1]).toMatchObject({ petId: "p1", name: "Pastilla A", dose: "½ comprimido", schedule: "DAILY_TIMES", timesOfDay: ["08:00", "20:00"], startDate: daysFromToday(1), endDate: null });
  });

  it("RF-MAS-41 (web, edición a mitad): dice qué se conserva y manda solo lo que cambia", async () => {
    const onDone = vi.fn();
    const server = fakeServer({ "GET /pets/medications/me1": () => Response.json(medicationDetail()), "PATCH /pets/medications/me1": () => Response.json(medicationDetail()) });
    await renderWithApp(<MedicationEditPage household={household()} medicationId="me1" onDone={onDone} />, { fetch: server.fetch });
    const note = await screen.findByTestId("medication-edit-note");
    expect(note.textContent).toContain("sin confirmar se conservan");
    await fill("Último día (opcional)", daysFromToday(3));
    expect(note.textContent).toContain("se aplicará a las tomas que aún no han llegado");
    await save();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(server.writes).toEqual([["PATCH /pets/medications/me1", { endDate: daysFromToday(3) }]]);
  });

  it("RF-MAS-41 (web, edición con una toma ya marcada hoy): avisa de que la hora nueva de hoy también pedirá una toma, sin impedir guardar", async () => {
    const onDone = vi.fn();
    const taken = todayItem({ kind: "DOSE", medicationId: "me1", careTaskId: null, time: "00:00", scheduledAt: at("00:00"), status: "DONE", log: { id: "do1", loggedAt: at("00:00"), loggedByMemberId: "m1", notes: null, canUndo: true } });
    const detail = medicationDetail({ schedule: "DAILY_TIMES", timesOfDay: ["00:00"], startDate: TODAY, today: [taken] });
    const server = fakeServer({ "GET /pets/medications/me1": () => Response.json(detail), "PATCH /pets/medications/me1": () => Response.json(detail) });
    await renderWithApp(<MedicationEditPage household={household()} medicationId="me1" onDone={onDone} />, { fetch: server.fetch });
    await screen.findByTestId("medication-edit-note");
    expect(screen.queryByTestId("medication-again-today")).toBeNull();
    await fill("Hora 1", "23:59");
    expect(screen.getByTestId("medication-again-today").textContent).toContain("Hoy ya hay una toma marcada");
    await save();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("RF-MAS-43 (web): pausar explica qué pasa antes de hacerlo; en pausa se ofrece reanudar", async () => {
    let status = "ACTIVE";
    const server = fakeServer({
      "GET /pets/medications/me1": () => Response.json(medicationDetail({ status })),
      "POST /pets/medications/me1/pause": () => {
        status = "PAUSED";
        return Response.json(medicationDetail({ status }));
      },
    });
    await renderWithApp(<MedicationPage household={household()} medicationId="me1" onRemoved={nothing} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("medication-pause"));
    expect(server.writes).toEqual([]);
    expect(screen.getByText(/nadie marcó quedan sin confirmar/)).toBeTruthy();
    await userEvent.click(within(document.querySelector("dialog") as HTMLElement).getByText("Pausar"));
    expect(await screen.findByTestId("medication-resume")).toBeTruthy();
    expect(screen.queryByTestId("medication-pause")).toBeNull();
    expect(screen.getByTestId("medication-status").textContent).toBe("En pausa");
  });

  it("RF-MAS-44 y RF-MAS-46 (web): la ficha enseña primero lo que falta por confirmar, y el cumplimiento lo cuenta aparte", async () => {
    const detail = medicationDetail({ unconfirmedDoses: [unconfirmedDose()], unconfirmedCount: 1, adherence: { given: 5, skipped: 1, unconfirmed: 1, planned: 7 } });
    const dose = { id: "do1", medicationId: "me1", petId: "p1", scheduledAt: at("20:00", -2), status: "GIVEN", loggedAt: at("20:05", -2), loggedByMemberId: "m2", notes: null, canUndo: true };
    const server = fakeServer({ "GET /pets/medications/me1": () => Response.json(detail), "GET /pets/medication-doses": () => page([dose]), "DELETE /pets/medication-doses/do1": () => Response.json({ id: "do1", deleted: true }) });
    await renderWithApp(<MedicationPage household={household()} medicationId="me1" onRemoved={nothing} />, { fetch: server.fetch });
    expect(await screen.findByText("1 toma sin confirmar")).toBeTruthy();
    expect(screen.getByTestId("adherence").textContent).toBe("Dadas: 5 de 7 previstas");
    expect(screen.getByText("Omitidas: 1 · Sin confirmar: 1")).toBeTruthy();
    const row = within(await screen.findByTestId("dose-row"));
    expect(await row.findByText(/^Dada por Bea el .*20:05$/)).toBeTruthy();
    await userEvent.click(row.getByRole("button", { name: /^Deshacer/ }));
    await waitFor(() => expect(server.writes[0]?.[0]).toBe("DELETE /pets/medication-doses/do1"));
  });

  it("RF-MAS-42 (d, web): una toma no programada se apunta sin hora prevista", async () => {
    const server = fakeServer({ "GET /pets/medications/me1": () => Response.json(medicationDetail({ schedule: "AS_NEEDED", timesOfDay: [] })), "POST /pets/medication-doses": () => Response.json({ id: "do1", medicationId: "me1", petId: "p1", scheduledAt: null, status: "GIVEN", loggedAt: at("00:00"), loggedByMemberId: "m1", notes: null, canUndo: true, alreadyLogged: false }) });
    await renderWithApp(<MedicationPage household={household()} medicationId="me1" onRemoved={nothing} />, { fetch: server.fetch });
    await userEvent.click(await button("Apuntar una toma"));
    await fill("Hora en que se dio", "00:00");
    await save();
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/medication-doses", { id: expect.any(String), medicationId: "me1", status: "GIVEN", loggedAt: at("00:00") }]]));
    await waitFor(() => expect(screen.queryByTestId("loose-dose-form")).toBeNull());
    expect(screen.queryByTestId("adherence")).toBeNull();
  });

  it("RF-MAS-40 (web, permisos): LIMITED consulta y marca, pero no edita, pausa ni borra", async () => {
    const detail = medicationDetail({ canUpdate: false, canDelete: false, today: [todayItem({ kind: "DOSE", medicationId: "me1", careTaskId: null })] });
    const server = fakeServer({ "GET /pets/medications/me1": () => Response.json(detail), "GET /pets/medications": () => page([medication({ unconfirmedCount: 2 })]) });
    const { unmount } = await renderWithApp(<MedicationPage household={limited()} medicationId="me1" onRemoved={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("mark-skip")).toBeTruthy();
    for (const id of ["medication-edit", "medication-pause", "medication-finish", "record-remove"]) expect(screen.queryByTestId(id)).toBeNull();
    unmount();
    await renderWithApp(<MedicationSection household={limited()} pet={pet()} />, { fetch: server.fetch });
    expect((await screen.findByTestId("medication-row")).textContent).toContain("Sin confirmar: 2");
    expect(screen.queryByTestId("medication-new")).toBeNull();
  });
});

describe("rutinas", () => {
  it("RF-MAS-100 (web): nace como paseo de todos los días, no propone el arenero a un perro y pide una hora", async () => {
    const onDone = vi.fn();
    const server = fakeServer({ "POST /pets/care-tasks": () => created(careTask()) });
    await renderWithApp(<CareTaskNewPage household={household()} search={{ pet: "p1" }} onDone={onDone} />, { fetch: server.fetch });
    const ideas = within(await screen.findByTestId("care-kinds")).getAllByRole("button");
    expect(ideas.map((item) => item.textContent)).toEqual(["Paseo", "Comida", "Cepillado", "Juego"]);
    expect((screen.getByLabelText("Nombre") as HTMLInputElement).value).toBe("Paseo");
    await save();
    expect((await screen.findByTestId("pets-form-error")).textContent).toContain("al menos una hora");
    await fill("Hora 1", "08:00");
    await userEvent.click(screen.getByLabelText("Domingo"));
    await save();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(server.writes[0]?.[1]).toEqual({ petId: "p1", kind: "WALK", title: "Paseo", daysOfWeek: [1, 2, 3, 4, 5, 6], timesOfDay: ["08:00"], notifyAfterMinutes: null, showInCalendar: false, assignment: "ANYONE", assigneeMemberIds: [], rotation: null });
  });

  it("RF-MAS-101 (b, web): por turnos, enseña a quién le tocará antes de guardar", async () => {
    const server = fakeServer({ "POST /pets/care-tasks": () => created(careTask()) });
    await renderWithApp(<CareTaskNewPage household={household()} search={{}} onDone={nothing} />, { fetch: server.fetch });
    await fill("Hora 1", "08:00");
    await fill("Quién se encarga", "ROTATION");
    await fill("Añadir al turno", "m2");
    await fill("Añadir al turno", "m1");
    const turns = within(await screen.findByTestId("turns-preview")).getAllByRole("listitem").map((item) => item.textContent?.split(": ")[1]);
    expect(turns).toEqual(["Bea", "Ana", "Bea", "Ana", "Bea"]);
    await save();
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ assignment: "ROTATION", assigneeMemberIds: [], rotation: { mode: "DAY", anchorDate: TODAY, memberIds: ["m2", "m1"] } }));
  });

  it("RF-MAS-101 (web, vista semanal): cada miembro con lo suyo y lo de cualquiera aparte", async () => {
    const tasks = [careTask({ assignment: "FIXED", assigneeMemberIds: ["m2"] }), careTask({ id: "ct2", title: "Comida", petId: null, petName: null, showInCalendar: true })];
    await renderWithApp(<CarePage household={household()} />, { fetch: fakeServer({ "GET /pets/care-tasks": () => page(tasks) }).fetch });
    await waitFor(() => expect(screen.getAllByTestId("care-week-member").map((item) => item.getAttribute("data-member"))).toEqual(["Bea", "Cualquiera"]));
    const [bea] = screen.getAllByTestId("care-week-member") as [HTMLElement];
    expect(within(bea).getAllByRole("link", { name: "Paseo de la mañana" })).toHaveLength(7);
    expect(bea.textContent).toContain("Hoy, ");
    const food = screen.getAllByTestId("care-task")[1] as HTMLElement;
    expect(food.textContent).toContain("Todas las mascotas");
    expect(food.textContent).toContain("En el calendario");
    const shown = screen.getByText(/^Del /).textContent;
    await userEvent.click(screen.getByRole("button", { name: "Semana siguiente" }));
    expect(screen.getByText(/^Del /).textContent).not.toBe(shown);
  });

  it("RF-MAS-100 (f, web): desactivar y borrar dicen que lo hecho se conserva", async () => {
    const onDone = vi.fn();
    const server = fakeServer({ "GET /pets/care-tasks/ct1": () => Response.json(careTask()), "PATCH /pets/care-tasks/ct1": () => Response.json(careTask({ isActive: false })), "DELETE /pets/care-tasks/ct1": () => Response.json({ id: "ct1", deleted: true }) });
    await renderWithApp(<CareTaskPage household={household()} careTaskId="ct1" onDone={onDone} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByRole("switch", { name: /^Rutina activa/ }));
    await waitFor(() => expect(server.writes[0]).toEqual(["PATCH /pets/care-tasks/ct1", { isActive: false }]));
    await userEvent.click(screen.getByTestId("record-remove"));
    const dialog = [...document.querySelectorAll("dialog")].find((item) => item.textContent !== "") as HTMLElement;
    expect(dialog.textContent).toContain("Lo que ya se ha hecho se conserva");
    await userEvent.click(within(dialog).getByText("Borrar"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("RF-MAS-102 (web, permisos): LIMITED ve las rutinas y marca, pero no las crea ni las edita", async () => {
    const server = fakeServer({ "GET /pets/care-tasks": () => page([careTask()]), "GET /pets/care-tasks/ct1": () => Response.json(careTask({ canUpdate: false, canDelete: false })), "GET /pets/today": () => Response.json(todayView({ items: [todayItem()] })) });
    const { unmount } = await renderWithApp(<CareTab household={limited()} pet={pet()} />, { fetch: server.fetch });
    await screen.findByTestId("care-task");
    expect(await screen.findByTestId("mark-skip")).toBeTruthy();
    expect(screen.queryByTestId("care-task-new")).toBeNull();
    expect(server.reads.some((read) => read === "GET /pets/today?petId=p1")).toBe(true);
    unmount();
    await renderWithApp(<CareTaskPage household={limited()} careTaskId="ct1" onDone={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("care-task");
    expect(screen.queryByTestId("care-task-form")).toBeNull();
  });
});

describe("widgets", () => {
  it("RF-MAS-121 y RF-MAS-46 (b, web): «Mascotas hoy» enseña lo pendiente y lo sin confirmar, y marca de un toque", async () => {
    const log = { id: "l0", loggedAt: at("07:00"), loggedByMemberId: "m2", notes: null, canUndo: true };
    const server = fakeServer({
      "GET /pets/today": () => Response.json(todayView({ items: [todayItem({ id: "done", careTaskId: "ct0", title: "Comida", status: "DONE", log }), todayItem()], unconfirmedDoses: [unconfirmedDose()] })),
      "POST /pets/care-logs": () => Response.json({ id: "cl1", petId: "p1", careTaskId: "ct1", kind: "WALK", title: null, forDate: TODAY, slot: "08:00", status: "DONE", loggedAt: at("08:05"), loggedByMemberId: "m1", notes: null, canUndo: true, alreadyLogged: false }),
    });
    await renderWithApp(<PetsTodayWidget widgetId="pets.today" householdId="h1" title="Mascotas hoy" />, { fetch: server.fetch });
    const row = await screen.findByTestId("today-row");
    expect(row.getAttribute("data-title")).toBe("Paseo de la mañana");
    expect(screen.getByTestId("unconfirmed-doses").getAttribute("data-count")).toBe("1");
    await userEvent.click(within(row).getByRole("checkbox"));
    await waitFor(() => expect(server.writes).toHaveLength(1));
  });

  it("RF-MAS-121 (web): «Próximos cuidados» pide 7 días", async () => {
    const server = fakeServer({ "GET /pets/upcoming": () => Response.json({ items: [upcoming()] }) });
    await renderWithApp(<PetsUpcomingWidget widgetId="pets.upcoming" householdId="h1" title="Próximos cuidados" />, { fetch: server.fetch });
    expect((await screen.findByTestId("widget-pets-upcoming")).textContent).toContain("Vacuna A · Nube");
    expect(server.reads).toContain("GET /pets/upcoming?days=7");
  });
});
