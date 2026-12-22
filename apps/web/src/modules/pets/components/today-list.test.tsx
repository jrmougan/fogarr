import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { zonedInstant } from "@fogarr/core/lib/dates";
import { formatReminderDay } from "@/core/components";
import { TODAY_POLL_MS } from "@fogarr/module-pets/client/use-today";
import type { Today } from "@fogarr/module-pets/domain/types";
import { renderWithApp } from "@/testing/render";
import { conflict, daysFromToday, fakeServer, household, limited, page, TODAY, todayItem, todayView, unconfirmedDose, without } from "../testing/fixtures";
import { TodayPanel } from "./today-list";

// Marcar en «Hoy», con los hooks y los textos de verdad y un servidor falso que recuerda lo marcado.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const at = (time: string, date = TODAY) => zonedInstant(date, time, "Europe/Madrid").toISOString();
const member = (id: string, displayName: string) => ({ id, displayName, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf: id === "m1", joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const members = { "GET /members": () => page([member("m1", "Ana"), member("m2", "Berta")]) };
const dose = todayItem({ id: "dose:me1:x", kind: "DOSE", title: "Pastilla A", detail: "½ comprimido", careKind: null, careTaskId: null, medicationId: "me1", time: "20:00", scheduledAt: at("20:00") });
const doseLog = (overrides: Record<string, unknown> = {}) => ({ id: "do1", medicationId: "me1", petId: "p1", scheduledAt: at("20:00"), status: "GIVEN", loggedAt: at("20:10"), loggedByMemberId: "m1", notes: null, canUndo: true, alreadyLogged: false, ...overrides });
const careLog = (overrides: Record<string, unknown> = {}) => ({ id: "cl1", petId: "p1", careTaskId: "ct1", kind: "WALK", title: "Paseo de la mañana", forDate: TODAY, slot: "08:00", status: "DONE", loggedAt: at("08:05"), loggedByMemberId: "m1", notes: null, canUndo: true, alreadyLogged: false, ...overrides });
/** Una respuesta que espera a que la prueba la suelte. */
function held<T>() {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release: (value: T) => release(value) };
}
const row = async (title: string) => within((await screen.findAllByTestId("today-row")).find((item) => item.getAttribute("data-title") === title) as HTMLElement);
const POST_DOSE = "POST /pets/medication-doses";
const POST_CARE = "POST /pets/care-logs";
beforeEach(() => window.localStorage.clear());

describe("«Hoy»", () => {
  it("RF-MAS-102 (a, sin foto del responsable): cada fila dice qué, de quién, a qué hora y a quién le toca, también para quien no la ve", async () => {
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ items: [todayItem({ status: "LATE", assigneeMemberIds: ["m2"] }), dose] })) });
    await renderWithApp(<TodayPanel household={household()} />, { fetch: server.fetch });
    const walk = await row("Paseo de la mañana");
    expect(walk.getByRole<HTMLInputElement>("checkbox", { name: "Hecho: Paseo de la mañana, Nube, 08:00" }).checked).toBe(false);
    expect(await walk.findByText("Nube · Le toca a Berta")).toBeTruthy();
    expect(walk.getByText("Sin marcar")).toBeTruthy();
    expect((await row("Pastilla A")).getByRole("checkbox", { name: "Dada: Pastilla A, Nube, 20:00" })).toBeTruthy();
    expect(screen.getByTestId("today-summary").textContent).toBe("Quedan 2 cosas por marcar");
  });

  it("RF-MAS-102 y RF-MAS-46 (de otro día, web): la toma de anoche sin marcar dice su día y, marcada, sigue a la vista para deshacerla", async () => {
    const yesterday = daysFromToday(-1);
    const night = { ...dose, id: "dose:me1:y", time: "22:00", scheduledAt: at("22:00", yesterday), status: "LATE" };
    let current = todayView({ items: [night, dose] });
    const server = fakeServer({
      ...members,
      "GET /pets/today": () => Response.json(current),
      [POST_DOSE]: () => {
        // Ya marcada, no es de hoy: deja de venir.
        current = todayView({ items: [dose] });
        return Response.json(doseLog({ scheduledAt: night.scheduledAt }));
      },
    });
    await renderWithApp(<TodayPanel household={household()} max={5} />, { fetch: server.fetch });
    const [first, second] = await screen.findAllByTestId("today-row");
    const day = formatReminderDay(yesterday, "es");
    expect(first?.textContent).toContain(`${day}, 22:00 · Pastilla A`);
    expect(second?.textContent).toMatch(/^20:00 · Pastilla A/);
    await userEvent.click(within(first as HTMLElement).getByRole("checkbox", { name: `Dada: Pastilla A, Nube, ${day}, 22:00` }));
    expect(server.writes[0]?.[1]).toMatchObject({ medicationId: "me1", scheduledAt: night.scheduledAt, status: "GIVEN" });
    expect(await screen.findByRole("button", { name: `Deshacer: Pastilla A, Nube, ${day}, 22:00` })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId("today-row")).toHaveLength(1));
    expect(screen.getByTestId("unconfirmed-dose").getAttribute("data-settled")).toBe("GIVEN");
  });

  it("RF-MAS-102 (b): marcar se ve al momento, viaja con su `id` y su clave, y se puede deshacer", async () => {
    const reply = held<Response>();
    let current: Today = todayView({ items: [todayItem({ status: "LATE" })] });
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(current), [POST_CARE]: () => reply.promise, "DELETE /pets/care-logs/cl1": () => Response.json({ id: "cl1", deleted: true }) });
    const keys: Array<string | null> = [];
    await renderWithApp(<TodayPanel household={household()} />, {
      fetch: (request) => {
        if (request.method === "POST") keys.push(request.headers.get("Idempotency-Key"));
        return server.fetch(request);
      },
    });
    const walk = await row("Paseo de la mañana");
    await userEvent.click(walk.getByRole("checkbox"));
    // El servidor aún no ha contestado.
    expect(walk.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
    expect(server.writes).toEqual([[POST_CARE, { id: expect.stringMatching(/^[a-z0-9]{24}$/), careTaskId: "ct1", forDate: TODAY, slot: "08:00", status: "DONE" }]]);
    expect(keys[0]).toBeTruthy();
    current = todayView({ items: [todayItem({ status: "DONE", log: { id: "cl1", loggedAt: at("08:05"), loggedByMemberId: "m1", notes: null, canUndo: true } })] });
    reply.release(Response.json(careLog()));
    const undo = await walk.findByRole("button", { name: "Deshacer: Paseo de la mañana, Nube, 08:00" });
    expect(walk.getByTestId("mark-log").textContent).toBe("Hecho por Ana a las 08:05");
    current = todayView({ items: [todayItem({ status: "LATE" })] });
    await userEvent.click(undo);
    await waitFor(() => expect(walk.getByRole<HTMLInputElement>("checkbox").checked).toBe(false));
    expect(server.writes[1]?.[0]).toBe("DELETE /pets/care-logs/cl1");
  });

  it("RF-MAS-102 y RF-MAS-42 (doble toque): dos toques seguidos envían una sola marca, y otro sobre la marcada no la quita", async () => {
    const reply = held<Response>();
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ items: [dose] })), [POST_DOSE]: () => reply.promise });
    await renderWithApp(<TodayPanel household={household()} />, { fetch: server.fetch });
    const box = (await row("Pastilla A")).getByRole("checkbox");
    act(() => {
      box.click();
      box.click();
    });
    await userEvent.click(box);
    await waitFor(() => expect(server.writes).toHaveLength(1));
    reply.release(Response.json(doseLog()));
    await waitFor(() => expect(box.getAttribute("aria-disabled")).toBe("true"));
    expect(server.writes).toHaveLength(1);
  });

  it("RF-MAS-42 (b): quien llega segundo ve quién la dio y a qué hora", async () => {
    let current = todayView({ items: [dose] });
    const berta = { id: "do9", loggedAt: at("20:10"), loggedByMemberId: "m2", notes: null, canUndo: true };
    const server = fakeServer({
      ...members,
      "GET /pets/today": () => Response.json(current),
      [POST_DOSE]: () => {
        current = todayView({ items: [{ ...dose, status: "DONE", log: berta }] });
        return Response.json(doseLog({ ...berta, alreadyLogged: true }));
      },
    });
    await renderWithApp(<TodayPanel household={household()} />, { fetch: server.fetch });
    // Iba a omitirla, pero Berta ya la había dado: manda lo de Berta.
    await userEvent.click((await row("Pastilla A")).getByRole("button", { name: /^Omitir/ }));
    expect((await screen.findByTestId("mark-already")).textContent).toBe("Ya la dio Berta a las 20:10");
    expect((await row("Pastilla A")).getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  });

  it("RF-MAS-42 (vuelta atrás): si no se guarda, la fila vuelve a como estaba, lo dice, y el reintento repite la misma clave", async () => {
    let fail = true;
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ items: [dose] })), [POST_DOSE]: () => (fail ? conflict("INTERNAL_SERVER_ERROR", undefined, 500) : Response.json(doseLog())) });
    const keys: Array<string | null> = [];
    await renderWithApp(<TodayPanel household={household()} />, {
      fetch: (request) => {
        if (request.method === "POST") keys.push(request.headers.get("Idempotency-Key"));
        return server.fetch(request);
      },
    });
    const pill = await row("Pastilla A");
    await userEvent.click(pill.getByRole("checkbox"));
    expect((await pill.findByRole("alert")).textContent).toContain("No se ha guardado");
    expect(pill.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
    fail = false;
    await userEvent.click(pill.getByRole("checkbox"));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
    expect(server.writes[1]).toEqual(server.writes[0]);
    await waitFor(() => expect(pill.queryByRole("alert")).toBeNull());
  });

  it("RF-MAS-102 (d): sin tiempo real, vuelve a preguntar cada 30 segundos", async () => {
    expect(TODAY_POLL_MS).toBe(30_000);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const server = fakeServer({ ...members });
      await renderWithApp(<TodayPanel household={household()} />, { fetch: server.fetch });
      await screen.findByTestId("today-summary");
      const reads = () => server.reads.filter((read) => read.startsWith("GET /pets/today")).length;
      expect(reads()).toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(TODAY_POLL_MS + 100));
      expect(reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("RF-MAS-102 (permisos): quien no puede marcar ve el estado, sin botones; LIMITED marca", async () => {
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ items: [todayItem(), dose], unconfirmedDoses: [unconfirmedDose()] })) });
    const { unmount } = await renderWithApp(<TodayPanel household={without("pets.care.log", "pets.medication.logDose")} />, { fetch: server.fetch });
    const walk = await row("Paseo de la mañana");
    await userEvent.click(walk.getByRole("checkbox"));
    for (const id of ["mark-skip", "dose-given", "dose-skipped"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(server.writes).toEqual([]);
    unmount();
    await renderWithApp(<TodayPanel household={limited()} />, { fetch: server.fetch });
    expect(await screen.findByTestId("dose-given")).toBeTruthy();
    expect(screen.getAllByTestId("mark-skip")).toHaveLength(2);
  });
});

describe("tomas sin confirmar", () => {
  const three = [-3, -2, -1].map((days) => unconfirmedDose({ scheduledAt: at("20:00", daysFromToday(days)) }));

  it("RF-MAS-46 (b, c): salen arriba, cada una con su día y su hora, y marcar una no toca las demás", async () => {
    let left = three;
    const server = fakeServer({
      ...members,
      "GET /pets/today": () => Response.json(todayView({ items: [dose], unconfirmedDoses: left })),
      [POST_DOSE]: () => {
        left = three.slice(1);
        return Response.json(doseLog({ scheduledAt: three[0]?.scheduledAt }));
      },
    });
    await renderWithApp(<TodayPanel household={household()} />, { fetch: server.fetch });
    expect(await screen.findByText("3 tomas sin confirmar")).toBeTruthy();
    const rows = screen.getAllByTestId("unconfirmed-dose");
    expect(rows.map((item) => item.getAttribute("data-scheduled"))).toEqual(three.map(({ scheduledAt }) => scheduledAt));
    expect(rows[0]?.textContent).toContain("20:00");
    // Van antes que lo de hoy.
    expect(screen.getByTestId("unconfirmed-doses").compareDocumentPosition(screen.getByTestId("today-list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: /^Dada: Pastilla A, Nube, / }));
    // Propone la hora prevista: guardar tal cual la apunta a esa hora, no a la de ahora.
    await userEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Guardar como dada" }));
    expect(await screen.findByText("2 tomas sin confirmar")).toBeTruthy();
    expect(server.writes).toEqual([[POST_DOSE, { id: expect.any(String), medicationId: "me1", scheduledAt: three[0]?.scheduledAt, status: "GIVEN", loggedAt: three[0]?.scheduledAt }]]);
    // La marcada sigue a la vista, para poder deshacerla.
    const settled = screen.getAllByTestId("unconfirmed-dose")[0] as HTMLElement;
    expect(within(settled).getByTestId("mark-log").textContent).toContain("Dada por Ana");
    expect(await within(settled).findByRole("button", { name: /^Deshacer/ })).toBeTruthy();
  });

  it("RF-MAS-46 (f): se puede corregir la hora real, en la zona del hogar y nunca en el futuro", async () => {
    const [first] = three;
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ unconfirmedDoses: three.slice(0, 1) })), [POST_DOSE]: () => Response.json(doseLog({ scheduledAt: first?.scheduledAt })) });
    await renderWithApp(<TodayPanel household={household({ timezone: "America/New_York" })} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByRole("button", { name: /^Dada: / }));
    const time = screen.getByLabelText("Hora en que se dio") as HTMLInputElement;
    // Las 20:00 de Madrid son las 14:00 en Nueva York: la hora es la del hogar.
    expect(time.value).toBe("14:00");
    const day = screen.getByLabelText("Día en que se dio") as HTMLInputElement;
    await userEvent.clear(day);
    await userEvent.type(day, daysFromToday(2));
    await userEvent.click(screen.getByRole("button", { name: "Guardar como dada" }));
    expect(screen.getByRole("alert").textContent).toContain("no puede ser posterior");
    await userEvent.clear(day);
    await userEvent.type(day, daysFromToday(-3));
    await userEvent.clear(time);
    await userEvent.type(time, "14:25");
    await userEvent.click(screen.getByRole("button", { name: "Guardar como dada" }));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ status: "GIVEN", loggedAt: zonedInstant(daysFromToday(-3), "14:25", "America/New_York").toISOString() }));
  });

  it("RF-MAS-46 (h): deshacerla la devuelve a sin confirmar", async () => {
    const server = fakeServer({ ...members, "GET /pets/today": () => Response.json(todayView({ unconfirmedDoses: three.slice(0, 1) })), [POST_DOSE]: () => Response.json(doseLog({ status: "SKIPPED" })), "DELETE /pets/medication-doses/do1": () => Response.json({ id: "do1", deleted: true }) });
    let hide = false;
    await renderWithApp(<TodayPanel household={household()} />, { fetch: (request) => (hide && request.url.includes("/pets/today") ? Response.json(todayView()) : server.fetch(request)) });
    const skip = await screen.findByRole("button", { name: /^Omitida/ });
    hide = true;
    await userEvent.click(skip);
    const undo = await screen.findByRole("button", { name: /^Deshacer/ });
    expect(screen.getByTestId("mark-log").textContent).toContain("Omitida por Ana");
    hide = false;
    await userEvent.click(undo);
    expect(await screen.findByText("1 toma sin confirmar")).toBeTruthy();
    expect(await screen.findByTestId("dose-given")).toBeTruthy();
  });
});
