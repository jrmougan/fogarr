import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { ListDetailPage } from "../pages/list-detail-page";
import { initialsOf } from "./assignee-sheet";

// Asignar desde la fila con la página, los hooks y los textos de verdad; el servidor es un `fetch` de prueba.

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params: Record<string, string>; children: ReactNode }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { push: vi.fn() } }),
}));

// jsdom no implementa `<dialog>`: lo justo para abrir, cerrar y devolver el foco como el navegador.
const original = { showModal: HTMLDialogElement.prototype.showModal, close: HTMLDialogElement.prototype.close };
beforeAll(() => {
  let opener: Element | null = null;
  HTMLDialogElement.prototype.showModal = function showModal() {
    opener = document.activeElement;
    this.open = true;
    this.querySelector("button")?.focus();
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
});
afterAll(() => void Object.assign(HTMLDialogElement.prototype, original));

const at = "2026-12-20T10:00:00.000Z";
const household: HouseholdView = {
  id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", icon: null, timezone: "Europe/Madrid",
  member: { id: "ana", displayName: "Ana", role: "OWNER" },
  modules: ["lists"],
  permissions: ["lists.list.read", "lists.item.create", "lists.item.check", "lists.item.update"],
};
const member = (displayName: string, values: object = {}) => ({ id: displayName.toLowerCase(), displayName, avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf: displayName === "Ana", joinedAt: at, leftAt: null, ...values });
const everyone = [member("Ana"), member("Bea"), member("Luis"), member("Exmiembro", { status: "LEFT" })];
const item = (name: string, values: object = {}) => ({
  id: name.toLowerCase(), listId: "l1", name, quantity: null, unit: null, note: null, aisleKey: null, isChecked: false, checkedByMemberId: null, checkedAt: null, assignedToMemberId: null, sortOrder: 1, createdByMemberId: "ana", createdAt: at, updatedAt: at, ...values,
});
type Item = ReturnType<typeof item>;

/** Un servidor con estado: lo que se asigna se ve en la siguiente lectura, y la prueba puede cambiarlo «desde otra sesión». */
function fakeServer(items: Item[], values: object = {}, people: object[] = everyone) {
  const state = { items, list: values, rejection: null as Response | null, gate: null as (() => Promise<void>) | null };
  const calls: Array<{ call: string; body: Record<string, unknown> }> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace("/api/v1/households/h1", "");
    if (request.method === "PATCH") {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ call: path, body });
      await state.gate?.();
      if (state.rejection) return state.rejection.clone();
      state.items = state.items.map((entry) => (path.endsWith(`/${entry.id}`) ? { ...entry, ...body } : entry));
      return Response.json({ item: state.items.find((entry) => path.endsWith(`/${entry.id}`)), revision: 2 });
    }
    if (path === "/members") return Response.json({ items: people, nextCursor: null });
    if (path === "/lists/aisles") return Response.json({ items: [], nextCursor: null });
    if (path !== "/lists/lists/l1") return new Response(null, { status: 503 });
    const list = {
      id: "l1", type: "TODO", name: "Recados", icon: null, color: null, visibility: "HOUSEHOLD", sortOrder: 1, archivedAt: null, itemCount: 0, checkedCount: 0, description: null, ownerMemberId: null, createdByMemberId: "ana",
      myPendingCount: 0, revision: 1, pendingAssigneeIds: [], createdAt: at, updatedAt: at, sharedWithMemberIds: [], ...state.list,
    };
    return Response.json({ list, items: state.items, sections: [], revision: 1 });
  };
  return { state, calls, fetch };
}

async function show(server: ReturnType<typeof fakeServer>, view: HouseholdView = household): Promise<void> {
  await renderWithApp(<ListDetailPage household={view} listId="l1" />, { fetch: server.fetch });
  await screen.findByTestId("list-detail");
}
/** Otra persona cambia algo: la página se entera al volver a la ventana. */
const refresh = () => act(async () => void window.dispatchEvent(new Event("visibilitychange")));
const button = (name: string) => screen.getByRole("button", { name });
const open = async (name: string) => {
  const trigger = await screen.findByRole("button", { name });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
};
const options = () => within(screen.getByRole("dialog")).getAllByRole("listitem").map((entry) => entry.querySelector("button") as HTMLButtonElement);
const choose = (name: string) => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
const PATCHED = "/lists/lists/l1/items/leche";

describe("RF-LIS-15 CA4 (web): asignar en dos toques desde la fila", () => {
  it("RF-LIS-15 (CA4): el botón abre la hoja y elegir guarda, cierra y devuelve el foco; elegir a quien ya está no envía nada", async () => {
    const server = fakeServer([item("Leche"), item("Pan", { sortOrder: 2 })]);
    await show(server);
    const trigger = await open("Asignar «Leche»");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.getByRole("dialog", { name: "¿Quién se encarga de «Leche»?" })).toBeTruthy();
    expect(options().map((option) => [option.textContent, option.getAttribute("aria-pressed")])).toEqual([["AAna", "false"], ["BBea", "false"], ["LLuis", "false"], ["Nadie", "true"]]);
    choose("Bea");
    expect(screen.queryByRole("dialog")).toBeNull();
    const assigned = await screen.findByRole("button", { name: "«Leche», asignado a Bea. Cambiar" });
    expect(document.activeElement).toBe(assigned);
    expect(server.calls).toEqual([{ call: PATCHED, body: { assignedToMemberId: "bea" } }]);
    // El nombre entero sigue a la vista, no solo la inicial.
    expect(within(screen.getAllByTestId("list-item")[0] as HTMLElement).getByText("Para Bea")).toBeTruthy();

    await open("«Leche», asignado a Bea. Cambiar");
    expect(options().filter((option) => option.getAttribute("aria-pressed") === "true").map((option) => option.textContent)).toEqual(["BBea"]);
    choose("Bea");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.calls).toHaveLength(1);
    await open("«Leche», asignado a Bea. Cambiar");
    choose("Nadie");
    await screen.findByRole("button", { name: "Asignar «Leche»" });
    await waitFor(() => expect(server.calls.at(-1)?.body).toEqual({ assignedToMemberId: null }));
  });

  it("RF-LIS-15 (CA4): no sale en lo marcado ni con la edición abierta, y lo marcado sigue diciendo de quién era", async () => {
    await show(fakeServer([item("Leche"), item("Pan", { sortOrder: 2, isChecked: true, assignedToMemberId: "bea" })]));
    await screen.findByRole("button", { name: "Asignar «Leche»" });
    expect(screen.getAllByTestId("item-assign")).toHaveLength(1);
    const described = button("Editar «Pan»").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe("Para Bea");
    fireEvent.click(button("Editar «Leche»"));
    expect(screen.queryByTestId("item-assign")).toBeNull();
    fireEvent.click(button("Cancelar"));
    expect(screen.getAllByTestId("item-assign")).toHaveLength(1);
  });

  it.each<[string, Partial<HouseholdView>, object]>([
    ["sin permiso para editar", { permissions: ["lists.list.read", "lists.item.check"] }, {}],
    ["en un hogar archivado", { status: "ARCHIVED" }, {}],
    ["en una lista archivada", {}, { archivedAt: at }],
  ])("RF-LIS-15 (CA4): %s no hay botón, pero se lee a quién le toca", async (_case, view, list) => {
    await show(fakeServer([item("Leche", { assignedToMemberId: "bea" })], list), { ...household, ...view });
    await screen.findByText("Para Bea");
    expect(screen.queryByTestId("item-assign")).toBeNull();
  });

  it("RF-LIS-15 (CA4, CA2): en una privada no hay a quién elegir; si algo quedó asignado, se puede quitar", async () => {
    await show(fakeServer([item("Leche"), item("Pan", { sortOrder: 2, assignedToMemberId: "ana" })], { visibility: "PRIVATE", ownerMemberId: "ana" }));
    await open("«Pan», asignado a Ana. Cambiar");
    expect(screen.getAllByTestId("item-assign")).toHaveLength(1);
    expect(options().map((option) => option.textContent)).toEqual(["AAna", "Nadie"]);
    choose("Nadie");
    await waitFor(() => expect(screen.queryByTestId("item-assign")).toBeNull());
    // El botón que abrió la hoja ya no está: el foco se queda en los elementos.
    expect(document.activeElement).toBe(screen.getByTestId("list-items"));
  });

  it("RF-LIS-15 (CA4, CA2): en una restringida solo salen sus personas, y siguen a los datos con la hoja abierta", async () => {
    const server = fakeServer([item("Leche")], { visibility: "RESTRICTED", sharedWithMemberIds: ["bea"] });
    await show(server);
    await open("Asignar «Leche»");
    expect(options().map((option) => option.textContent)).toEqual(["AAna", "BBea", "Nadie"]);
    server.state.list = { visibility: "RESTRICTED", sharedWithMemberIds: ["luis"] };
    await refresh();
    await waitFor(() => expect(options().map((option) => option.textContent)).toEqual(["AAna", "LLuis", "Nadie"]));
    server.state.list = { visibility: "PRIVATE", ownerMemberId: "ana" };
    await refresh();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("RF-LIS-15 (CA4): si otra persona borra el elemento con la hoja abierta, se cierra", async () => {
    const server = fakeServer([item("Leche"), item("Pan", { sortOrder: 2 })]);
    await show(server);
    await open("Asignar «Leche»");
    server.state.items = [item("Pan", { sortOrder: 2 })];
    await refresh();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("list-items"));
  });

  it("RF-LIS-15 (CA4): si el servidor lo rechaza, se dice y la fila vuelve a como estaba", async () => {
    const server = fakeServer([item("Leche")]);
    server.state.rejection = Response.json({ defined: true, code: "ASSIGNEE_NOT_ALLOWED", status: 422, message: "No se puede asignar a ese miembro" }, { status: 422 });
    await show(server);
    await open("Asignar «Leche»");
    choose("Luis");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^«Leche»: No se puede asignar a es/);
    expect(button("Asignar «Leche»")).toBeTruthy();
  });

  it("RF-LIS-15 (CA4): con la red lenta, varias seguidas van en orden, todas se ven y gana lo último que se eligió", async () => {
    const server = fakeServer([item("Leche"), item("Pan", { sortOrder: 2 })]);
    const waiting: Array<() => void> = [];
    server.state.gate = () => new Promise((resolve) => waiting.push(resolve));
    const release = () => act(async () => waiting.shift()?.());
    await show(server);
    await open("Asignar «Leche»");
    choose("Bea");
    await open("«Leche», asignado a Bea. Cambiar");
    choose("Luis");
    await open("Asignar «Pan»");
    choose("Ana");
    // Las tres a la vista, y solo la primera ha salido.
    await screen.findByRole("button", { name: "«Pan», asignado a Ana. Cambiar" });
    expect(button("«Leche», asignado a Luis. Cambiar")).toBeTruthy();
    expect(server.calls.map((call) => call.body)).toEqual([{ assignedToMemberId: "bea" }]);
    // Un sondeo entretanto no borra lo que sigue en camino.
    await refresh();
    expect(button("«Leche», asignado a Luis. Cambiar")).toBeTruthy();
    await release();
    await waitFor(() => expect(server.calls).toHaveLength(2));
    expect(button("«Leche», asignado a Luis. Cambiar")).toBeTruthy();
    await release();
    await waitFor(() => expect(server.calls).toHaveLength(3));
    await release();
    await waitFor(() => expect(server.state.items.map((entry) => entry.assignedToMemberId)).toEqual(["luis", "ana"]));
    expect(button("«Leche», asignado a Luis. Cambiar")).toBeTruthy();
    expect(button("«Pan», asignado a Ana. Cambiar")).toBeTruthy();
  });

  it("RF-LIS-15 (CA4): el rechazo dice de qué elemento es y no se mete en la edición de otro", async () => {
    const server = fakeServer([item("Leche"), item("Pan", { sortOrder: 2 })]);
    server.state.rejection = Response.json({ defined: true, code: "ASSIGNEE_NOT_ALLOWED", status: 422, message: "No se puede asignar a ese miembro" }, { status: 422 });
    let answer = () => {};
    server.state.gate = () => new Promise((resolve) => (answer = resolve));
    await show(server);
    await open("Asignar «Leche»");
    choose("Luis");
    fireEvent.click(button("Editar «Pan»"));
    await waitFor(() => expect(server.calls).toHaveLength(1));
    await act(async () => answer());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^«Leche»: /);
    expect(screen.getByTestId("item-editor").contains(alert)).toBe(false);
  });

  it("RF-LIS-15 (CA4): con «Solo asignado a mí», la fila que se reasigna se va y el foco no se pierde", async () => {
    await show(fakeServer([item("Leche", { assignedToMemberId: "ana" }), item("Pan", { sortOrder: 2, assignedToMemberId: "ana" })]));
    fireEvent.click(button("Solo asignado a mí"));
    await open("«Leche», asignado a Ana. Cambiar");
    choose("Luis");
    await waitFor(() => expect(screen.getAllByTestId("list-item").map((row) => row.getAttribute("data-item"))).toEqual(["Pan"]));
    expect(document.activeElement).toBe(screen.getByTestId("list-items"));
  });

  it("RF-LIS-15 (CA4), RF-LIS-09 CA1: guardar una edición abierta no deshace lo que otra persona asignó entretanto", async () => {
    const server = fakeServer([item("Leche")]);
    await show(server);
    await screen.findByTestId("item-assign");
    fireEvent.click(button("Editar «Leche»"));
    server.state.items = [item("Leche", { assignedToMemberId: "bea" })];
    await refresh();
    await screen.findByText("Para Bea");
    fireEvent.change(screen.getByLabelText("Nota"), { target: { value: "sin lactosa" } });
    fireEvent.click(button("Guardar"));
    await waitFor(() => expect(server.calls).toEqual([{ call: PATCHED, body: { note: "sin lactosa" } }]));
  });

  it("RF-LIS-15 (CA4): las iniciales salen del primer y del último nombre", () => {
    expect(["Ana", "  ana maría  souto ", "Íñigo Ñáñez", "🦊 Zorro", ""].map(initialsOf)).toEqual(["A", "AS", "ÍÑ", "🦊Z", ""]);
  });
});
