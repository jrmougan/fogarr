import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchQueryOutput } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { HouseholdSearch, routerHref } from "./household-search";

const push = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ pathname: "/h/h1" }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ history: { push } }),
  useLocation: () => route.pathname,
}));

const household = (permissions = ["core.search.use"]): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: ["pets", "vehicles", "expenses"],
  permissions,
});

const result = (moduleId: string, entityType: string, entityId: string, title: string, href: string, subtitle: string | null = null) => ({ ref: { moduleId, entityType, entityId }, title, subtitle, icon: "Receipt", href });
const FOUND: SearchQueryOutput = {
  groups: [
    { id: "expenses", moduleId: "expenses", label: "Gastos", icon: "Receipt", hasMore: true, moreHref: "/h/h1/expenses?q=2026", items: [result("expenses", "expense", "e1", "Seguro 2026", "/h/h1/expenses/e1", "120,00 €")] },
    { id: "pets", moduleId: "pets", label: "Mascotas", icon: "PawPrint", hasMore: true, moreHref: null, items: [result("pets", "pet", "p1", "Luna", "/h/h1/pets/p1")] },
  ],
  errors: [],
};
const NOTHING: SearchQueryOutput = { groups: [], errors: [] };

function fakeServer(answer: (q: string) => SearchQueryOutput | Response | Promise<SearchQueryOutput>) {
  const asked: string[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    asked.push(q);
    const output = await answer(q);
    return output instanceof Response ? output : Response.json(output);
  };
  return { asked, fetch };
}

async function open(server = fakeServer(() => FOUND), permissions?: string[]) {
  await renderWithApp(<HouseholdSearch household={household(permissions)} descriptors={webRegistry.descriptors} />, { fetch: server.fetch });
  return server;
}

const user = userEvent.setup();
const field = () => screen.getByRole("combobox", { name: "Qué buscas" });
const status = () => screen.getByTestId("search-status").textContent;
const activeOption = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "");

// jsdom no implementa el modo modal de `<dialog>`: se imita con su atributo `open`.
const proto = HTMLDialogElement.prototype;
const native = { showModal: proto.showModal, close: proto.close };
beforeAll(() => {
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterAll(() => {
  Object.assign(proto, native);
});
beforeEach(() => {
  push.mockClear();
  route.pathname = "/h/h1";
});

describe("RF-NUC-63 y RF-NUC-120 (web): buscador del hogar", () => {
  it("RF-NUC-63: se abre desde la cabecera; Escape lo cierra y devuelve el foco", async () => {
    await open();
    const button = screen.getByRole("button", { name: "Buscar en el hogar" });
    await user.click(button);
    expect(screen.getByRole("dialog", { name: "Buscar en el hogar" })).toBeDefined();
    expect(document.activeElement).toBe(field());
    expect(status()).toBe("Escribe al menos 2 caracteres");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("RF-NUC-120: sin `core.search.use` no hay botón ni atajo", async () => {
    await open(undefined, []);
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("RF-NUC-120: `Ctrl+K` y `⌘K` lo abren, salvo con otro diálogo modal abierto", async () => {
    await open();
    const other = document.body.appendChild(document.createElement("dialog"));
    other.showModal();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
    other.remove();
    // `false`: se ha evitado lo que haría el navegador.
    expect(fireEvent.keyDown(window, { key: "k", ctrlKey: true })).toBe(false);
    expect(field()).toBeDefined();
    await user.keyboard("{Escape}");
    fireEvent.keyDown(window, { key: "K", metaKey: true });
    expect(field()).toBeDefined();
  });

  it("RF-NUC-120: agrupa los resultados y se recorren con las flechas; Enter abre y cierra", async () => {
    const server = await open();
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "seguro");
    const list = await screen.findByRole("listbox", { name: "Resultados" });
    await waitFor(() => expect(status()).toBe("2 resultados"));
    // Una sola petición: la de lo último que se ha escrito.
    expect(server.asked).toEqual(["seguro"]);
    expect(within(list).getAllByRole("group").map((group) => group.getAttribute("aria-labelledby")).map((id) => document.getElementById(id ?? "")?.textContent)).toEqual(["Gastos", "Mascotas (solo el primero)"]);
    expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual(["Seguro 2026120,00 €", "Ver más en Gastos", "Luna"]);
    expect(activeOption()?.textContent).toContain("Seguro 2026");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(activeOption()?.textContent).toBe("Luna");
    expect(activeOption()?.getAttribute("aria-selected")).toBe("true");
    // Da la vuelta.
    await user.keyboard("{ArrowDown}");
    expect(activeOption()?.textContent).toContain("Seguro 2026");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(push).toHaveBeenCalledWith("/h/h1/pets/p1");
    expect(screen.queryByRole("combobox")).toBeNull();
    // Al volver a abrirlo no recuerda nada.
    await user.click(screen.getByTestId("nav-search"));
    expect((field() as HTMLInputElement).value).toBe("");
  });

  it("RF-NUC-120: «Ver más» lleva a la pantalla del módulo con lo buscado como texto", async () => {
    await open();
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "2026");
    await user.click(await screen.findByTestId("search-more"));
    expect(push).toHaveBeenCalledWith("/h/h1/expenses?q=%222026%22");
    expect(routerHref("/h/h1/contacts?q=perez%20gil")).toBe("/h/h1/contacts?q=perez+gil");
    expect(routerHref("/h/h1/contacts/c1")).toBe("/h/h1/contacts/c1");
  });

  it("RF-NUC-121: mientras se busca no dice «sin resultados», y Enter no abre lo de antes", async () => {
    let finish: (output: SearchQueryOutput) => void = () => undefined;
    await open(fakeServer((q) => (q === "lu" ? FOUND : new Promise<SearchQueryOutput>((resolve) => (finish = resolve)))));
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "lu");
    await waitFor(() => expect(status()).toBe("2 resultados"));
    await user.type(field(), "z{Enter}");
    expect(status()).toBe("Buscando…");
    expect(push).not.toHaveBeenCalled();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(status()).toBe("Buscando…");
    await act(async () => finish(NOTHING));
    await waitFor(() => expect(status()).toBe("Sin resultados"));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });

  it("RF-NUC-121: dice en qué no se ha podido buscar, con o sin resultados en lo demás", async () => {
    const errors: SearchQueryOutput["errors"] = [
      { id: "vehicles", moduleId: "vehicles", code: "TIMEOUT" },
      { id: "core.contacts", moduleId: "core", code: "FAILED" },
    ];
    await open(fakeServer(() => ({ groups: [], errors })));
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "taller");
    expect((await screen.findByTestId("search-partial")).textContent).toBe("No se ha podido buscar en Vehículos y Contactos");
    await waitFor(() => expect(status()).toBe("Sin resultados en lo que se ha podido consultar"));
  });

  it("RF-NUC-121: si falla la búsqueda entera, lo dice", async () => {
    await open(fakeServer(() => new Response(null, { status: 500 })));
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "taller");
    await waitFor(() => expect(status()).toBe("El servidor ha tenido un problema y no ha podido responder. Espera un momento y vuelve a probar"));
  });

  it("RF-NUC-121: sin conexión lo dice; ni «sin resultados» ni deja abrir lo de la búsqueda anterior", async () => {
    await open();
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "lu");
    await waitFor(() => expect(status()).toBe("2 resultados"));
    onlineManager.setOnline(false);
    try {
      await user.type(field(), "z");
      await waitFor(() => expect(status()).toBe("Sin conexión: no se puede buscar"));
      await user.type(field(), "{Enter}");
      expect(push).not.toHaveBeenCalled();
      expect(screen.queryByRole("listbox")).toBeNull();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it("RF-NUC-120: varios ficheros de una misma entidad no dejan filas de la búsqueda anterior", async () => {
    const files = (...names: string[]): SearchQueryOutput => ({ groups: [{ id: "core.documents", moduleId: "core", label: "Documentos", icon: "FileText", hasMore: false, moreHref: null, items: names.map((name) => result("vehicles", "vehicle", "v1", name, "/h/h1/vehicles/v1")) }], errors: [] });
    await open(fakeServer((q) => (q === "pdf" ? files("uno.pdf", "dos.pdf", "tres.pdf") : files("otro.pdf", "uno.pdf"))));
    await user.click(screen.getByTestId("nav-search"));
    await user.type(field(), "pdf");
    await waitFor(() => expect(status()).toBe("3 resultados"));
    await user.type(field(), "s");
    await waitFor(() => expect(status()).toBe("2 resultados"));
    expect(screen.getAllByTestId("search-result").map((item) => item.textContent)).toEqual(["otro.pdf", "uno.pdf"]);
  });
});
