import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEntry, CalendarFeed, Reminder } from "@fogarr/core/contract";
import type { CalendarSearch, ModuleDescriptor } from "@fogarr/core/kernel";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { CalendarPage } from "./calendar-page";
import { SettingsCalendarPage } from "./settings-calendar-page";
import { UpcomingWidget } from "./upcoming-widget";

// Agenda, vista mensual, feeds ICS y «Próximamente» con los componentes, los hooks compartidos y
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
  modules: ["vehicles"],
  permissions: ["core.calendar.read", "core.reminder.create", "core.reminder.complete"],
};
const registry = { descriptors: [{ id: "vehicles", nameKey: "vehicles.module.name", icon: "Car" } as ModuleDescriptor] };

function reminder(id: string, title: string, dueOn: string, overrides: Partial<Reminder> = {}): Reminder {
  return {
    id,
    ref: null,
    path: `/h/h1/reminders/${id}/edit`,
    kind: "core.manual",
    title,
    notes: null,
    dueDate: dueOn,
    dueAt: null,
    dueOn,
    recurrence: null,
    leadTimes: [],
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

function fromReminder(item: Reminder): CalendarEntry {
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
    ref: null,
    path: item.path,
    overdue: item.overdue,
    amount: null,
    reminder: item,
  };
}

function moduleEntry(id: string, title: string, date: string, overrides: Partial<CalendarEntry> = {}): CalendarEntry {
  return {
    id: `vehicles:itv:${id}`,
    source: "module",
    moduleId: "vehicles",
    kind: "vehicles.itv",
    title,
    date,
    allDay: true,
    startsAt: null,
    endsAt: null,
    icon: null,
    memberIds: [],
    ref: { moduleId: "vehicles", entityType: "vehicle", entityId: id },
    path: `/h/h1/vehicles/${id}`,
    overdue: false,
    amount: null,
    reminder: null,
    ...overrides,
  };
}

const member = (id: string, displayName: string) => ({
  id,
  displayName,
  avatar: null,
  color: null,
  role: "MEMBER",
  status: "ACTIVE",
  hasAccount: true,
  isSelf: id === "m1",
  joinedAt: "2026-01-01T00:00:00.000Z",
  leftAt: null,
});

interface Options {
  errors?: Array<{ moduleId: string; code: string }>;
  truncated?: boolean;
  calendar?: (url: URL) => Response | undefined;
  feeds?: CalendarFeed[];
  create?: () => Response;
}

const feed = (id: string, name: string, overrides: Partial<CalendarFeed> = {}): CalendarFeed => ({
  id,
  name,
  tokenPrefix: "fgc_AbCd",
  modules: null,
  onlyMine: false,
  includeAmounts: false,
  createdAt: "2026-12-01T10:00:00.000Z",
  lastAccessedAt: null,
  ...overrides,
});

/** Servidor falso con estado: cerrar un recordatorio lo quita de la agenda. */
function fakeServer(initial: { reminders?: Reminder[]; modules?: CalendarEntry[] } = {}, options: Options = {}) {
  let pending = [...(initial.reminders ?? [])];
  let feeds = [...(options.feeds ?? [])];
  const reads: URL[] = [];
  const writes: Array<[string, unknown]> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (request.method === "GET") {
      if (path === "") return Response.json({ id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", locale: "es", icon: null, permissions: household.permissions, modules: [] });
      if (path === "/members") return Response.json({ items: [member("m1", "Ana"), member("m2", "Bea")], nextCursor: null });
      if (path === "/calendar") {
        reads.push(url);
        const items = [...pending.map(fromReminder), ...(initial.modules ?? [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        return options.calendar?.(url) ?? Response.json({ items, errors: options.errors ?? [], truncated: options.truncated ?? false });
      }
      if (path === "/calendar/feeds") return Response.json({ items: feeds });
      return Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });
    }
    const text = await request.text();
    const body = text ? JSON.parse(text) : null;
    writes.push([`${request.method} ${path}`, body]);
    if (path === "/calendar/feeds") {
      if (options.create) return options.create();
      const created = feed("f-new", body.name, { modules: body.modules ?? null, onlyMine: body.onlyMine ?? false, includeAmounts: body.includeAmounts ?? false, tokenPrefix: "fgc_Zz9x" });
      feeds = [created, ...feeds];
      return Response.json({ feed: created, url: `http://fogarr.test/api/v1/calendar/feed/fgc_Zz9x${"a".repeat(39)}.ics` }, { status: 201 });
    }
    if (request.method === "DELETE" && path.startsWith("/calendar/feeds/")) {
      const id = path.split("/")[3] ?? "";
      feeds = feeds.filter((item) => item.id !== id);
      return Response.json({ id, revoked: true });
    }
    const [, , id, action] = path.split("/");
    const target = pending.find((item) => item.id === id);
    if (!target) return Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });
    if (action === "snooze") {
      const saved = { ...target, snoozedUntil: `${body.until}T08:00:00.000Z` };
      pending = pending.map((item) => (item.id === id ? saved : item));
      return Response.json(saved);
    }
    pending = pending.filter((item) => item.id !== id);
    return Response.json({ reminder: { ...target, status: action === "skip" ? "SKIPPED" : "DONE" }, next: null });
  };
  return { fetch, reads, writes };
}

/** La página con su búsqueda en estado, como la ruta con la URL. */
function Harness({ initial = {}, onSearch, target = household }: { initial?: CalendarSearch; onSearch?: (next: CalendarSearch) => void; target?: HouseholdView }) {
  const [search, setSearch] = useState<CalendarSearch>(initial);
  return (
    <CalendarPage
      household={target}
      registry={registry}
      search={search}
      onSearch={(next) => {
        onSearch?.(next);
        setSearch(next);
      }}
    />
  );
}

const user = userEvent.setup();
const params = (url: URL | undefined) => Object.fromEntries(url?.searchParams ?? []);
/** Las listas viajan en la URL con corchetes (`modules[0]=core`), como las serializa el cliente. */
const modulesOf = (url: URL | undefined) => [...(url?.searchParams ?? [])].filter(([key]) => key.startsWith("modules")).map(([, value]) => value);
const entry = (title: string) => document.querySelector(`[data-testid="calendar-entry"][data-title="${title}"]`) as HTMLElement;
const dialogButton = (name: string) => within(document.querySelector("dialog") as HTMLElement).getByRole("button", { name, hidden: true });

beforeEach(() => {
  // Lunes 21 de diciembre, 00:30 en Madrid: en UTC todavía es el 20.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T23:30:00.000Z") });
  push.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RF-NUC-100 (web): agenda del hogar", () => {
  it("pide de hoy a 90 días con los vencidos y agrupa en Vencido, Hoy, Mañana, Esta semana y por mes, con icono, miembros y enlace", async () => {
    const server = fakeServer({
      reminders: [
        reminder("a", "Seguro", "2026-12-10", { overdue: true }),
        reminder("b", "Basura", "2026-12-21", { assigneeMemberIds: ["m2"] }),
        reminder("c", "Dentista", "2026-12-22", { dueDate: null, dueAt: "2026-12-22T17:30:00.000Z" }),
      ],
      modules: [moduleEntry("v1", "ITV del coche", "2026-12-26", { memberIds: ["m1", "m2"] }), moduleEntry("v2", "Seguro del coche", "2027-01-15")],
    });
    await renderWithApp(<Harness />, { fetch: server.fetch });
    await screen.findByTestId("calendar-agenda");
    expect(params(server.reads[0])).toEqual({ from: "2026-12-21", to: "2027-03-21", includeOverdue: "true" });
    const sections = [...document.querySelectorAll("[data-section]")].map((section) => [section.getAttribute("data-section"), section.querySelector("h2")?.textContent]);
    expect(sections).toEqual([
      ["overdue", "Vencido"],
      ["today", "Hoy"],
      ["tomorrow", "Mañana"],
      ["thisWeek", "Esta semana"],
      ["month:2027-01", "Enero de 2027"],
    ]);
    expect(entry("Seguro").textContent).toContain("Vencido");
    expect(entry("Basura").textContent).toContain("Asignado a Bea");
    expect(entry("Dentista").textContent).toContain("18:30");
    const itv = entry("ITV del coche");
    expect(itv.textContent).toContain("Vehículos");
    expect(itv.textContent).toContain("Asignado a Ana y Bea");
    expect(within(itv).getByRole("link", { name: "ITV del coche" }).getAttribute("href")).toBe("/h/h1/vehicles/v1");
    // Un elemento de módulo no tiene acciones de recordatorio.
    expect(within(itv).queryByTestId("calendar-done")).toBeNull();
    expect(screen.getByTestId("calendar-new-reminder").getAttribute("href")).toBe("/h/h1/reminders/new");
  });

  it("RF-NUC-104: un módulo que falla se avisa con su nombre y el resto se pinta; el corte también se avisa", async () => {
    const server = fakeServer({ reminders: [reminder("b", "Basura", "2026-12-21")] }, { errors: [{ moduleId: "vehicles", code: "TIMEOUT" }], truncated: true });
    await renderWithApp(<Harness />, { fetch: server.fetch });
    expect((await screen.findByTestId("calendar-provider-error")).textContent).toBe("No se han podido cargar los datos de Vehículos");
    expect(screen.getByTestId("calendar-truncated")).toBeDefined();
    expect(entry("Basura")).not.toBeNull();
  });

  it("vacío lo dice; si la consulta falla, reintentar", async () => {
    let fail = true;
    const server = fakeServer({}, { calendar: () => (fail ? new Response(null, { status: 500 }) : undefined) });
    await renderWithApp(<Harness />, { fetch: server.fetch });
    expect((await screen.findByTestId("calendar-error")).textContent).toBe("No se ha podido cargar la agenda");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect((await screen.findByTestId("calendar-empty")).textContent).toContain("No hay nada en la agenda");
  });

  it("sin permiso de crear o con el hogar archivado no hay «Nuevo recordatorio» ni acciones", async () => {
    const server = fakeServer({ reminders: [reminder("b", "Basura", "2026-12-21")] });
    await renderWithApp(<Harness target={{ ...household, status: "ARCHIVED" }} />, { fetch: server.fetch });
    await screen.findByTestId("calendar-archived");
    await waitFor(() => expect(entry("Basura")).not.toBeNull());
    expect(screen.queryByTestId("calendar-new-reminder")).toBeNull();
    expect(screen.queryByTestId("calendar-done")).toBeNull();
  });
});

describe("RF-NUC-102 (web): filtros en la URL", () => {
  it("las fuentes y «Solo lo mío» van a la búsqueda y a la consulta", async () => {
    const onSearch = vi.fn();
    const server = fakeServer({ reminders: [reminder("b", "Basura", "2026-12-21")] });
    await renderWithApp(<Harness onSearch={onSearch} />, { fetch: server.fetch });
    await screen.findByTestId("calendar-agenda");
    await user.click(screen.getByRole("button", { name: "Vehículos" }));
    expect(onSearch).toHaveBeenLastCalledWith({ modules: "vehicles" });
    await waitFor(() => expect(modulesOf(server.reads.at(-1))).toEqual(["vehicles"]));
    await user.click(screen.getByLabelText(/Solo lo mío/));
    expect(onSearch).toHaveBeenLastCalledWith({ modules: "vehicles", mine: "yes" });
    await waitFor(() => expect(server.reads.at(-1)?.searchParams.get("member")).toBe("m1"));
    // Marcar todas las fuentes es lo mismo que «Todo».
    await user.click(screen.getByRole("button", { name: "Recordatorios" }));
    expect(onSearch).toHaveBeenLastCalledWith({ mine: "yes" });
    expect(screen.getByRole("button", { name: "Todo" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("al abrir con filtros en la URL los aplica", async () => {
    const server = fakeServer();
    await renderWithApp(<Harness initial={{ modules: "core", mine: "yes" }} />, { fetch: server.fetch });
    await screen.findByTestId("calendar-empty");
    expect(modulesOf(server.reads[0])).toEqual(["core"]);
    expect(server.reads[0]?.searchParams.get("member")).toBe("m1");
    expect(screen.getByTestId("calendar-empty").textContent).toBe("No hay nada con estos filtros");
    expect((screen.getByLabelText(/Solo lo mío/) as HTMLInputElement).checked).toBe(true);
  });
});

describe("RF-NUC-103 (web): acciones desde la agenda", () => {
  it("«Hecho», «Posponer» a una semana y «Omitir» sobre los recordatorios", async () => {
    const server = fakeServer({ reminders: [reminder("a", "Basura", "2026-12-21"), reminder("b", "Riego", "2026-12-22", { recurrence: { unit: "DAY", every: 2, anchor: "DUE", until: null } }), reminder("c", "Poda", "2026-12-23")] });
    await renderWithApp(<Harness />, { fetch: server.fetch });
    await screen.findByTestId("calendar-agenda");
    await user.click(screen.getByRole("button", { name: "Hecho: Basura" }));
    await waitFor(() => expect(entry("Basura")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Posponer: Poda" }));
    const select = within(document.querySelector("dialog") as HTMLElement).getByLabelText("Posponer hasta");
    await user.selectOptions(select, "7");
    await user.click(dialogButton("Posponer"));
    await waitFor(() => expect(screen.getByTestId("reminder-status").textContent).toContain("Poda"));

    // Se repite: «Omitir» no pregunta.
    await user.click(screen.getByRole("button", { name: "Omitir: Riego" }));
    await waitFor(() => expect(entry("Riego")).toBeNull());
    expect(server.writes).toEqual([
      ["POST /reminders/a/complete", null],
      ["POST /reminders/c/snooze", { until: "2026-12-28" }],
      ["POST /reminders/b/skip", null],
    ]);
  });
});

describe("RF-NUC-101 (web): vista mensual", () => {
  it("cuadrícula desde el lunes con puntos por día, navegación por meses y lista del día elegido", async () => {
    const onSearch = vi.fn();
    const server = fakeServer({
      reminders: [reminder("a", "Basura", "2026-12-21"), reminder("b", "Riego", "2026-12-21")],
      modules: [moduleEntry("v1", "ITV del coche", "2026-12-26"), ...["x", "y", "z", "w"].map((id) => moduleEntry(id, `Cita ${id}`, "2026-12-30"))],
    });
    await renderWithApp(<Harness initial={{ view: "month" }} onSearch={onSearch} />, { fetch: server.fetch });
    await screen.findByTestId("calendar-month");
    expect(params(server.reads[0])).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(screen.getByTestId("calendar-month-title").textContent).toBe("Diciembre de 2026");
    const days = screen.getAllByTestId("calendar-day");
    expect(days).toHaveLength(35);
    expect(days[0]?.getAttribute("data-date")).toBe("2026-11-30");
    await waitFor(() => expect(document.querySelector('[data-date="2026-12-21"]')?.getAttribute("data-count")).toBe("2"));
    const today = document.querySelector('[data-testid="calendar-day"][data-date="2026-12-21"]') as HTMLElement;
    expect(today.getAttribute("aria-current")).toBe("date");
    expect(today.getAttribute("aria-pressed")).toBe("true");
    expect(today.getAttribute("aria-label")).toBe("lunes, 21 de diciembre: 2 elementos");
    expect(within(today).getByTestId("calendar-day-dots").children).toHaveLength(2);
    // Con más de 3, el número.
    expect(within(document.querySelector('[data-testid="calendar-day"][data-date="2026-12-30"]') as HTMLElement).getByTestId("calendar-day-count").textContent).toBe("4");
    expect(within(screen.getByTestId("calendar-day-list")).getAllByTestId("calendar-entry")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: /^sábado, 26 de diciembre/ }));
    expect(onSearch).toHaveBeenLastCalledWith({ view: "month", month: "2026-12", day: "2026-12-26" });
    expect(within(screen.getByTestId("calendar-day-list")).getByText("ITV del coche")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Mes siguiente" }));
    expect(onSearch).toHaveBeenLastCalledWith({ view: "month", month: "2027-01" });
    await waitFor(() => expect(params(server.reads.at(-1))).toEqual({ from: "2027-01-01", to: "2027-01-31" }));
    expect(screen.getByTestId("calendar-month-title").textContent).toBe("Enero de 2027");
    await user.click(screen.getByTestId("calendar-month-today"));
    expect(onSearch).toHaveBeenLastCalledWith({ view: "month" });

    await user.click(screen.getByTestId("calendar-view-agenda"));
    expect(onSearch).toHaveBeenLastCalledWith({});
  });
});

describe("RF-NUC-105 (web): calendarios suscritos", () => {
  it("crea uno: la URL se ve una vez con cómo suscribirse; después, solo el prefijo en la lista", async () => {
    const server = fakeServer();
    await renderWithApp(<SettingsCalendarPage household={household} registry={registry} />, { fetch: server.fetch });
    expect((await screen.findByTestId("calendar-feeds-empty")).textContent).toBe("No tienes calendarios suscritos en este hogar");
    expect((screen.getByLabelText(/Incluir importes/) as HTMLInputElement).checked).toBe(false);
    await user.type(screen.getByLabelText("Nombre"), "Móvil");
    await user.click(screen.getByLabelText("Vehículos"));
    await user.click(screen.getByLabelText(/^Solo lo mío/));
    await user.click(screen.getByRole("button", { name: "Crear calendario" }));
    const url = (await screen.findByTestId("calendar-feed-url")) as HTMLInputElement;
    expect(url.value).toMatch(/\/api\/v1\/calendar\/feed\/fgc_.+\.ics$/);
    expect(screen.getByTestId("calendar-feed-warning").textContent).toContain("Quien tenga este enlace");
    expect(server.writes).toEqual([["POST /calendar/feeds", { name: "Móvil", onlyMine: true, includeAmounts: false, modules: ["vehicles"] }]]);
    const item = await screen.findByText(/Incluye: Vehículos/);
    expect(item.closest("li")?.textContent).toContain("fgc_Zz9x…");
    expect(item.closest("li")?.textContent).toContain("Solo lo mío");
    await user.click(screen.getByTestId("calendar-feed-done"));
    expect(screen.queryByTestId("calendar-feed-url")).toBeNull();
    expect(document.body.textContent).not.toContain("a".repeat(39));
  });

  it("el límite y la falta de sesión web se explican; revocar pide confirmación", async () => {
    let response = () => Response.json({ defined: true, code: "CALENDAR_FEED_LIMIT", status: 409, message: "x" }, { status: 409 });
    const server = fakeServer({}, { feeds: [feed("f1", "Tableta", { lastAccessedAt: "2026-12-19T10:00:00.000Z" })], create: () => response() });
    await renderWithApp(<SettingsCalendarPage household={household} registry={registry} />, { fetch: server.fetch });
    const item = (await screen.findByText(/Tableta/)).closest("li") as HTMLElement;
    expect(item.textContent).toContain("Incluye todo");
    expect(item.textContent).toContain("Última descarga");
    await user.type(screen.getByLabelText("Nombre"), "Otro");
    await user.click(screen.getByRole("button", { name: "Crear calendario" }));
    expect((await screen.findByTestId("calendar-feed-create-error")).textContent).toContain("Has llegado al máximo de calendarios suscritos");
    response = () => Response.json({ defined: true, code: "FORBIDDEN", status: 403, message: "x" }, { status: 403 });
    await user.click(screen.getByRole("button", { name: "Crear calendario" }));
    await waitFor(() => expect(screen.getByTestId("calendar-feed-create-error").textContent).toBe("Los calendarios suscritos solo se crean desde la web, con la sesión iniciada."));

    await user.click(screen.getByRole("button", { name: "Revocar: Tableta" }));
    await user.click(dialogButton("Revocar"));
    await waitFor(() => expect(screen.getByTestId("calendar-feeds-empty")).toBeDefined());
    expect(server.writes.at(-1)).toEqual(["DELETE /calendar/feeds/f1", null]);
  });
});

describe("RF-NUC-64 (a) («Próximamente») con los módulos", () => {
  it("enseña los elementos de los módulos con su enlace y avisa, discreto, de un módulo que falló", async () => {
    const server = fakeServer(
      { reminders: [reminder("a", "Basura", "2026-12-21")], modules: [moduleEntry("v1", "ITV del coche", "2026-12-26", { icon: "Car" })] },
      { errors: [{ moduleId: "vehicles", code: "FAILED" }] },
    );
    await renderWithApp(<UpcomingWidget householdId="h1" widgetId="core.upcoming" title="Próximamente" />, { fetch: server.fetch });
    const rows = within(await screen.findByTestId("upcoming-list")).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("data-reminder")).toBe("Basura");
    expect(within(rows[1] as HTMLElement).getByRole("link", { name: "ITV del coche" }).getAttribute("href")).toBe("/h/h1/vehicles/v1");
    expect(within(rows[1] as HTMLElement).queryByTestId("upcoming-done")).toBeNull();
    expect(screen.getByTestId("upcoming-partial").textContent).toBe("Faltan los datos de Vehículos");
  });
});
