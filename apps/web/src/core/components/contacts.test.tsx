import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { contactToDraft, draftToCreateInput, draftToUpdateInput, newContactDraft, pickerOrder, telHref } from "./contact-draft";
import { ContactDetailPage } from "./contact-detail-page";
import { ContactPicker } from "./contact-picker";
import { ContactsPage } from "./contacts-page";

// Agenda, ficha y selector de contactos con los componentes, los hooks compartidos y los textos
// de verdad; el servidor es un `fetch` de prueba que contesta según el contrato y anota lo pedido.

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
const ALL = ["core.contact.read", "core.contact.create", "core.contact.update", "core.contact.delete"];
const household = (permissions: string[] = ALL, status = "ACTIVE"): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status,
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: ["pets", "vehicles"],
  permissions,
});

function contact(id: string, name: string, overrides: Partial<Contact> = {}): Contact {
  return {
    id,
    name,
    kinds: ["other"],
    contactName: null,
    phone: null,
    phoneAlt: null,
    emergencyPhone: null,
    email: null,
    website: null,
    address: null,
    taxId: null,
    openingHours: null,
    notes: null,
    rating: null,
    isFavorite: false,
    archivedAt: null,
    createdByMemberId: "m1",
    canUpdate: true,
    canDelete: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const notFound = () => Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });

interface Options {
  list?: (url: URL) => Response | undefined;
  usages?: () => Response;
  created?: Contact;
}

/** Servidor falso: la agenda, una ficha, sus usos, `entities.resolve` y las escrituras. */
function fakeServer(contacts: Contact[], options: Options = {}) {
  let current = [...contacts];
  const reads: URLSearchParams[] = [];
  const writes: Array<[string, unknown]> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (request.method === "GET" && path === "/contacts") {
      reads.push(url.searchParams);
      return options.list?.(url) ?? Response.json({ items: current.filter((item) => url.searchParams.get("includeArchived") === "true" || !item.archivedAt), nextCursor: null });
    }
    const usages = /^\/contacts\/([^/]+)\/usages$/.exec(path);
    if (usages) return options.usages?.() ?? Response.json({ totalCount: 0, incomplete: false, groups: [] });
    const one = /^\/contacts\/([^/]+)$/.exec(path);
    if (request.method === "POST" && path === "/entities/resolve") {
      const { refs } = (await request.json()) as { refs: Array<{ moduleId: string; entityType: string; entityId: string }> };
      const items = refs.flatMap((ref) => {
        const found = [...current, ...(options.created ? [options.created] : [])].find((item) => item.id === ref.entityId);
        return found ? [{ ref, title: found.name, icon: "Contact", href: `/h/h1/contacts/${found.id}` }] : [];
      });
      return Response.json({ items, nextCursor: null });
    }
    const text = request.method === "GET" ? "" : await request.text();
    if (request.method !== "GET") writes.push([`${request.method} ${path}`, text ? JSON.parse(text) : null]);
    if (request.method === "POST" && path === "/contacts") return Response.json(options.created ?? contact("new", "Nuevo"), { status: 201 });
    if (one) {
      const found = current.find((item) => item.id === one[1]);
      if (!found) return notFound();
      if (request.method === "GET") return Response.json(found);
      if (request.method === "DELETE") {
        current = current.filter((item) => item.id !== found.id);
        return Response.json({ id: found.id, removed: true });
      }
      const patch = JSON.parse(text) as Record<string, unknown>;
      const { archived, ...fields } = patch;
      const saved = { ...found, ...fields, ...(archived === undefined ? {} : { archivedAt: archived ? "2026-12-20T10:00:00.000Z" : null }) } as Contact;
      current = current.map((item) => (item.id === found.id ? saved : item));
      return Response.json(saved);
    }
    return notFound();
  };
  return { fetch, reads, writes };
}

const user = userEvent.setup();
const dialog = () => within(document.querySelector("dialog") as HTMLElement);

beforeEach(() => {
  push.mockClear();
});

describe("RF-NUC-165 (web): formulario de contacto sin interfaz", () => {
  it("RF-NUC-165 (e): al editar envía SOLO lo cambiado; vaciar un campo envía null", () => {
    const original = contactToDraft(contact("c1", "Taller Pepe", { kinds: ["workshop"], phone: "600 000 000", email: "a@b.es", rating: 4 }));
    const draft = { ...original, phone: "", notes: " Abre los sábados ", rating: "5" };
    expect(draftToUpdateInput(draft, original)).toEqual({ phone: null, notes: "Abre los sábados", rating: 5 });
    expect(draftToUpdateInput(original, original)).toEqual({});
    expect(draftToCreateInput({ ...newContactDraft(["plumber"], " Fontanería Ruiz "), phone: " 91 123 45 67 " })).toEqual({ name: "Fontanería Ruiz", kinds: ["plumber"], phone: "91 123 45 67" });
    expect(telHref("+34 (91) 123-45.67")).toBe("tel:+34911234567");
  });

  it("RF-NUC-166 (a): el selector pone primero los de los tipos pedidos y nunca ofrece archivados", () => {
    const items = [
      contact("a", "Ana Limpieza", { kinds: ["cleaning"] }),
      contact("b", "Bea Taller", { kinds: ["workshop", "tyreShop"] }),
      contact("c", "Ciro ITV", { kinds: ["inspectionStation"], archivedAt: "2026-12-01T00:00:00.000Z" }),
      contact("d", "Dani Neumáticos", { kinds: ["tyreShop"] }),
    ];
    const { suggested, others } = pickerOrder(items, ["workshop", "tyreShop", "inspectionStation"]);
    expect(suggested.map((item) => item.name)).toEqual(["Bea Taller", "Dani Neumáticos"]);
    expect(others.map((item) => item.name)).toEqual(["Ana Limpieza"]);
    expect(pickerOrder(items, []).others).toHaveLength(3);
  });
});

describe("RF-NUC-165 (b) (web): agenda", () => {
  it("lista por nombre con los favoritos marcados, busca, filtra por tipo y enseña archivados si se piden", async () => {
    const server = fakeServer([
      contact("c1", "Clínica Sur", { kinds: ["vetClinic"], isFavorite: true, phone: "910 000 000" }),
      contact("c2", "Taller Pepe", { kinds: ["workshop"] }),
      contact("c3", "Fontanero viejo", { kinds: ["plumber"], archivedAt: "2026-11-01T00:00:00.000Z" }),
    ]);
    await renderWithApp(<ContactsPage household={household()} onOpen={() => undefined} />, { fetch: server.fetch });
    const list = await screen.findByTestId("contacts-list");
    expect(within(list).getAllByTestId("contact-item").map((item) => item.dataset["contact"])).toEqual(["Clínica Sur", "Taller Pepe"]);
    const favorite = within(list).getByText("Clínica Sur").closest("li") as HTMLElement;
    expect(within(favorite).getByTestId("contact-favorite").textContent).toContain("Favorito");
    expect(favorite.textContent).toContain("Clínica veterinaria");
    expect(within(favorite).getByRole("link", { name: "910 000 000" }).getAttribute("href")).toBe("tel:910000000");
    expect(within(list).getByRole("link", { name: "Taller Pepe" }).getAttribute("href")).toBe("/h/h1/contacts/c2");

    await user.type(screen.getByLabelText("Buscar"), "pepé");
    await waitFor(() => expect(server.reads.at(-1)?.get("q")).toBe("pepé"));
    await user.clear(screen.getByLabelText("Buscar"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "workshop" } });
    await waitFor(() => expect(server.reads.at(-1)?.get("kind")).toBe("workshop"));
    expect(server.reads.at(-1)?.has("q")).toBe(false);
    // El filtro está agrupado como el catálogo.
    expect(within(screen.getByLabelText("Tipo")).getByRole("group", { name: "Vehículos" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "" } });
    await user.click(screen.getByLabelText("Ver archivados"));
    await waitFor(() => expect(screen.getAllByTestId("contact-item")).toHaveLength(3));
    expect(server.reads.at(-1)?.get("includeArchived")).toBe("true");
    expect((screen.getByText("Fontanero viejo").closest("li") as HTMLElement).textContent).toContain("Archivado");
  });

  it("«Cargar más» sigue el cursor, explica el vacío y sin permiso no ofrece «Nuevo contacto»", async () => {
    const server = fakeServer([], {
      list: (url) =>
        url.searchParams.get("q") === "zz"
          ? Response.json({ items: [], nextCursor: null })
          : url.searchParams.get("cursor") === "p2"
            ? Response.json({ items: [contact("b", "Segundo")], nextCursor: null })
            : Response.json({ items: [contact("a", "Primero")], nextCursor: "p2" }),
    });
    await renderWithApp(<ContactsPage household={household(["core.contact.read"])} onOpen={() => undefined} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Cargar más" }));
    expect(await screen.findByText("Segundo")).toBeDefined();
    expect(screen.queryByTestId("contacts-load-more")).toBeNull();
    expect(screen.queryByTestId("contact-new")).toBeNull();
    await user.type(screen.getByLabelText("Buscar"), "zz");
    expect((await screen.findByTestId("contacts-empty")).textContent).toBe("Ningún contacto coincide con la búsqueda.");
  });

  it("RF-NUC-165 (a): «Nuevo contacto» exige nombre y tipo, crea y abre su ficha", async () => {
    const created = contact("c9", "Cerrajería Luz", { kinds: ["locksmith"] });
    const server = fakeServer([], { created });
    const onOpen = vi.fn();
    await renderWithApp(<ContactsPage household={household()} onOpen={onOpen} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("contact-new"));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Cerrajería Luz" } });
    await user.click(screen.getByRole("button", { name: "Añadir contacto" }));
    expect(screen.getByTestId("contact-form-error").textContent).toBe("Elige al menos un tipo.");
    expect(server.writes).toEqual([]);
    await user.click(screen.getByText("Vivienda"));
    await user.click(screen.getByLabelText("Cerrajería"));
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "600 111 222" } });
    await user.click(screen.getByRole("button", { name: "Añadir contacto" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("c9"));
    expect(server.writes).toEqual([["POST /contacts", { name: "Cerrajería Luz", kinds: ["locksmith"], phone: "600 111 222" }]]);
  });
});

describe("RF-NUC-165 y RF-NUC-166 (web): ficha del contacto", () => {
  const full = contact("c1", "Clínica Sur", {
    kinds: ["vetClinic", "vetEmergency"],
    contactName: "Dra. Pérez",
    phone: "910 000 000",
    emergencyPhone: "+34 600 000 000",
    email: "hola@clinicasur.es",
    website: "https://clinicasur.es",
    address: "Calle Mayor 1",
    rating: 4,
    notes: "Cierra en agosto",
  });

  it("RF-NUC-165 (f): teléfono, correo y web se abren con la aplicación del sistema; «Dónde se usa» agrupa por módulo", async () => {
    const server = fakeServer([full], {
      usages: () =>
        Response.json({
          totalCount: 3,
          incomplete: false,
          groups: [
            { moduleId: "pets", items: [{ ref: { moduleId: "pets", entityType: "pet", entityId: "p1" }, title: "Luna", icon: "PawPrint", href: "/h/h1/pets/p1" }] },
            { moduleId: "core", items: [{ ref: { moduleId: "core", entityType: "document", entityId: "d1" }, title: "Cartilla", icon: "FileText", href: "/h/h1/documents?open=d1" }] },
          ],
        }),
    });
    await renderWithApp(<ContactDetailPage household={household()} registry={webRegistry} contactId="c1" onDeleted={() => undefined} />, { fetch: server.fetch });
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toContain("Clínica Sur");
    expect(screen.getByTestId("contact-phone").getAttribute("href")).toBe("tel:910000000");
    expect(screen.getByTestId("contact-emergencyPhone").getAttribute("href")).toBe("tel:+34600000000");
    expect(screen.getByTestId("contact-email").getAttribute("href")).toBe("mailto:hola@clinicasur.es");
    const web = screen.getByTestId("contact-website");
    expect([web.getAttribute("href"), web.getAttribute("target"), web.getAttribute("rel")]).toEqual(["https://clinicasur.es", "_blank", "noopener noreferrer"]);
    expect(screen.getByTestId("contact-fields").textContent).toContain("Dra. Pérez");
    expect(screen.getByTestId("contact-rating").textContent).toContain("4 estrellas de 5");
    expect(screen.queryByTestId("contact-phoneAlt")).toBeNull();
    const usages = screen.getByTestId("contact-usages");
    await waitFor(() => expect(within(usages).getByRole("link", { name: "Luna" })).toBeDefined());
    expect(within(usages).getByRole("heading", { name: "Mascotas" })).toBeDefined();
    expect(within(usages).getByRole("heading", { name: "Documentos" })).toBeDefined();
    await user.click(within(usages).getByRole("link", { name: "Cartilla" }));
    expect(push).toHaveBeenCalledWith("/h/h1/documents?open=d1");
  });

  it("RF-NUC-166 (g): si los usos no se pueden cargar, el contacto se sigue viendo", async () => {
    const server = fakeServer([full], { usages: () => new Response(null, { status: 500 }) });
    await renderWithApp(<ContactDetailPage household={household()} registry={webRegistry} contactId="c1" onDeleted={() => undefined} />, { fetch: server.fetch });
    expect(await screen.findByText("No se ha podido saber dónde se usa.")).toBeDefined();
    expect(screen.getByTestId("contact-email")).toBeDefined();
  });

  it("RF-NUC-165 (e): editar envía SOLO los campos cambiados; archivar y desarchivar", async () => {
    const server = fakeServer([full]);
    await renderWithApp(<ContactDetailPage household={household()} registry={webRegistry} contactId="c1" onDeleted={() => undefined} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("contact-edit"));
    fireEvent.change(screen.getByLabelText("Teléfono"), { target: { value: "911 111 111" } });
    fireEvent.change(screen.getByLabelText("Notas"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await waitFor(() => expect(screen.getByTestId("contact-phone").textContent).toBe("911 111 111"));
    expect(server.writes).toEqual([["PATCH /contacts/c1", { phone: "911 111 111", notes: null }]]);
    await user.click(screen.getByTestId("contact-archive"));
    await waitFor(() => expect(screen.getByTestId("contact-archived")).toBeDefined());
    await user.click(screen.getByTestId("contact-unarchive"));
    await waitFor(() => expect(screen.queryByTestId("contact-archived")).toBeNull());
    expect(server.writes.slice(1)).toEqual([
      ["PATCH /contacts/c1", { archived: true }],
      ["PATCH /contacts/c1", { archived: false }],
    ]);
  });

  it("RF-NUC-166 (e): borrar confirma con el número TOTAL de usos y avisa si el recuento está incompleto", async () => {
    const server = fakeServer([full], { usages: () => Response.json({ totalCount: 5, incomplete: true, groups: [] }) });
    const onDeleted = vi.fn();
    await renderWithApp(<ContactDetailPage household={household()} registry={webRegistry} contactId="c1" onDeleted={onDeleted} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("contact-remove"));
    await waitFor(() => expect(dialog().getByTestId("contact-remove-usages").textContent).toContain("Se usa en 5 sitios"));
    expect(dialog().getByTestId("contact-remove-incomplete").textContent).toContain("puede que se use en más sitios");
    await user.click(dialog().getByRole("button", { name: "Borrar contacto", hidden: true }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(server.writes).toEqual([["DELETE /contacts/c1", null]]);
  });

  it("sin permisos (o con el hogar archivado) no ofrece editar, archivar ni borrar; uno inexistente es «no encontrado»", async () => {
    const server = fakeServer([{ ...full, canUpdate: false, canDelete: false }]);
    const view = await renderWithApp(<ContactDetailPage household={household(["core.contact.read"])} registry={webRegistry} contactId="c1" onDeleted={() => undefined} />, { fetch: server.fetch });
    await screen.findByTestId("contact-fields");
    expect(screen.queryByTestId("contact-edit")).toBeNull();
    expect(screen.queryByTestId("contact-remove")).toBeNull();
    view.unmount();
    const archived = fakeServer([full]);
    const second = await renderWithApp(<ContactDetailPage household={household(ALL, "ARCHIVED")} registry={webRegistry} contactId="c1" onDeleted={() => undefined} />, { fetch: archived.fetch });
    await screen.findByTestId("contact-fields");
    expect(screen.queryByTestId("contact-edit")).toBeNull();
    second.unmount();
    await renderWithApp(<ContactDetailPage household={household()} registry={webRegistry} contactId="nope" onDeleted={() => undefined} />, { fetch: server.fetch });
    expect(await screen.findByTestId("contact-not-found")).toBeDefined();
  });
});

/** El selector dentro de un formulario de verdad, con su valor en el estado. */
function PickerHarness({ permissions = ALL, initial = null }: { permissions?: string[]; initial?: string | null }) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <form>
      <ContactPicker household={household(permissions)} value={value} onChange={setValue} kinds={["workshop"]} label="Taller" />
      <output data-testid="picked">{value ?? ""}</output>
    </form>
  );
}

describe("RF-NUC-166 (web): <ContactPicker>", () => {
  const agenda = [
    contact("a", "Ana Limpieza", { kinds: ["cleaning"] }),
    contact("b", "Bea Taller", { kinds: ["workshop"] }),
    contact("z", "Zeta Taller", { kinds: ["workshop"], archivedAt: "2026-12-01T00:00:00.000Z" }),
  ];

  it("(a) propone primero los del tipo pedido, busca entre todos, no ofrece archivados y enseña el nombre resuelto", async () => {
    // El servidor «se equivoca» y devuelve un archivado: el selector tampoco lo ofrece.
    const server = fakeServer(agenda, { list: () => Response.json({ items: agenda, nextCursor: null }) });
    await renderWithApp(<PickerHarness />, { fetch: server.fetch });
    expect(screen.getByText("Ninguno")).toBeDefined();
    await user.click(screen.getByTestId("contact-picker-open"));
    const suggested = await screen.findByTestId("contact-picker-suggested");
    expect(within(suggested).getAllByTestId("contact-picker-option").map((option) => option.textContent)).toEqual(["Bea TallerTaller"]);
    expect(within(screen.getByTestId("contact-picker-others")).getAllByTestId("contact-picker-option")).toHaveLength(1);
    expect(screen.queryByText("Zeta Taller")).toBeNull();
    expect(server.reads[0]?.has("includeArchived")).toBe(false);
    await user.type(screen.getByLabelText("Buscar en la agenda"), "lim");
    await waitFor(() => expect(server.reads.at(-1)?.get("q")).toBe("lim"));
    await user.click(screen.getByRole("button", { name: /Bea Taller/ }));
    expect(screen.getByTestId("picked").textContent).toBe("b");
    // RF-NUC-166 (c): el nombre del elegido se resuelve, no se copia.
    await waitFor(() => expect(screen.getByTestId("contact-picker-value").textContent).toBe("Bea Taller"));
    await user.click(screen.getByTestId("contact-picker-clear"));
    expect(screen.getByTestId("picked").textContent).toBe("");
  });

  it("(b) «Nuevo contacto» lo crea sin salir del formulario, con el tipo ya puesto, y lo elige", async () => {
    const created = contact("n1", "Talleres Norte", { kinds: ["workshop"] });
    const server = fakeServer(agenda, { created });
    await renderWithApp(<PickerHarness />, { fetch: server.fetch });
    await user.click(screen.getByTestId("contact-picker-open"));
    await user.type(screen.getByLabelText("Buscar en la agenda"), "Talleres Norte");
    await user.click(screen.getByTestId("contact-picker-new"));
    const form = screen.getByTestId("contact-form");
    expect(form.tagName).toBe("FIELDSET");
    expect((within(form).getByLabelText("Nombre") as HTMLInputElement).value).toBe("Talleres Norte");
    expect((within(form).getByLabelText("Taller") as HTMLInputElement).checked).toBe(true);
    await user.click(within(form).getByRole("button", { name: "Añadir contacto" }));
    await waitFor(() => expect(screen.getByTestId("picked").textContent).toBe("n1"));
    expect(server.writes).toEqual([["POST /contacts", { name: "Talleres Norte", kinds: ["workshop"] }]]);
    await waitFor(() => expect(screen.getByTestId("contact-picker-value").textContent).toBe("Talleres Norte"));
  });

  it("(b) sin `core.contact.create` solo se elige", async () => {
    const server = fakeServer(agenda);
    await renderWithApp(<PickerHarness permissions={["core.contact.read"]} initial="a" />, { fetch: server.fetch });
    await waitFor(() => expect(screen.getByTestId("contact-picker-value").textContent).toBe("Ana Limpieza"));
    await user.click(screen.getByTestId("contact-picker-open"));
    await screen.findByTestId("contact-picker-suggested");
    expect(screen.queryByTestId("contact-picker-new")).toBeNull();
  });
});
