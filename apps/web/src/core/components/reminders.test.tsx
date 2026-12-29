import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reminder } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { ReminderEditPage, ReminderNewPage } from "./reminder-form-page";
import { RemindersPage } from "./reminders-page";
import { UpcomingWidget } from "./upcoming-widget";

// Lista, formulario y widget de los recordatorios con los componentes, los hooks compartidos y
// los textos de verdad; el servidor es un `fetch` de prueba que anota lo que se le pide.

const push = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, activeOptions: _active, ...rest }: { to: string; params: Record<string, string>; children: ReactNode; activeOptions?: unknown }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ history: { push } }),
}));

const BASE = "/api/v1/households/h1";
const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: ["core.calendar.read", "core.reminder.create", "core.reminder.update", "core.reminder.complete", "core.reminder.delete"],
};

function reminder(id: string, title: string, dueOn: string, overrides: Partial<Reminder> = {}): Reminder {
  return {
    id,
    ref: null,
    path: null,
    kind: "core.manual",
    title,
    notes: null,
    dueDate: dueOn,
    dueAt: null,
    dueOn,
    recurrence: null,
    leadTimes: [10080, 1440],
    status: "PENDING",
    overdue: false,
    snoozedUntil: null,
    assigneeMemberIds: [],
    createdByMemberId: "m1",
    completedAt: null,
    completedByMemberId: null,
    completedOn: null,
    canUpdate: true,
    canDelete: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const monthly = { unit: "MONTH", every: 3, anchor: "COMPLETION", until: null } as const;
const member = (id: string, displayName: string, hasAccount = true, status = "ACTIVE") => ({
  id,
  displayName,
  avatar: null,
  color: null,
  role: "MEMBER",
  status,
  hasAccount,
  isSelf: id === "m1",
  joinedAt: "2026-01-01T00:00:00.000Z",
  leftAt: null,
});

interface Options {
  closed?: Reminder[];
  /** Respuesta a `status=UNCONFIRMED` (RF-NUC-169 k); por defecto, ninguna. */
  unconfirmed?: Reminder[];
  next?: Reminder | null;
  /** Respuesta a las escrituras en lugar de la normal. */
  write?: () => Response;
  list?: (url: URL) => Response | undefined;
  /** Respuesta de la agenda (`calendar.list`) en lugar de los pendientes como elementos. */
  calendar?: (url: URL) => Response | undefined;
}

/** Un recordatorio pendiente tal como lo da la agenda (RF-NUC-100). */
function calendarEntry(item: Reminder) {
  return {
    id: `core:reminder:${item.id}`,
    source: "reminder",
    moduleId: "core",
    kind: item.kind,
    title: item.title,
    date: item.dueOn,
    allDay: item.dueAt === null,
    startsAt: item.dueAt,
    endsAt: null,
    icon: null,
    memberIds: item.assigneeMemberIds,
    ref: item.ref,
    path: item.path,
    overdue: item.overdue,
    amount: null,
    reminder: item,
  };
}

/** Servidor falso con estado: cerrar o borrar uno lo quita de los pendientes. */
function fakeServer(initial: Reminder[], options: Options = {}) {
  let pending = [...initial];
  let unconfirmed = [...(options.unconfirmed ?? [])];
  const reads: string[] = [];
  const calendarReads: string[] = [];
  /** Las lecturas de las sin confirmar van aparte: `reads` sigue siendo la lista principal. */
  const unconfirmedReads: string[] = [];
  const writes: Array<[string, unknown]> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (request.method === "GET") {
      if (path === "") return Response.json({ id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", locale: "es", icon: null, permissions: household.permissions, modules: [] });
      if (path === "/members") return Response.json({ items: [member("m1", "Ana"), member("m2", "Bea"), member("m3", "Ciro", false), member("m4", "Dani", true, "LEFT")], nextCursor: null });
      if (path === "/calendar") {
        calendarReads.push(url.search);
        return options.calendar?.(url) ?? Response.json({ items: pending.map(calendarEntry), errors: [], truncated: false });
      }
      if (path === "/reminders" && url.searchParams.get("status") === "UNCONFIRMED") {
        unconfirmedReads.push(url.search);
        return Response.json({ items: unconfirmed, nextCursor: null });
      }
      if (path === "/reminders") {
        reads.push(url.search);
        return options.list?.(url) ?? Response.json({ items: url.searchParams.get("status") === "CLOSED" ? (options.closed ?? []) : pending, nextCursor: null });
      }
      const found = pending.find((item) => path === `/reminders/${item.id}`);
      return found ? Response.json(found) : Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });
    }
    const text = await request.text();
    writes.push([`${request.method} ${path}`, text ? JSON.parse(text) : null]);
    if (options.write) return options.write();
    const [, , id, action] = path.split("/");
    const waiting = unconfirmed.find((item) => item.id === id);
    if (waiting) {
      // Cerrar una sin confirmar no crea otra (RF-NUC-169 j).
      unconfirmed = unconfirmed.filter((item) => item.id !== id);
      return Response.json({ reminder: { ...waiting, status: action === "skip" ? "SKIPPED" : "DONE" }, next: null });
    }
    const target = pending.find((item) => item.id === id);
    if (!target) return Response.json(reminder("new", "Nuevo", "2026-12-20"), { status: 201 });
    if (request.method === "PATCH") return Response.json(target);
    if (action === "snooze") {
      const saved = { ...target, snoozedUntil: "2026-12-21T08:00:00.000Z" };
      pending = pending.map((item) => (item.id === id ? saved : item));
      return Response.json(saved);
    }
    pending = [...pending.filter((item) => item.id !== id), ...(request.method === "POST" && options.next ? [options.next] : [])];
    if (request.method === "DELETE") return Response.json({ id, removed: true });
    return Response.json({ reminder: { ...target, status: action === "skip" ? "SKIPPED" : "DONE" }, next: options.next ?? null });
  };
  return { fetch, reads, calendarReads, unconfirmedReads, writes };
}

const user = userEvent.setup();
const item = (title: string) => screen.getByText(title).closest("li") as HTMLElement;
const status = () => screen.getByTestId("reminder-status");
// jsdom no implementa `showModal`: el `<dialog>` se pinta, pero cuenta como oculto y no toma el
// foco (por eso sus campos se cambian con `fireEvent`).
const dialogButton = (name: string) => within(document.querySelector("dialog") as HTMLElement).getByRole("button", { name, hidden: true });
const more = (title: string) => user.click(screen.getByRole("button", { name: `Más acciones: ${title}` }));

beforeEach(() => {
  // Las 00:30 del día 20 en Madrid: en UTC todavía es el 19.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T23:30:00.000Z") });
  push.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RF-NUC-85 (web): lista de recordatorios", () => {
  it("agrupa con «hoy» del hogar, escribe «Vencido» y enseña hora, repetición, asignados y aplazamiento", async () => {
    const server = fakeServer([
      reminder("a", "Seguro", "2026-12-10", { overdue: true }),
      reminder("b", "Basura", "2026-12-20", { assigneeMemberIds: ["m1", "m4"], notes: "La azul" }),
      reminder("c", "Dentista", "2026-12-22", { dueDate: null, dueAt: "2026-12-22T17:30:00.000Z", recurrence: monthly, snoozedUntil: "2026-12-21T08:00:00.000Z" }),
      reminder("d", "Caldera", "2027-02-01", { kind: "maintenance.due", path: "/h/h1/maintenance/x", canUpdate: false, canDelete: false }),
    ]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    expect(within(await screen.findByTestId("reminders-overdue")).getByText(/Vencido ·/).closest("li")).toBe(item("Seguro"));
    expect(screen.getByTestId("reminders-today").contains(item("Basura"))).toBe(true);
    expect(screen.getByTestId("reminders-week").contains(item("Dentista"))).toBe(true);
    expect(screen.getByTestId("reminders-later").contains(item("Caldera"))).toBe(true);
    await waitFor(() => expect(item("Basura").textContent).toContain("Asignado a Ana y Dani"));
    expect(item("Basura").textContent).toContain("La azul");
    expect(item("Basura").textContent).not.toContain("Vencido");
    expect(item("Dentista").textContent).toMatch(/22 dic 2026, 18:30/);
    expect(item("Dentista").textContent).toContain("Cada 3 meses, desde que se hace · De todos");
    expect(item("Dentista").textContent).toMatch(/Pospuesto hasta: .*21 dic 2026, 9:00/);
    // El de un módulo enlaza a su entidad sin recargar, y ni se edita ni se borra aquí.
    await user.click(screen.getByRole("link", { name: "Caldera" }));
    expect(push).toHaveBeenCalledWith("/h/h1/maintenance/x");
    await more("Caldera");
    expect(within(item("Caldera")).queryByTestId("reminder-edit")).toBeNull();
    expect(within(item("Caldera")).queryByTestId("reminder-remove")).toBeNull();
  });

  it("filtra los asignados a mí, enseña el historial y explica cada vacío", async () => {
    const closed = [
      reminder("x", "Filtros", "2026-12-01", { status: "DONE", completedOn: "2026-12-02", completedAt: "2026-12-03T10:00:00.000Z", completedByMemberId: "m2", canUpdate: false }),
      reminder("y", "Ventanas", "2026-12-05", { status: "SKIPPED", completedAt: "2026-12-05T23:30:00.000Z", canUpdate: false }),
    ];
    const server = fakeServer([], { closed });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    expect((await screen.findByTestId("reminders-empty")).textContent).toContain("No hay recordatorios pendientes");
    await user.click(screen.getByRole("button", { name: "Asignados a mí" }));
    await waitFor(() => expect(screen.getByTestId("reminders-empty").textContent).toContain("No tienes recordatorios asignados"));
    expect(server.reads.at(-1)).toBe("?assignee=m1");
    await user.click(screen.getByRole("button", { name: "Todos" }));
    await user.click(screen.getByRole("button", { name: "Historial" }));
    await screen.findByTestId("reminders-history");
    expect(server.reads).toContain("?status=CLOSED");
    await waitFor(() => expect(item("Filtros").textContent).toMatch(/Hecho por Bea: .*2 dic 2026/));
    // El día en que se omitió es el de la zona del hogar.
    expect(item("Ventanas").textContent).toMatch(/Omitido: .*6 dic 2026/);
    expect(within(item("Filtros")).queryByTestId("reminder-done")).toBeNull();
  });

  it("si la lista falla ofrece reintentar, y «Ver más» sigue el cursor", async () => {
    let failing = true;
    const server = fakeServer([], {
      list: (url) => {
        if (failing) return new Response(null, { status: 500 });
        return url.searchParams.get("cursor") === "c2"
          ? Response.json({ items: [reminder("b", "Segundo", "2027-03-02")], nextCursor: null })
          : Response.json({ items: [reminder("a", "Primero", "2027-03-01")], nextCursor: "c2" });
      },
    });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    expect((await screen.findByRole("alert")).textContent).toBe("No se han podido cargar los recordatorios");
    failing = false;
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    await user.click(await screen.findByRole("button", { name: "Ver más" }));
    expect(await screen.findByText("Segundo")).toBeDefined();
    expect(screen.getByText("Primero")).toBeDefined();
    expect(screen.queryByTestId("reminders-load-more")).toBeNull();
  });
});

describe("RF-NUC-86 (web, hogar archivado): recordatorios en pausa", () => {
  it("explica la pausa y no ofrece crear ni editar", async () => {
    const archived = { ...household, status: "ARCHIVED" };
    const server = fakeServer([]);
    const view = await renderWithApp(<RemindersPage household={archived} />, { fetch: server.fetch });
    expect(screen.getByTestId("reminders-paused").textContent).toContain("en pausa");
    await waitFor(() => expect(screen.queryByText("Cargando…")).toBeNull());
    expect(screen.queryByTestId("reminders-empty")).toBeNull();
    expect(screen.queryByTestId("reminder-new")).toBeNull();
    view.unmount();
    await renderWithApp(<ReminderNewPage household={archived} onDone={() => undefined} />, { fetch: server.fetch });
    expect(screen.getByTestId("reminder-form-unavailable").textContent).toContain("en pausa");
    expect(screen.queryByTestId("reminder-form")).toBeNull();
  });
});

describe("RF-NUC-83 (web): completar, omitir y posponer", () => {
  it("«Hecho» no pregunta, anuncia el siguiente y lleva el foco al anuncio", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20", { recurrence: monthly })], { next: reminder("a2", "Caldera", "2027-03-20", { recurrence: monthly }) });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Hecho: Caldera" }));
    await waitFor(() => expect(status().textContent).toMatch(/«Caldera» hecho\. El siguiente: .*20 mar 2027/));
    expect(screen.getByRole("status")).toBe(status());
    expect(document.activeElement).toBe(status());
    expect(server.writes).toEqual([["POST /reminders/a/complete", null]]);
    expect(screen.getByTestId("reminders-later")).toBeDefined();
  });

  it("«Hecho otro día» envía el día elegido y no admite uno futuro", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20")]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Caldera");
    await more("Caldera");
    await user.click(screen.getByRole("button", { name: "Hecho otro día: Caldera" }));
    const day = screen.getByLabelText("Día en que se hizo") as HTMLInputElement;
    expect([day.value, day.max]).toEqual(["2026-12-19", "2026-12-20"]);
    fireEvent.change(day, { target: { value: "" } });
    expect((dialogButton("Hecho") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(day, { target: { value: "2026-12-21" } });
    expect((dialogButton("Hecho") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(day, { target: { value: "2026-12-15" } });
    await user.click(dialogButton("Hecho"));
    await waitFor(() => expect(status().textContent).toBe("«Caldera» hecho"));
    expect(server.writes).toEqual([["POST /reminders/a/complete", { completedOn: "2026-12-15" }]]);
  });

  it("«Omitir» solo pide confirmación si no se repite", async () => {
    const server = fakeServer([reminder("a", "Serie", "2026-12-20", { recurrence: monthly }), reminder("b", "Suelto", "2026-12-20")]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Serie");
    await more("Serie");
    await user.click(screen.getByRole("button", { name: "Omitir: Serie" }));
    await waitFor(() => expect(status().textContent).toBe("«Serie» omitido. La serie ha terminado"));
    await more("Suelto");
    await user.click(screen.getByRole("button", { name: "Omitir: Suelto" }));
    expect(server.writes).toHaveLength(1);
    expect(screen.getByText(/pasará al historial como omitido/)).toBeDefined();
    await user.click(dialogButton("Omitir"));
    await waitFor(() => expect(status().textContent).toBe("«Suelto» omitido"));
    expect(server.writes.map(([path]) => path)).toEqual(["POST /reminders/a/skip", "POST /reminders/b/skip"]);
  });

  it("«Posponer» envía el día, contado desde hoy en la zona del hogar", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20")]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Posponer: Caldera" }));
    await user.selectOptions(screen.getByLabelText("Posponer hasta"), "3");
    await user.click(dialogButton("Posponer"));
    expect((await screen.findByTestId("reminder-snoozed")).textContent).toContain("21 dic 2026");
    await waitFor(() => expect(status().textContent).toContain("no habrá avisos hasta"));
    await user.click(screen.getByRole("button", { name: "Posponer: Caldera" }));
    await user.selectOptions(screen.getByLabelText("Posponer hasta"), "custom");
    const day = screen.getByLabelText("Día") as HTMLInputElement;
    expect(day.min).toBe("2026-12-21");
    fireEvent.change(day, { target: { value: "2027-01-08" } });
    await user.click(dialogButton("Posponer"));
    await waitFor(() =>
      expect(server.writes).toEqual([
        ["POST /reminders/a/snooze", { until: "2026-12-23" }],
        ["POST /reminders/a/snooze", { until: "2027-01-08" }],
      ]),
    );
  });

  it("si otra persona ya lo cerró, enseña el error del servidor y vuelve a leer la lista", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20")], {
      write: () => Response.json({ defined: true, code: "REMINDER_NOT_PENDING", status: 409, message: "Este recordatorio ya está hecho u omitido" }, { status: 409 }),
    });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Hecho: Caldera" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Este recordatorio ya está hecho u omitido");
    await waitFor(() => expect(server.reads).toHaveLength(2));
  });

  it("sin `core.reminder.complete` no hay botones de marcar", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20", { canUpdate: false, canDelete: false })]);
    await renderWithApp(<RemindersPage household={{ ...household, permissions: ["core.calendar.read"] }} />, { fetch: server.fetch });
    await screen.findByText("Caldera");
    expect(within(item("Caldera")).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByTestId("reminder-new")).toBeNull();
  });
});

describe("RF-NUC-84 (web): crear, editar y borrar recordatorios manuales", () => {
  it("borrar uno que se repite avisa de que termina la serie", async () => {
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20", { recurrence: monthly })]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Caldera");
    await more("Caldera");
    await user.click(screen.getByRole("button", { name: "Borrar: Caldera" }));
    expect(screen.getByText(/termina la serie/)).toBeDefined();
    await user.click(dialogButton("Borrar"));
    await waitFor(() => expect(status().textContent).toBe("«Caldera» borrado"));
    expect(server.writes.map(([path]) => path)).toEqual(["DELETE /reminders/a"]);
    expect(screen.getByTestId("reminders-empty")).toBeDefined();
  });

  it("crea uno con hora, repetición, avisos y asignados; solo ofrece miembros activos", async () => {
    const onDone = vi.fn();
    const server = fakeServer([]);
    await renderWithApp(<ReminderNewPage household={household} onDone={onDone} />, { fetch: server.fetch });
    await user.type(screen.getByLabelText("Título"), "Dentista");
    await user.click(screen.getByLabelText("Todo el día"));
    const time = screen.getByLabelText("Hora");
    await user.clear(time);
    await user.type(time, "18:30");
    await user.selectOptions(screen.getByLabelText("Repetición"), "MONTH");
    await user.clear(screen.getByLabelText("Cada cuántos meses"));
    await user.type(screen.getByLabelText("Cada cuántos meses"), "6");
    await user.click(screen.getByLabelText("1 semana antes"));
    await user.click(screen.getByLabelText("1 hora antes"));
    const people = within(screen.getByTestId("reminder-assignees"));
    expect((await people.findByLabelText(/Ciro/)).closest("label")?.textContent).toContain("no recibirá avisos");
    expect(people.queryByLabelText(/Dani/)).toBeNull();
    await user.click(people.getByLabelText("Bea"));
    await user.click(screen.getByRole("button", { name: "Crear recordatorio" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(server.writes).toEqual([
      [
        "POST /reminders",
        { title: "Dentista", dueAt: "2026-12-20T17:30:00.000Z", recurrence: { unit: "MONTH", every: 6, anchor: "DUE", until: null }, leadTimes: [1440, 60], assigneeMemberIds: ["m2"] },
      ],
    ]);
  });

  it("al editar envía solo lo que cambia; sin cambios no llama al servidor", async () => {
    const onDone = vi.fn();
    const server = fakeServer([reminder("a", "Caldera", "2026-12-20", { recurrence: monthly, leadTimes: [2880] })]);
    const view = await renderWithApp(<ReminderEditPage household={household} reminderId="a" onDone={onDone} />, { fetch: server.fetch });
    const title = await screen.findByLabelText("Título");
    expect((screen.getByLabelText("2 días antes") as HTMLInputElement).checked).toBe(true);
    await user.type(title, " de gas");
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(server.writes).toEqual([["PATCH /reminders/a", { title: "Caldera de gas" }]]);
    view.unmount();

    await renderWithApp(<ReminderEditPage household={household} reminderId="a" onDone={onDone} />, { fetch: server.fetch });
    await screen.findByLabelText("Título");
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    expect(onDone).toHaveBeenCalledTimes(2);
    expect(server.writes).toHaveLength(1);
  });

  it("uno de un módulo, cerrado o borrado no abre el formulario: lo dice y deja volver", async () => {
    const onDone = vi.fn();
    const server = fakeServer([
      reminder("a", "Vacuna", "2026-12-20", { kind: "pets.vaccine", canUpdate: false }),
      reminder("b", "Cerrado", "2026-12-20", { status: "DONE", canUpdate: false }),
    ]);
    for (const [id, text] of [
      ["a", "se gestiona desde su módulo"],
      ["b", "no se puede editar"],
      ["zz", "ya no existe"],
    ] as const) {
      const view = await renderWithApp(<ReminderEditPage household={household} reminderId={id} onDone={onDone} />, { fetch: server.fetch });
      expect((await screen.findByTestId("reminder-form-unavailable")).textContent).toContain(text);
      expect(screen.queryByTestId("reminder-form")).toBeNull();
      view.unmount();
    }
    await renderWithApp(<ReminderEditPage household={household} reminderId="a" onDone={onDone} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Volver a los recordatorios" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("RF-NUC-64 (a) («Próximamente»): widget del núcleo", () => {
  const props = { householdId: "h1", widgetId: "core.upcoming", title: "Próximamente" };

  it("pide a la agenda los vencidos y los de los próximos 14 días, enseña hasta 5 y enlaza a la lista y al calendario", async () => {
    const server = fakeServer([1, 2, 3, 4, 5, 6].map((n) => reminder(`r${n}`, `Aviso ${n}`, `2026-12-2${n}`, n === 1 ? { dueOn: "2026-12-01", overdue: true } : {})));
    await renderWithApp(<UpcomingWidget {...props} />, { fetch: server.fetch });
    const rows = within(await screen.findByTestId("upcoming-list")).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    expect(rows[0]?.textContent).toContain("Vencido");
    expect(Object.fromEntries(new URLSearchParams(server.calendarReads[0]))).toEqual({ from: "2026-12-20", to: "2027-01-03", includeOverdue: "true" });
    expect(screen.getByTestId("upcoming-open").getAttribute("href")).toBe("/h/h1/reminders");
    expect(screen.getByTestId("upcoming-calendar").getAttribute("href")).toBe("/h/h1/calendar");
  });

  it("RF-MAN-40 (en «Próximamente»): un trabajo ya hecho, que sale en la agenda, aquí no", async () => {
    const entry = { id: "maintenance:intervention:i1", source: "module", moduleId: "maintenance", kind: "maintenance.intervention", title: "Limpiar filtros", date: "2026-12-20", allDay: true, startsAt: null, endsAt: null, icon: null, memberIds: [], ref: null, path: "/h/h1/maintenance/interventions/i1", overdue: false, amount: null, reminder: null };
    const items = [{ ...entry, done: true }, { ...entry, id: "x:y:z", title: "Por hacer" }];
    const server = fakeServer([], { calendar: () => Response.json({ items, errors: [], truncated: false }) });
    await renderWithApp(<UpcomingWidget {...props} />, { fetch: server.fetch });
    const list = await screen.findByTestId("upcoming-list");
    expect(list.textContent).toContain("Por hacer");
    expect(list.textContent).not.toContain("Limpiar filtros");
  });

  it("«Posponer» a mañana y «Hecho» desde el propio widget; vacío, lo dice", async () => {
    const server = fakeServer([reminder("a", "Basura", "2026-12-20")]);
    await renderWithApp(<UpcomingWidget {...props} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Posponer a mañana: Basura" }));
    expect((await screen.findByTestId("reminder-snoozed")).textContent).toContain("21 dic 2026");
    await waitFor(() => expect((screen.getByTestId("upcoming-done") as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole("button", { name: "Hecho: Basura" }));
    expect((await screen.findByTestId("upcoming-empty")).textContent).toBe("Nada vencido ni en los próximos 14 días");
    await waitFor(() => expect(status().textContent).toBe("«Basura» hecho"));
    expect(server.writes).toEqual([
      ["POST /reminders/a/snooze", { until: "2026-12-21" }],
      ["POST /reminders/a/complete", null],
    ]);
  });

  it("si la consulta falla, «No se ha podido cargar» con reintento", async () => {
    const server = fakeServer([], { calendar: () => new Response(null, { status: 500 }) });
    await renderWithApp(<UpcomingWidget {...props} />, { fetch: server.fetch });
    expect((await screen.findByTestId("widget-error")).textContent).toBe("No se ha podido cargar");
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeDefined();
  });
});

const take = (id: string, dueAt: string, overrides: Partial<Reminder> = {}) =>
  reminder(id, "Pastilla", dueAt.slice(0, 10), {
    kind: "pets.medication",
    path: "/h/h1/pets/p1",
    dueDate: null,
    dueAt,
    status: "UNCONFIRMED",
    recurrence: { unit: "DAY", every: 1, anchor: "DUE", until: null },
    missedPolicy: "CONFIRM",
    showInCalendar: false,
    overdueNotifyMinutes: 60,
    canUpdate: false,
    canDelete: false,
    ...overrides,
  });

describe("RF-NUC-168 (web): turnos en la lista y en el formulario", () => {
  const rotation = { id: "rot", mode: "OCCURRENCE", memberIds: ["m1", "m2"], anchorDate: null, currentMemberId: "m1", nextMemberId: "m2" };

  it("RF-NUC-168: la fila dice a quién le toca y quién va después", async () => {
    const server = fakeServer([
      reminder("a", "Basura", "2026-12-20", { recurrence: { unit: "WEEK", every: 1, anchor: "DUE", until: null, weekdays: [1, 3, 5] }, assigneeMemberIds: ["m1"], rotation }),
      reminder("b", "Plantas", "2026-12-21", { recurrence: monthly, assigneeMemberIds: ["m2"], rotation: { ...rotation, mode: "DAY", anchorDate: "2026-12-01", currentMemberId: null, nextMemberId: "m2" } }),
    ]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await waitFor(() => expect(item("Basura").textContent).toContain("Le toca a Ana · después, Bea"));
    expect(item("Basura").textContent).not.toContain("Asignado a");
    // Turno de quien sigue siendo ella misma: sin «después».
    expect(item("Plantas").textContent).toContain("Le toca a Bea");
    expect(item("Plantas").textContent).not.toContain("después");
  });

  it("RF-NUC-168: crea uno semanal L-X-V por turnos: ordena, quita y envía `rotation` sin asignados", async () => {
    const onDone = vi.fn();
    const server = fakeServer([]);
    await renderWithApp(<ReminderNewPage household={household} onDone={onDone} />, { fetch: server.fetch });
    await user.type(screen.getByLabelText("Título"), "Basura");
    // Sin repetición no se ofrecen los turnos.
    expect(screen.queryByLabelText("Quién lo hace")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Repetición"), "WEEK");
    for (const day of ["Lunes", "Miércoles", "Viernes"]) await user.click(screen.getByLabelText(day));
    await user.selectOptions(screen.getByLabelText("Quién lo hace"), "rotation");
    const turns = within(await screen.findByTestId("reminder-rotation"));
    // Sin miembros no se puede enviar.
    await user.click(screen.getByRole("button", { name: "Crear recordatorio" }));
    expect(screen.getByTestId("reminder-form-error").textContent).toBe("Añade al menos a una persona al turno");
    // Solo miembros activos; el que no tiene cuenta lo dice.
    const add = turns.getByLabelText("Añadir al turno") as HTMLSelectElement;
    expect([...add.options].map((option) => option.textContent)).toEqual(["Elige a una persona…", "Ana", "Bea", "Ciro (sin cuenta: no recibirá avisos)"]);
    await user.selectOptions(add, "m1");
    await user.selectOptions(turns.getByLabelText("Añadir al turno"), "m2");
    await user.selectOptions(turns.getByLabelText("Añadir al turno"), "m3");
    await user.click(turns.getByRole("button", { name: "Subir a Bea" }));
    await user.click(turns.getByRole("button", { name: "Quitar a Ciro del turno" }));
    expect(within(screen.getByTestId("reminder-rotation-members")).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1. Bea", "2. Ana"]);
    await user.selectOptions(turns.getByLabelText("Cómo se turnan"), "WEEK");
    expect((turns.getByLabelText("Empezar a contar desde") as HTMLInputElement).value).toBe("2026-12-20");
    await user.click(screen.getByRole("button", { name: "Crear recordatorio" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(server.writes).toEqual([
      [
        "POST /reminders",
        {
          title: "Basura",
          dueDate: "2026-12-20",
          recurrence: { unit: "WEEK", every: 1, anchor: "DUE", until: null, weekdays: [1, 3, 5] },
          leadTimes: [10080, 1440],
          rotation: { mode: "WEEK", memberIds: ["m2", "m1"], anchorDate: "2026-12-20" },
        },
      ],
    ]);
  });

  it("RF-NUC-168: al editar, quitar el turno envía `rotation: null`", async () => {
    const onDone = vi.fn();
    const server = fakeServer([reminder("a", "Basura", "2026-12-20", { recurrence: monthly, assigneeMemberIds: ["m1"], rotation })]);
    await renderWithApp(<ReminderEditPage household={household} reminderId="a" onDone={onDone} />, { fetch: server.fetch });
    expect(((await screen.findByLabelText("Quién lo hace")) as HTMLSelectElement).value).toBe("rotation");
    await screen.findByTestId("reminder-rotation-members");
    await user.selectOptions(screen.getByLabelText("Quién lo hace"), "fixed");
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(server.writes).toEqual([["PATCH /reminders/a", { rotation: null }]]);
  });
});

describe("RF-NUC-169 (web): rutinas y tomas sin confirmar", () => {
  it("RF-NUC-169 (c, d, e): el formulario envía «se omite», fuera de «Próximamente» y el aviso si sigue sin marcar", async () => {
    const onDone = vi.fn();
    const server = fakeServer([]);
    await renderWithApp(<ReminderNewPage household={household} onDone={onDone} />, { fetch: server.fetch });
    await user.type(screen.getByLabelText("Título"), "Dar de comer");
    // «Si no se marca» solo si se repite; el aviso por minutos, solo con hora.
    expect(screen.queryByLabelText("Si no se marca")).toBeNull();
    expect(screen.queryByLabelText(/sigue sin marcar/)).toBeNull();
    await user.click(screen.getByLabelText("Todo el día"));
    await user.selectOptions(screen.getByLabelText("Repetición"), "DAY");
    await user.selectOptions(screen.getByLabelText("Si no se marca"), "SKIP");
    await user.click(screen.getByLabelText(/Mostrar en «Próximamente»/));
    await user.type(screen.getByLabelText(/sigue sin marcar/), "45");
    await user.click(screen.getByRole("button", { name: "Crear recordatorio" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(server.writes[0]?.[1]).toMatchObject({ recurrence: { unit: "DAY" }, missedPolicy: "SKIP", showInCalendar: false, overdueNotifyMinutes: 45 });
  });

  it("RF-NUC-169 (k): «Sin confirmar (N)» encima de los pendientes, de la más antigua a la más reciente, con su día y hora y sin «Posponer»", async () => {
    const server = fakeServer([reminder("p", "Basura", "2026-12-20", { showInCalendar: false })], {
      unconfirmed: [take("u1", "2026-12-18T07:00:00.000Z"), take("u2", "2026-12-19T07:00:00.000Z")],
    });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    const section = await screen.findByTestId("reminders-unconfirmed");
    expect(within(section).getByRole("heading").textContent).toBe("Sin confirmar (2)");
    const rows = within(section).getAllByTestId("reminder-item");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/Sin confirmar · .*18 dic 2026, 8:00/), expect.stringMatching(/Sin confirmar · .*19 dic 2026, 8:00/)]);
    expect(server.unconfirmedReads).toEqual(["?status=UNCONFIRMED"]);
    // Va antes que los pendientes, que siguen enseñando los que no salen en «Próximamente».
    expect(section.compareDocumentPosition(screen.getByTestId("reminders-today")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const first = rows[0] as HTMLElement;
    expect(within(first).getByRole("button", { name: "Hecho: Pastilla" })).toBeDefined();
    expect(within(first).getByRole("button", { name: "Omitir: Pastilla" })).toBeDefined();
    expect(within(first).queryByTestId("reminder-snooze")).toBeNull();
    // Marcar una no toca las demás ni anuncia que la serie haya terminado.
    await user.click(within(first).getByRole("button", { name: "Omitir: Pastilla" }));
    await waitFor(() => expect(status().textContent).toBe("«Pastilla» omitido"));
    await waitFor(() => expect(within(screen.getByTestId("reminders-unconfirmed")).getByRole("heading").textContent).toBe("Sin confirmar (1)"));
    expect(server.writes).toEqual([["POST /reminders/u1/skip", null]]);
  });

  it("RF-NUC-169 (k): sin ninguna sin confirmar no hay sección; y con «Asignados a mí» se filtran también", async () => {
    const server = fakeServer([reminder("p", "Basura", "2026-12-20")]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Basura");
    await waitFor(() => expect(server.unconfirmedReads).toHaveLength(1));
    expect(screen.queryByTestId("reminders-unconfirmed")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Asignados a mí" }));
    await waitFor(() => expect(server.unconfirmedReads.at(-1)).toBe("?status=UNCONFIRMED&assignee=m1"));
  });

  it("RF-NUC-175: «Hecho» de lo que se cierra registrándolo abre su formulario sin tocar nada; sin permiso, solo se puede posponer", async () => {
    const server = fakeServer([reminder("v", "Vacuna A", "2026-12-20", { completionForm: { path: "/h/h1/pets/care-plans/cp1/record" } }), reminder("w", "Vacuna B", "2026-12-20", { completionForm: { path: null } })]);
    push.mockClear();
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Vacuna A");
    expect(within(item("Vacuna A")).queryByTestId("reminder-done-other")).toBeNull();
    expect(within(item("Vacuna B")).queryByTestId("reminder-done")).toBeNull();
    expect(within(item("Vacuna B")).getByTestId("reminder-snooze")).toBeDefined();
    await user.click(within(item("Vacuna A")).getByTestId("reminder-done"));
    expect(push).toHaveBeenCalledWith("/h/h1/pets/care-plans/cp1/record");
    expect(server.writes).toEqual([]);
  });

  it("RF-NUC-175 (e): lo que no se puede omitir no ofrece «Omitir»; lo demás, sí", async () => {
    const server = fakeServer([reminder("v", "Vacuna A", "2026-12-20", { canSkip: false }), reminder("b", "Basura", "2026-12-20")]);
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByText("Vacuna A");
    for (const title of ["Vacuna A", "Basura"]) await user.click(within(item(title)).getByTestId("reminder-more"));
    expect(within(item("Vacuna A")).queryByTestId("reminder-skip")).toBeNull();
    expect(within(item("Vacuna A")).getByTestId("reminder-snooze")).toBeDefined();
    expect(within(item("Basura")).getByTestId("reminder-skip")).toBeDefined();
  });

  it("RF-NUC-169 (i): con `canComplete: false` no hay botones de marcar", async () => {
    const server = fakeServer([reminder("p", "Pasear", "2026-12-20", { canComplete: false, canUpdate: false, canDelete: false })], { unconfirmed: [take("u1", "2026-12-18T07:00:00.000Z", { canComplete: false })] });
    await renderWithApp(<RemindersPage household={household} />, { fetch: server.fetch });
    await screen.findByTestId("reminders-unconfirmed");
    expect(within(item("Pasear")).queryAllByRole("button")).toEqual([]);
    expect(within(screen.getByTestId("reminders-unconfirmed")).queryAllByRole("button")).toEqual([]);
  });

  it("RF-NUC-169 (k): «Próximamente» pone primero las sin confirmar con su número, aunque no salgan en el calendario", async () => {
    const server = fakeServer([reminder("a", "Basura", "2026-12-20")], { unconfirmed: [take("u1", "2026-12-18T07:00:00.000Z"), take("u2", "2026-12-19T07:00:00.000Z")] });
    await renderWithApp(<UpcomingWidget householdId="h1" widgetId="core.upcoming" title="Próximamente" />, { fetch: server.fetch });
    const section = await screen.findByTestId("upcoming-unconfirmed");
    expect(within(section).getByRole("heading").textContent).toBe("Sin confirmar (2)");
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(section.compareDocumentPosition(screen.getByTestId("upcoming-list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Lo demás sale de la agenda, que ya deja fuera lo que no se muestra en el calendario.
    expect(server.calendarReads).toHaveLength(1);
    expect(Object.fromEntries(new URLSearchParams(server.unconfirmedReads[0]))).toMatchObject({ status: "UNCONFIRMED" });
    const first = within(section).getAllByRole("listitem")[0] as HTMLElement;
    expect(within(first).queryByTestId("upcoming-snooze")).toBeNull();
    // Pregunta cuándo, con la hora prevista (las 8:00 de Madrid) ya puesta.
    await user.click(within(first).getByRole("button", { name: "Hecho: Pastilla" }));
    expect((screen.getByLabelText("Día en que se hizo") as HTMLInputElement).value).toBe("2026-12-18");
    const time = screen.getByLabelText("Hora en que se hizo") as HTMLInputElement;
    expect(time.value).toBe("08:00");
    expect(server.writes).toEqual([]);
    fireEvent.change(time, { target: { value: "08:40" } });
    await user.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Hecho", hidden: true }));
    await waitFor(() => expect(status().textContent).toBe("«Pastilla» hecho"));
    expect(server.writes).toEqual([["POST /reminders/u1/complete", { doneAt: "2026-12-18T07:40:00.000Z" }]]);
    await waitFor(() => expect(within(screen.getByTestId("upcoming-unconfirmed")).getByRole("heading").textContent).toBe("Sin confirmar (1)"));
  });
});
