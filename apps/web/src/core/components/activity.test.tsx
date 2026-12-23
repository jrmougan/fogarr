import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry } from "@fogarr/core/contract";
import { toHouseholdView, type HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { ActivityPage } from "./activity-page";
import { ActivityTimeline } from "./activity-timeline";
import { groupActivityByDay, parseActivitySearch, type ActivitySearch } from "./activity-view";

// Página de actividad y cronología de una ficha con los componentes, los hooks compartidos y los
// textos de verdad; el servidor es un `fetch` de prueba que anota lo pedido.

const push = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ history: { push } }) }));

const household = (overrides: Partial<HouseholdView> = {}): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: ["pets", "vehicles"],
  inactiveModules: [{ id: "lists", name: "Listas" }],
  permissions: ["core.activity.read", "pets.pet.read"],
  ...overrides,
});

function entry(id: string, overrides: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    id,
    event: "pets.pet.updated",
    module: "pets",
    actorKind: "user",
    actor: { memberId: "m1", displayName: "Ana" },
    summary: `Entrada ${id}`,
    ref: null,
    changes: null,
    createdAt: "2026-12-20T08:05:00.000Z",
    ...overrides,
  };
}

const luna = { moduleId: "pets", entityType: "pet", entityId: "p1" };
const gone = { moduleId: "pets", entityType: "pet", entityId: "p9" };

function fakeServer(answer: (params: URLSearchParams, call: number) => { items: ActivityEntry[]; nextCursor: string | null } | null) {
  const reads: string[] = [];
  const resolved: unknown[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/members")) {
      return Response.json({
        items: [{ id: "m2", displayName: "Berta", avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf: false, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null }],
        nextCursor: null,
      });
    }
    if (url.pathname.endsWith("/entities/resolve")) {
      resolved.push(await request.json());
      return Response.json({ items: [{ ref: luna, title: "Luna", icon: "PawPrint", href: "/h/h1/pets/p1" }], nextCursor: null });
    }
    reads.push(url.search);
    const page = answer(url.searchParams, reads.length);
    return page ? Response.json(page) : new Response(null, { status: 500 });
  };
  return { fetch, reads, resolved };
}

function Page({ initial = {}, view = household() }: { initial?: ActivitySearch; view?: HouseholdView }) {
  const [search, setSearch] = useState(initial);
  return (
    <>
      <ActivityPage household={view} registry={webRegistry} search={search} onSearch={setSearch} />
      <output data-testid="url">{JSON.stringify(search)}</output>
    </>
  );
}

const user = userEvent.setup();

beforeEach(() => {
  // Las 10:00 del 20 de diciembre de 2026 en Madrid.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T09:00:00.000Z") });
  push.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RF-NUC-111 (web): página de actividad", () => {
  it("RF-NUC-111: los filtros de la URL se validan; lo que no se entiende se ignora", () => {
    expect(parseActivitySearch({ module: "pets", member: "m1", otra: 1 })).toEqual({ module: "pets", member: "m1" });
    expect(parseActivitySearch({ module: "core" })).toEqual({ module: "core" });
    expect(parseActivitySearch({ module: "tesla", member: "../x" })).toEqual({});
    expect(parseActivitySearch({ module: 3, member: ["m1"] })).toEqual({});
  });

  it("RF-NUC-111: los días son los de la zona del hogar", () => {
    // 23:30 UTC del 19 ya es el día 20 en Madrid.
    const days = groupActivityByDay(["2026-12-19T23:30:00.000Z", "2026-12-19T22:30:00.000Z"], (value) => value, "Europe/Madrid");
    expect(days.map((day) => day.day)).toEqual(["2026-12-20", "2026-12-19"]);
  });

  it("RF-NUC-111: agrupa por día, dice quién, qué y cuándo, y enlaza solo lo que el servidor resuelve", async () => {
    const server = fakeServer(() => ({
      items: [
        entry("1", { ref: luna }),
        entry("2", { ref: gone, actorKind: "api" }),
        entry("3", { actorKind: "system", actor: null, createdAt: "2026-12-19T10:00:00.000Z" }),
        entry("4", { actor: null, createdAt: "2026-12-01T10:00:00.000Z" }),
      ],
      nextCursor: null,
    }));
    await renderWithApp(<Page />, { fetch: server.fetch });
    const link = await screen.findByRole("link", { name: "Entrada 1" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Hoy", "Ayer", "martes, 1 de diciembre de 2026"]);
    expect(screen.getAllByTestId("activity-actor").map((actor) => actor.textContent)).toEqual(["Ana", "Ana · mediante API", "fogarr", "Antiguo miembro"]);
    expect(screen.getAllByTestId("activity-entry")[0]?.querySelector("time")?.textContent).toBe("09:05");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    // Una sola petición para toda la página.
    expect(server.resolved).toEqual([{ refs: [luna, gone] }]);
    await user.click(link);
    expect(push).toHaveBeenCalledWith("/h/h1/pets/p1");
  });

  it("RF-NUC-111: «Cargar más» sigue el cursor y continúa el mismo día", async () => {
    const server = fakeServer((params) => (params.get("cursor") ? { items: [entry("2")], nextCursor: null } : { items: [entry("1")], nextCursor: "c1" }));
    await renderWithApp(<Page />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("activity-load-more"));
    await waitFor(() => expect(screen.getAllByTestId("activity-entry")).toHaveLength(2));
    expect(screen.getAllByTestId("activity-day")).toHaveLength(1);
    expect(screen.queryByTestId("activity-load-more")).toBeNull();
    expect(server.reads).toEqual(["", "?cursor=c1"]);
  });

  it("RF-NUC-111: filtra por módulo y persona en la URL; ofrece los accesibles y los desactivados", async () => {
    const server = fakeServer((params) => ({ items: params.size > 0 ? [] : [entry("1")], nextCursor: null }));
    await renderWithApp(<Page />, { fetch: server.fetch });
    await screen.findByText("Entrada 1");
    const modules = screen.getByLabelText("Módulo") as HTMLSelectElement;
    // Sin ningún permiso de Vehículos, no se ofrece.
    expect([...modules.options].map((option) => option.textContent)).toEqual(["Todos los módulos", "Hogar", "Mascotas", "Listas (desactivado)"]);
    fireEvent.change(modules, { target: { value: "lists" } });
    await waitFor(() => expect(server.reads.at(-1)).toBe("?module=lists"));
    fireEvent.change(screen.getByLabelText("Persona"), { target: { value: "m2" } });
    await waitFor(() => expect(server.reads.at(-1)).toBe("?module=lists&member=m2"));
    expect(screen.getByTestId("url").textContent).toBe('{"module":"lists","member":"m2"}');
    expect((await screen.findByTestId("activity-page-empty")).textContent).toContain("No hay actividad con estos filtros");
    await user.click(screen.getByRole("button", { name: "Quitar filtros" }));
    expect(await screen.findByText("Entrada 1")).toBeDefined();
    expect(screen.getByTestId("url").textContent).toBe("{}");
  });

  it("RF-NUC-111: un módulo de la URL sin acceso no filtra; una persona que ya no está se ve en el filtro", async () => {
    const server = fakeServer(() => ({ items: [], nextCursor: null }));
    await renderWithApp(<Page initial={{ module: "vehicles", member: "m7" }} />, { fetch: server.fetch });
    await screen.findByTestId("activity-page-empty");
    expect(server.reads).toEqual(["?member=m7"]);
    const person = screen.getByLabelText("Persona") as HTMLSelectElement;
    await waitFor(() => expect(person.selectedOptions[0]?.textContent).toBe("Antiguo miembro"));
  });

  it("RF-NUC-111: vacía lo dice; si falla, se reintenta", async () => {
    const server = fakeServer((_params, call) => (call === 1 ? null : { items: [], nextCursor: null }));
    await renderWithApp(<Page />, { fetch: server.fetch });
    expect((await screen.findByRole("alert")).textContent).toBe("El servidor ha tenido un problema y no ha podido responder. Espera un momento y vuelve a probar");
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect((await screen.findByTestId("activity-page-empty")).textContent).toBe("Todavía no hay actividad");
  });

  it("RF-NUC-111: el hogar separa los módulos desactivados que esta web conoce y el tipo admite", () => {
    const module = (id: string, enabled: boolean, allowed = true) => ({ id, enabled, allowed, name: id.toUpperCase(), icon: "Circle", version: 1 });
    const view = toHouseholdView(
      { ...household(), currency: "EUR", locale: "es", modules: [module("pets", true), module("lists", false), module("vehicles", false, false), module("tesla", false)] } as Parameters<typeof toHouseholdView>[0],
      (id) => id !== "tesla",
    );
    expect(view.modules).toEqual(["pets"]);
    expect(view.inactiveModules).toEqual([{ id: "lists", name: "LISTS" }]);
  });
});

describe("RF-NUC-112 (web): historial en la ficha de una entidad", () => {
  const timeline = (view = household()) => <ActivityTimeline household={view} entity={{ moduleId: "pets", entityType: "pet", entityId: "p1" }} />;

  it("RF-NUC-112: plegado no pide nada; al abrirlo enseña el antes y el después de cada campo", async () => {
    const server = fakeServer(() => ({
      items: [
        entry("1", {
          ref: luna,
          details: [
            { field: "name", label: "Nombre", from: "Lola", to: "Luna" },
            { field: "breed", label: "Raza", from: null, to: "Galgo" },
            { field: "notes", label: "Notas", from: null, to: null },
          ],
        }),
      ],
      nextCursor: null,
    }));
    await renderWithApp(timeline(), { fetch: server.fetch });
    const toggle = screen.getByRole("button", { name: "Historial de cambios" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(server.reads).toEqual([]);
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const changes = await screen.findByTestId("activity-changes");
    expect(within(changes).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Nombre: Lola → Luna", "Raza: sin valor → Galgo", "Notas: ha cambiado"]);
    expect(server.reads).toEqual(["?refModule=pets&refType=pet&refId=p1&limit=20"]);
    // Ya se está en la ficha: no se enlaza a sí misma ni se resuelve nada.
    expect(screen.queryByRole("link")).toBeNull();
    expect(server.resolved).toEqual([]);
    await user.click(toggle);
    expect(screen.queryByTestId("entity-activity")).toBeNull();
  });

  it("RF-NUC-112: sin entradas dice que no hay nada anotado, no que nada haya cambiado", async () => {
    await renderWithApp(timeline(), { fetch: fakeServer(() => ({ items: [], nextCursor: null })).fetch });
    await user.click(screen.getByTestId("entity-timeline-toggle"));
    expect((await screen.findByTestId("entity-activity-empty")).textContent).toBe("No hay cambios anotados");
  });

  it("RF-NUC-112: sin `core.activity.read` no se pinta", async () => {
    await renderWithApp(timeline(household({ permissions: [] })));
    expect(screen.queryByTestId("entity-timeline")).toBeNull();
  });
});
