import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { todayIn, addToPlainDate } from "@fogarr/core/lib/dates";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { ListForm, type ListFormValue } from "./components/list-form";
import { MembersDialog } from "./components/members-dialog";
import { HiddenSuggestionsPage } from "./pages/hidden-suggestions-page";
import { ItemRedirectPage } from "./pages/item-redirect-page";
import { ListDetailPage } from "./pages/list-detail-page";
import { ListsHomePage } from "./pages/lists-home-page";
import { TemplatesPage } from "./pages/templates-page";
import { ListsOverviewWidget } from "./widgets/overview-widget";

// «Organizar» con los componentes, los hooks y los textos de verdad; el servidor es un `fetch` de prueba que
// anota lo que se le pide.

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params: Record<string, string>; children: ReactNode }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => navigate,
  useRouter: () => ({ history: { push: vi.fn() } }),
}));
beforeEach(() => navigate.mockReset());

const at = "2026-12-20T10:00:00.000Z";
const TODAY = todayIn("Europe/Madrid", new Date());
const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "ana", displayName: "Ana", role: "OWNER" },
  modules: ["lists"],
  permissions: ["list.read", "list.create", "list.update", "list.delete", "item.create", "item.check", "item.update", "item.delete", "template.manage", "recurrence.manage"].map((key) => `lists.${key}`),
};
const members = ["Ana", "Bea", "Luis"].map((displayName) => ({ id: displayName.toLowerCase(), displayName, avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf: displayName === "Ana", joinedAt: at, leftAt: null }));
const list = (id: string, values: object = {}) => ({
  id, type: "TODO", name: id, icon: null, color: null, visibility: "HOUSEHOLD", sortOrder: 1, archivedAt: null, itemCount: 0, checkedCount: 0, description: null, ownerMemberId: null, createdByMemberId: "ana",
  myPendingCount: 0, revision: 1, pendingAssigneeIds: [], createdAt: at, updatedAt: at, sharedWithMemberIds: [] as string[], ...values,
});
const item = (id: string, values: object = {}) => ({
  id, listId: "Recados", name: id, quantity: null, unit: null, note: null, aisleKey: null, isChecked: false, checkedByMemberId: null, checkedAt: null, assignedToMemberId: null, sortOrder: 1, createdByMemberId: "ana", createdAt: at, updatedAt: at, ...values,
});
const template = (id: string, values: object = {}) => ({ id, type: "TODO", name: id, description: null, icon: null, itemCount: 1, createdByMemberId: "ana", createdAt: at, updatedAt: at, ...values });
const rule = (values: object = {}) => ({ mode: "RESET", templateId: null, unit: "WEEK", every: 1, anchorDate: "2027-01-04", nextRunDate: "2027-01-04", lastRunAt: null, isPaused: false, ...values });

const page = (items: unknown[]) => ({ items, nextCursor: null });
type Reply = unknown | (() => Response);

/** Lecturas por ruta y escrituras anotadas; `writes` responde a «MÉTODO /ruta». Lo demás, 503. */
function fakeServer(reads: Record<string, Reply>, writes: Record<string, Reply> = {}) {
  const calls: Array<{ call: string; body: Record<string, unknown> }> = [];
  const known: Record<string, Reply> = { "/members": page(members), "/lists/aisles": page([]), "/lists/templates": page([]), ...reads };
  const answer = (reply: Reply) => (typeof reply === "function" ? (reply as () => Response)() : Response.json(reply));
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace("/api/v1/households/h1", "");
    if (request.method === "GET") return path in known ? answer(known[path]) : new Response(null, { status: 503 });
    const text = await request.text();
    const call = `${request.method} ${path}`;
    calls.push({ call, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} });
    return call in writes ? answer(writes[call]) : new Response(null, { status: 503 });
  };
  return { fetch, calls };
}

const detail = (shown: object, items: unknown[] = [], recurrence: unknown = null) => ({
  "/lists/lists/Recados": { list: list("Recados", shown), items, sections: [], revision: 1 },
  "/lists/lists/Recados/recurrence": { recurrence },
});
const renderDetail = async (server: ReturnType<typeof fakeServer>, view: HouseholdView = household, highlighted?: string) => {
  await renderWithApp(<ListDetailPage household={view} listId="Recados" highlightedItemId={highlighted} />, { fetch: server.fetch });
  await screen.findByTestId("list-detail");
};

const user = userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole("button", { name });
// jsdom no implementa `showModal`: el `<dialog>` cuenta como oculto.
const dialog = (testId: string) => within(screen.getByTestId(testId).closest("dialog") as HTMLElement);
const inDialog = (testId: string, name: string) => dialog(testId).getByRole("button", { name, hidden: true }) as HTMLButtonElement;
async function openMenu(name: string): Promise<void> {
  await waitFor(() => expect(button("Más acciones")).toBeTruthy());
  await user.click(button("Más acciones"));
  await user.click(await screen.findByRole("button", { name }));
}

describe("RF-LIS-26 (web): quién ve una lista", () => {
  it("RF-LIS-26: al crear se eligen personas, sin salir quien la crea, y reintentar manda el mismo id", async () => {
    let fail = true;
    const server = fakeServer({ "/lists/lists": page([]) }, { "POST /lists/lists": () => (fail ? new Response(null, { status: 503 }) : Response.json(list("nueva"), { status: 201 })) });
    await renderWithApp(<ListsHomePage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("new-list"));
    await user.type(screen.getByLabelText("Nombre"), "Fiesta sorpresa");
    await user.selectOptions(screen.getByLabelText("Quién la ve"), "RESTRICTED");
    const people = within(await screen.findByTestId("list-people"));
    await waitFor(() => expect(people.getAllByRole("checkbox")).toHaveLength(2));
    expect(people.getByText("Sin nadie marcado, solo la ves tú.")).toBeTruthy();
    await user.click(people.getByRole("checkbox", { name: "Bea" }));
    await user.click(button("Crear lista"));
    await screen.findByRole("alert");
    fail = false;
    await user.click(button("Crear lista"));
    await waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    expect(server.calls).toHaveLength(2);
    expect(server.calls[0]?.body).toMatchObject({ name: "Fiesta sorpresa", visibility: "RESTRICTED", sharedWithMemberIds: ["bea"] });
    expect(server.calls[1]?.body["id"]).toBe(server.calls[0]?.body["id"]);
  });

  it("RF-LIS-26: el índice dice con quién se comparte cada lista de algunas personas", async () => {
    const server = fakeServer({ "/lists/lists": page([list("Cena", { visibility: "RESTRICTED", sharedWithMemberIds: ["bea", "luis"] }), list("Sola", { visibility: "RESTRICTED" }), list("Compra")]) });
    await renderWithApp(<ListsHomePage household={household} />, { fetch: server.fetch });
    await screen.findByText("Compartida con Bea y Luis");
    expect(screen.getAllByTestId("shared-with").map((node) => node.textContent)).toEqual(["Compartida con Bea y Luis", "Compartida con algunas personas: de momento solo la ves tú"]);
  });

  const form = { name: "Cena", type: "TODO", description: "", visibility: "HOUSEHOLD", sharedWithMemberIds: [], templateId: "" } satisfies ListFormValue;
  const common = { mode: "edit", people: [{ id: "bea", name: "Bea" }], pending: false, error: null, onCancel: () => {} } as const;

  it("RF-LIS-20 CA4, RF-LIS-26: al dejar de enseñarla a todo el hogar avisa de lo que se pierde", async () => {
    const onSubmit = vi.fn();
    await renderWithApp(<ListForm {...common} initial={form} visibilities={["HOUSEHOLD", "RESTRICTED", "PRIVATE"]} onSubmit={onSubmit} />);
    expect(screen.queryByTestId("visibility-loss")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Quién la ve"), "RESTRICTED");
    expect(screen.getByTestId("visibility-loss").textContent).toContain("olvida las sugerencias aprendidas solo en esta lista");
    await user.click(screen.getByRole("checkbox", { name: "Bea" }));
    // Elegida la privada, las personas marcadas antes no se mandan.
    await user.selectOptions(screen.getByLabelText("Quién la ve"), "PRIVATE");
    await user.click(button("Guardar"));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ visibility: "PRIVATE", sharedWithMemberIds: [] }));
  });

  it("RF-LIS-26: a quien no puede cambiarlo se le dice por qué, y en el hogar personal no se enseña", async () => {
    const first = await renderWithApp(<ListForm {...common} initial={{ ...form, visibility: "RESTRICTED" }} visibilities={["RESTRICTED"]} createdByMe={false} onSubmit={() => {}} />);
    expect(screen.getByTestId("visibility-fixed").textContent).toBe("La ve: Algunas personas. Solo puede cambiarlo quien creó la lista.");
    expect(screen.queryByLabelText("Quién la ve")).toBeNull();
    first.unmount();
    const second = await renderWithApp(<ListForm {...common} initial={form} visibilities={["HOUSEHOLD", "PRIVATE"]} createdByMe={false} onSubmit={() => {}} />);
    expect(screen.getByText("Solo quien creó la lista puede compartirla con algunas personas.")).toBeTruthy();
    second.unmount();
    await renderWithApp(<ListForm {...common} initial={form} visibilities={null} onSubmit={() => {}} />);
    expect(screen.queryByText(/quien creó la lista/)).toBeNull();
    expect(screen.queryByLabelText("Quién la ve")).toBeNull();
  });

  it("RF-LIS-26 CA2, RF-LIS-15 CA2: quien la creó cambia las personas desde el menú; asignar solo ofrece a quien la ve", async () => {
    const server = fakeServer(detail({ visibility: "RESTRICTED", sharedWithMemberIds: ["bea"] }, [item("Pedir cita")]), { "PUT /lists/lists/Recados/members": list("Recados") });
    await renderDetail(server);
    expect((await screen.findByTestId("shared-badge")).textContent).toBe("Compartida con Bea");
    await user.click(button("Editar «Pedir cita»"));
    expect(within(screen.getByLabelText("Para")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Nadie", "Ana", "Bea"]);
    await openMenu("Quién está en la lista");
    const people = dialog("members-dialog");
    fireEvent.click(people.getByLabelText("Bea"));
    expect(people.getByText(/pierde lo que tuviera asignado/)).toBeTruthy();
    fireEvent.click(people.getByLabelText("Luis"));
    fireEvent.click(inDialog("members-dialog", "Guardar"));
    await screen.findByText("Personas de la lista actualizadas");
    expect(server.calls).toEqual([{ call: "PUT /lists/lists/Recados/members", body: { memberIds: ["luis"] } }]);
  });

  it("RF-LIS-26 CA2: sin quien la creó, otra persona de la lista puede incluir a más, y no se quita a sí misma", async () => {
    const server = fakeServer({}, { "PUT /lists/lists/Recados/members": list("Recados") });
    const shared = list("Recados", { visibility: "RESTRICTED", createdByMemberId: "exmiembro", sharedWithMemberIds: ["ana", "exmiembra"] });
    await renderWithApp(<MembersDialog householdId="h1" list={shared} me="ana" people={["ana", "bea"].map((id) => ({ id, name: id }))} onClose={() => {}} onSaved={() => {}} />, { fetch: server.fetch });
    const people = dialog("members-dialog");
    expect(people.queryByLabelText("ana")).toBeNull();
    fireEvent.click(people.getByLabelText("bea"));
    fireEvent.click(inDialog("members-dialog", "Guardar"));
    await waitFor(() => expect(server.calls[0]?.body).toEqual({ memberIds: ["bea", "ana"] }));
  });
});

describe("RF-LIS-23 (web): tareas con fecha", () => {
  const names = () => screen.getAllByTestId("list-item").map((row) => row.getAttribute("data-item"));

  it("RF-LIS-23 CA4: la fila dice la fecha y si está vencida, y «Por fecha» pone lo vencido primero y lo que no tiene al final", async () => {
    const day = (days: number) => addToPlainDate(TODAY, { days });
    const server = fakeServer(
      detail({}, [item("Sin fecha", { sortOrder: 1 }), item("Mañana toca", { sortOrder: 2, dueDate: day(1) }), item("Hoy toca", { sortOrder: 3, dueDate: TODAY }), item("Tarde", { sortOrder: 4, dueDate: day(-3) }), item("Hecha", { sortOrder: 5, dueDate: day(-9), isChecked: true })]),
    );
    await renderDetail(server);
    const due = (name: string) => within(screen.getAllByTestId("list-item").find((row) => row.getAttribute("data-item") === name) as HTMLElement).queryByTestId("item-due");
    expect(due("Hoy toca")?.textContent).toBe("Hoy");
    expect(due("Mañana toca")?.textContent).toBe("Mañana");
    expect(due("Tarde")?.textContent).toMatch(/^Vencida: \d+ /);
    expect(due("Hecha")?.textContent).not.toContain("Vencida");
    expect(due("Sin fecha")).toBeNull();
    // Quien no ve la pantalla también la oye.
    expect(document.getElementById(button("Editar «Tarde»").getAttribute("aria-describedby") ?? "")?.textContent).toContain("Vencida");
    await user.click(button("Por fecha"));
    expect(names()).toEqual(["Tarde", "Hoy toca", "Mañana toca", "Sin fecha", "Hecha"]);
  });

  it("RF-LIS-23: se añade con fecha, y la siguiente no la hereda; editando se quita", async () => {
    const server = fakeServer(detail({}, [item("Pagar el gas", { dueDate: "2030-02-01" })]), {});
    await renderDetail(server);
    await user.click(button("Poner fecha"));
    const field = screen.getByLabelText("Fecha de lo que añadas ahora") as HTMLInputElement;
    expect(field.value).toBe(TODAY);
    fireEvent.change(field, { target: { value: "2030-01-15" } });
    await user.type(screen.getByLabelText("Añadir elemento"), "Llamar al fontanero{Enter}");
    await user.type(screen.getByLabelText("Añadir elemento"), "Regar{Enter}");
    await waitFor(() => expect(server.calls).toHaveLength(2));
    expect(server.calls[0]?.body).toMatchObject({ name: "Llamar al fontanero", dueDate: "2030-01-15" });
    expect(server.calls[1]?.body).not.toHaveProperty("dueDate");
    await user.click(button("Editar «Pagar el gas»"));
    await user.click(button("Quitar fecha"));
    await user.click(button("Guardar"));
    await waitFor(() => expect(server.calls.at(-1)).toEqual({ call: "PATCH /lists/lists/Recados/items/Pagar%20el%20gas", body: { dueDate: null } }));
  });

  it("RF-LIS-23: en una lista de la compra no hay fechas", async () => {
    await renderDetail(fakeServer(detail({ type: "SHOPPING" }, [item("Pan", { dueDate: TODAY })])));
    expect(screen.queryByRole("button", { name: "Poner fecha" })).toBeNull();
    expect(screen.queryByTestId("item-due")).toBeNull();
    expect(screen.queryByRole("button", { name: "Por fecha" })).toBeNull();
  });

  it("RF-LIS-23: el enlace de un aviso abre la lista de la tarea; una borrada o ajena dice lo mismo que una lista que no existe", async () => {
    const onFound = vi.fn();
    const resolve = (items: unknown[]) => fakeServer({}, { "POST /entities/resolve": page(items) }).fetch;
    const found = await renderWithApp(<ItemRedirectPage household={household} itemId="i1" onFound={onFound} />, {
      fetch: resolve([{ ref: { moduleId: "lists", entityType: "listItem", entityId: "i1" }, title: "Pedir cita", icon: "Check", href: "/h/h1/lists/Recados" }]),
    });
    await waitFor(() => expect(onFound).toHaveBeenCalledExactlyOnceWith("/h/h1/lists/Recados?item=i1"));
    found.unmount();
    await renderWithApp(<ItemRedirectPage household={household} itemId="i2" onFound={onFound} />, { fetch: resolve([]) });
    expect((await screen.findByRole("alert")).textContent).toBe("Esa lista no existe o no la puedes ver");
    expect(onFound).toHaveBeenCalledOnce();
  });

  it("RF-LIS-23: la tarea del aviso se desplaza a la vista y se señala también con texto", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await renderDetail(fakeServer(detail({}, [item("Regar"), item("Pedir cita")])), household, "Pedir cita");
      const marked = screen.getAllByTestId("list-item").filter((row) => row.getAttribute("aria-current") === "true");
      expect(marked.map((row) => row.getAttribute("data-item"))).toEqual(["Pedir cita"]);
      expect(marked[0]?.textContent).toContain("Es este");
      expect(scroll).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

describe("RF-LIS-21 (web): plantillas", () => {
  it("RF-LIS-21 CA5: guardar una lista que no ve todo el hogar avisa y exige confirmarlo", async () => {
    const server = fakeServer(detail({ visibility: "PRIVATE", ownerMemberId: "ana" }), { "POST /lists/templates": () => Response.json({ ...template("Recados"), items: [] }, { status: 201 }) });
    await renderDetail(server);
    await openMenu("Guardar como plantilla");
    expect(dialog("save-template").getByText(/todas las personas del hogar podrán leer/)).toBeTruthy();
    expect(inDialog("save-template", "Guardar plantilla").disabled).toBe(true);
    fireEvent.click(dialog("save-template").getByLabelText("Entiendo que la verá todo el hogar"));
    fireEvent.click(inDialog("save-template", "Guardar plantilla"));
    await screen.findByText("Plantilla «Recados» guardada");
    expect(server.calls[0]?.body).toEqual({ id: expect.any(String) as string, name: "Recados", fromListId: "Recados", shareWithHousehold: true });
  });

  it("RF-LIS-21 CA3: «Añadir desde plantilla» solo ofrece las del tipo de la lista y dice cuántos se añaden y cuántos ya estaban", async () => {
    const server = fakeServer({ ...detail({}), "/lists/templates": page([template("Limpieza"), template("Compra básica", { type: "SHOPPING" }), template("Jardín")]) }, { "POST /lists/lists/Recados/apply-template": { added: 3, skipped: 1, revision: 2 } });
    await renderDetail(server);
    await openMenu("Añadir desde plantilla");
    const select = (await dialog("apply-template").findByLabelText("Plantilla")) as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(["Elige una plantilla", "Limpieza", "Jardín"]);
    expect(inDialog("apply-template", "Añadir a la lista").disabled).toBe(true);
    fireEvent.change(select, { target: { value: "Jardín" } });
    fireEvent.click(inDialog("apply-template", "Añadir a la lista"));
    await screen.findByText("3 añadidos, 1 ya estaba");
    expect(server.calls[0]?.body).toEqual({ templateId: "Jardín" });
  });

  it("RF-LIS-21 CA2: empezar desde una plantilla pone su tipo y su nombre; cambiar el tipo la suelta", async () => {
    const server = fakeServer({ "/lists/lists": page([]), "/lists/templates": page([template("Fin de semana", { type: "PACKING" })]) }, { "POST /lists/lists": () => Response.json(list("nueva"), { status: 201 }) });
    await renderWithApp(<ListsHomePage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("new-list"));
    const select = (await screen.findByLabelText("Empezar desde una plantilla")) as HTMLSelectElement;
    await user.selectOptions(select, "Fin de semana");
    expect((screen.getByLabelText("Tipo") as HTMLSelectElement).value).toBe("PACKING");
    expect((screen.getByLabelText("Nombre") as HTMLInputElement).value).toBe("Fin de semana");
    await user.selectOptions(screen.getByLabelText("Tipo"), "TODO");
    expect(select.value).toBe("");
    await user.selectOptions(select, "Fin de semana");
    await user.click(button("Crear lista"));
    await waitFor(() => expect(server.calls[0]?.body).toMatchObject({ type: "PACKING", templateId: "Fin de semana" }));
  });

  it("RF-LIS-21 CA4: se crea a mano, con lo escrito y no añadido; un elemento sin nombre no se guarda", async () => {
    const server = fakeServer({}, { "POST /lists/templates": () => Response.json({ ...template("Básicos"), items: [] }, { status: 201 }) });
    await renderWithApp(<TemplatesPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Nueva plantilla" }));
    await user.type(screen.getByLabelText("Nombre de la plantilla"), "Básicos");
    await user.type(screen.getByLabelText("Añadir a la plantilla"), "2 kg arroz{Enter}");
    await user.type(screen.getByLabelText("Añadir a la plantilla"), "sal");
    await user.click(button("Editar «arroz»"));
    await user.clear(screen.getByLabelText("Nombre del elemento"));
    await user.click(button("Crear plantilla"));
    expect(screen.getByText("Revisa los elementos señalados antes de guardar.")).toBeTruthy();
    expect(server.calls).toEqual([]);
    await user.type(screen.getByLabelText("Nombre del elemento"), "Arroz largo");
    await user.click(button("Crear plantilla"));
    await screen.findByText("Plantilla «Básicos» guardada");
    const empty = { note: null, aisleKey: null, sectionName: null };
    expect(server.calls[0]?.body).toEqual({ id: expect.any(String) as string, name: "Básicos", type: "SHOPPING", items: [{ name: "Arroz largo", quantity: "2", unit: "kg", ...empty }, { name: "sal", quantity: null, unit: null, ...empty }] });
  });

  it("RF-LIS-21 CA4: renombrar no reenvía los elementos; quitar uno los manda todos; borrar dice qué pasa con las que se repiten", async () => {
    const items = ["Barrer", "Fregar"].map((name) => ({ id: name, name, quantity: null, unit: null, note: null, aisleKey: null, sectionName: "Cocina" }));
    const saved = { ...template("Limpieza"), items };
    const server = fakeServer({ "/lists/templates": page([template("Limpieza")]), "/lists/templates/Limpieza": saved }, { "PATCH /lists/templates/Limpieza": saved, "DELETE /lists/templates/Limpieza": { deleted: true } });
    await renderWithApp(<TemplatesPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Editar «Limpieza»" }));
    await user.type(await screen.findByLabelText("Nombre de la plantilla"), " a fondo");
    await user.click(button("Guardar plantilla"));
    await screen.findByText("Plantilla «Limpieza» guardada");
    expect(server.calls[0]?.body).toEqual({ name: "Limpieza a fondo" });
    await user.click(button("Editar «Limpieza»"));
    await user.click(await screen.findByRole("button", { name: "Quitar «Barrer»" }));
    await user.click(button("Guardar plantilla"));
    await waitFor(() => expect(server.calls[1]?.body).toEqual({ items: [{ name: "Fregar", quantity: null, unit: null, note: null, aisleKey: null, sectionName: "Cocina" }] }));
    await user.click(button("Borrar «Limpieza»"));
    const confirm = screen.getByText(/quedan en pausa hasta que se elija otra/).closest("dialog") as HTMLElement;
    fireEvent.click(within(confirm).getByRole("button", { name: "Borrar plantilla", hidden: true }));
    await screen.findByText("Plantilla «Limpieza» borrada");
  });

  it("RF-LIS-21 CA4: sin permiso para gestionarlas se ven, pero no se cambian", async () => {
    const server = fakeServer({ "/lists/templates": page([template("Limpieza")]), "/lists/templates/Limpieza": { ...template("Limpieza"), items: [{ id: "a", name: "Barrer", quantity: null, unit: null, note: null, aisleKey: null, sectionName: null }] } });
    await renderWithApp(<TemplatesPage household={{ ...household, permissions: ["lists.list.read"] }} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Ver «Limpieza»" }));
    await screen.findByText("Barrer");
    expect(screen.getAllByRole("button").map((node) => node.getAttribute("aria-label") ?? node.textContent)).toEqual(["Ver «Limpieza»", "Cerrar"]);
  });
});

describe("RF-LIS-22 (web): listas que se repiten", () => {
  it("RF-LIS-22 CA1: se elige qué, cada cuánto y desde cuándo, y se ve la próxima vez antes de guardar", async () => {
    const server = fakeServer(detail({}), { "PUT /lists/lists/Recados/recurrence": { recurrence: rule() } });
    await renderDetail(server);
    await openMenu("Repetir");
    const form = dialog("recurrence-dialog");
    fireEvent.change(form.getByLabelText("Cada"), { target: { value: "0" } });
    expect(form.getByRole("alert", { hidden: true }).textContent).toBe("Un número entero del 1 al 52");
    expect(inDialog("recurrence-dialog", "Guardar repetición").disabled).toBe(true);
    fireEvent.change(form.getByLabelText("Cada"), { target: { value: "2" } });
    fireEvent.change(form.getByLabelText("Desde el día"), { target: { value: "2040-01-02" } });
    expect(form.getByTestId("recurrence-next").textContent).toMatch(/^Próxima vez: lun, 2 ene 2040, a las 06:00/);
    fireEvent.click(inDialog("recurrence-dialog", "Guardar repetición"));
    await screen.findByText("Repetición guardada");
    expect(server.calls[0]?.body).toEqual({ mode: "RESET", templateId: null, unit: "WEEK", every: 2, anchorDate: "2040-01-02", isPaused: false });
  });

  it("RF-LIS-22: la regla la ve cualquiera que vea la lista, también en pausa; cambiarla, solo con permiso", async () => {
    const view = { ...household, permissions: ["lists.list.read", "lists.item.check"] };
    const server = fakeServer(detail({}, [], rule({ every: 2, unit: "MONTH" })));
    const shown = await renderWithApp(<ListDetailPage household={view} listId="Recados" />, { fetch: server.fetch });
    expect((await screen.findByTestId("recurrence-line")).textContent).toBe("Se desmarca todo cada 2 meses. Próxima vez: lun, 4 ene 2027, a las 06:00, hora del hogar.");
    expect(screen.queryByRole("button", { name: "Más acciones" })).toBeNull();
    shown.unmount();
    await renderWithApp(<ListDetailPage household={view} listId="Recados" />, { fetch: fakeServer(detail({}, [], rule({ isPaused: true }))).fetch });
    expect((await screen.findByTestId("recurrence-line")).textContent).toBe("Se desmarca todo cada semana. En pausa.");
  });

  it("RF-LIS-22 CA5: si se borró su plantilla lo dice, y elegir otra la pone en marcha", async () => {
    const server = fakeServer({ ...detail({}, [], rule({ mode: "APPEND_TEMPLATE", isPaused: true })), "/lists/templates": page([template("Jardín")]) }, { "PUT /lists/lists/Recados/recurrence": { recurrence: rule() } });
    await renderDetail(server);
    expect((await screen.findByTestId("recurrence-line")).textContent).toContain("Se ha borrado la plantilla");
    await user.click(button("Elige otra"));
    fireEvent.change(await dialog("recurrence-dialog").findByLabelText("Plantilla"), { target: { value: "Jardín" } });
    fireEvent.click(inDialog("recurrence-dialog", "Guardar repetición"));
    await waitFor(() => expect(server.calls[0]?.body).toMatchObject({ mode: "APPEND_TEMPLATE", templateId: "Jardín", isPaused: false }));
  });

  it("RF-LIS-22 CA4: se pausa y se quita desde el mismo diálogo", async () => {
    const server = fakeServer(detail({}, [], rule()), { "PUT /lists/lists/Recados/recurrence": { recurrence: rule({ isPaused: true }) }, "DELETE /lists/lists/Recados/recurrence": { recurrence: null } });
    await renderDetail(server);
    await screen.findByTestId("recurrence-line");
    await openMenu("Repetir");
    fireEvent.click(dialog("recurrence-dialog").getByRole("switch", { hidden: true }));
    fireEvent.click(inDialog("recurrence-dialog", "Guardar repetición"));
    await screen.findByText("Repetición guardada");
    expect(server.calls[0]?.body).toMatchObject({ isPaused: true, anchorDate: "2027-01-04" });
    await openMenu("Repetir");
    fireEvent.click(inDialog("recurrence-dialog", "Dejar de repetir"));
    await screen.findByText("La lista ya no se repite");
    expect(server.calls[1]?.call).toBe("DELETE /lists/lists/Recados/recurrence");
  });
});

describe("RF-LIS-20 CA5 (web): volver a sugerir", () => {
  it("RF-LIS-20 CA5: enseña lo que el hogar dejó de sugerir y lo devuelve; sin nada, lo dice", async () => {
    let hidden = [{ id: "s1", name: "Regaliz", type: "SHOPPING" }];
    const server = fakeServer({ "/lists/hidden-suggestions": () => Response.json(page(hidden)) }, {
      "POST /lists/suggestions/s1/restore": () => {
        hidden = [];
        return Response.json({ restored: true });
      },
    });
    await renderWithApp(<HiddenSuggestionsPage household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Volver a sugerir «Regaliz»" }));
    await screen.findByText("«Regaliz» se vuelve a sugerir a todo el hogar");
    await screen.findByText("No hay ninguno: se sugiere todo lo que usa el hogar.");
  });
});

describe("RF-LIS-30 (web): widget «Listas»", () => {
  const show = (lists: unknown[]) => renderWithApp(<ListsOverviewWidget householdId="h1" widgetId="lists.overview" title="Listas" />, { fetch: fakeServer({ "/lists/lists": page(lists) }).fetch });

  it("RF-LIS-30 CA1: hasta tres listas con pendientes y «Asignado a mí» contando todas", async () => {
    await show([list("Hecha", { itemCount: 2, checkedCount: 2 }), list("Vacía"), ...["A", "B", "C", "D"].map((name) => list(name, { itemCount: 3, checkedCount: 1, myPendingCount: 1 }))]);
    const rows = within(await screen.findByTestId("widget-lists")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["A2 pendientes", "B2 pendientes", "C2 pendientes"]);
    expect(screen.getByTestId("widget-lists-mine").textContent).toBe("Asignado a mí: 4");
    expect(screen.getByText("y 1 lista más con pendientes")).toBeTruthy();
  });

  it("RF-LIS-30 CA1: sin nada pendiente lo dice; sin listas, también", async () => {
    const first = await show([list("Hecha", { itemCount: 2, checkedCount: 2 })]);
    await screen.findByText("Todo al día: no queda nada pendiente en las listas.");
    expect(screen.queryByTestId("widget-lists-mine")).toBeNull();
    first.unmount();
    await show([]);
    await screen.findByText("No hay listas");
  });
});
