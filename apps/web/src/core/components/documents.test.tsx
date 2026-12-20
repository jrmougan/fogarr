import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchiveEntry, Attachment, Document } from "@fogarr/core/contract";
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { AttachmentGallery } from "./attachment-gallery";
import { DocumentList } from "./document-list";
import { documentKindOptions, documentToDraft, draftToCreateInput, draftToUpdateInput, expiryState, newDocumentDraft } from "./document-view";
import { DocumentsPage } from "./documents-page";

// Archivador, documentos de una entidad y galería de adjuntos con los componentes, los hooks
// compartidos y los textos de verdad; el servidor es un `fetch` de prueba que anota lo pedido.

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
const ALL = ["core.document.read", "core.document.create", "core.document.update", "core.document.delete", "core.contact.read", "core.contact.create", "core.attachment.delete"];
const household = (permissions: string[] = ALL, role = "MEMBER"): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role },
  modules: ["pets", "vehicles"],
  permissions,
});

function attachment(id: string, originalName: string, overrides: Partial<Attachment> = {}): Attachment {
  const image = !originalName.endsWith(".pdf");
  return {
    id,
    mimeType: image ? "image/webp" : "application/pdf",
    sizeBytes: 1000,
    width: image ? 800 : null,
    height: image ? 600 : null,
    hasThumb: image,
    originalName,
    title: null,
    uploadedByMemberId: "m1",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function doc(id: string, title: string, overrides: Partial<Document> = {}): Document {
  return {
    id,
    title,
    kind: "other",
    subject: null,
    documentNumber: null,
    issuerName: null,
    issuerContactId: null,
    issuedOn: null,
    expiresOn: null,
    notes: null,
    archivedAt: null,
    archivedWithSubject: false,
    attachments: [],
    createdByMemberId: "m1",
    canUpdate: true,
    canDelete: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const NAMES: Record<string, string> = { "core:contact:c1": "Gestoría López", "pets:pet:p1": "Luna", "vehicles:vehicle:v1": "Coche" };
const HREFS: Record<string, string> = { "core:contact:c1": "/h/h1/contacts/c1", "pets:pet:p1": "/h/h1/pets/p1", "vehicles:vehicle:v1": "/h/h1/vehicles/v1" };
const notFound = () => Response.json({ defined: true, code: "NOT_FOUND", status: 404, message: "No encontrado" }, { status: 404 });

interface Options {
  entries?: (url: URL) => ArchiveEntry[] | undefined;
  attachments?: (url: URL) => Response;
  created?: Document;
}

function fakeServer(documents: Document[], options: Options = {}) {
  let current = [...documents];
  const reads: URLSearchParams[] = [];
  const writes: Array<[string, unknown]> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (request.method === "GET" && path === "/documents") {
      reads.push(url.searchParams);
      const items = options.entries?.(url) ?? current.filter((item) => url.searchParams.get("includeArchived") === "true" || !item.archivedAt).map((document) => ({ type: "document" as const, document }));
      return Response.json({ items, nextCursor: null });
    }
    if (request.method === "POST" && path === "/entities/resolve") {
      const { refs } = (await request.json()) as { refs: Array<{ moduleId: string; entityType: string; entityId: string }> };
      const items = refs.flatMap((ref) => {
        const key = `${ref.moduleId}:${ref.entityType}:${ref.entityId}`;
        return NAMES[key] ? [{ ref, title: NAMES[key], icon: "Contact", href: HREFS[key] }] : [];
      });
      return Response.json({ items, nextCursor: null });
    }
    if (request.method === "GET" && path === "/attachments") return options.attachments?.(url) ?? Response.json({ items: [], nextCursor: null });
    if (request.method === "GET" && path === "/contacts") return Response.json({ items: [], nextCursor: null });
    if (request.method === "POST" && path === "/attachments") {
      writes.push(["POST /attachments", null]);
      return Response.json(attachment("att-new", "factura.pdf"), { status: 201 });
    }
    const one = /^\/documents\/([^/]+)$/.exec(path);
    if (request.method === "GET") {
      const found = one ? current.find((item) => item.id === one[1]) : undefined;
      return found ? Response.json(found) : notFound();
    }
    const text = await request.text();
    writes.push([`${request.method} ${path}`, text ? JSON.parse(text) : null]);
    if (request.method === "POST" && path === "/documents") {
      const created = options.created ?? doc("new", "Nuevo");
      current = [created, ...current];
      return Response.json(created, { status: 201 });
    }
    if (request.method === "DELETE" && path.startsWith("/attachments/")) return Response.json({ id: path.split("/")[2], removed: true });
    const found = one ? current.find((item) => item.id === one[1]) : undefined;
    if (!found) return notFound();
    if (request.method === "DELETE") {
      current = current.filter((item) => item.id !== found.id);
      return Response.json({ id: found.id, removed: true });
    }
    const { archived, attachmentIds: _files, ...fields } = JSON.parse(text) as Record<string, unknown>;
    const saved = { ...found, ...fields, ...(archived === undefined ? {} : { archivedAt: archived ? "2026-12-20T10:00:00.000Z" : null }) } as Document;
    current = current.map((item) => (item.id === found.id ? saved : item));
    return Response.json(saved);
  };
  return { fetch, reads, writes };
}

const user = userEvent.setup();
const entry = (title: string) => screen.getByText(title).closest("li") as HTMLElement;

beforeEach(() => {
  // Las 10:00 del 20 de diciembre de 2026 en Madrid.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T09:00:00.000Z") });
  push.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RF-NUC-75 y RF-NUC-76 (web): archivador sin interfaz", () => {
  it("RF-NUC-75: caducado, «pronto» (30 días, como el filtro) o más adelante", () => {
    expect(expiryState(null, "2026-12-20")).toBeNull();
    expect(expiryState("2026-12-19", "2026-12-20")).toBe("expired");
    expect(expiryState("2026-12-20", "2026-12-20")).toBe("soon");
    expect(expiryState("2027-01-19", "2026-12-20")).toBe("soon");
    expect(expiryState("2027-01-20", "2026-12-20")).toBe("later");
  });

  it("RF-NUC-167 (b): un documento admite los tipos del núcleo y SOLO los del módulo de su entidad", () => {
    const descriptors: ModuleDescriptor[] = webRegistry.descriptors.map((descriptor) =>
      descriptor.id === "vehicles" ? { ...descriptor, documentKinds: [{ key: "vehicles.registration", labelKey: "vehicles.module.name" }] } : descriptor,
    );
    expect(documentKindOptions(null, descriptors).map((option) => option.value)).not.toContain("vehicles.registration");
    expect(documentKindOptions("pets", descriptors).map((option) => option.value)).not.toContain("vehicles.registration");
    expect(documentKindOptions("vehicles", descriptors).at(-1)).toEqual({ value: "vehicles.registration", labelKey: "vehicles.module.name" });
  });

  it("RF-NUC-76: al editar se envía solo lo cambiado; el emisor es un contacto O un nombre", () => {
    const original = documentToDraft(doc("d1", "Póliza", { kind: "policy", issuerName: "Seguros Sol", expiresOn: "2027-01-01", attachments: [attachment("a1", "p.pdf")] }));
    expect(draftToUpdateInput({ ...original, issuerContactId: "c1", expiresOn: "" }, original)).toEqual({ issuerContactId: "c1", issuerName: null, expiresOn: null });
    expect(draftToUpdateInput({ ...original, attachmentIds: ["a1", "a2"] }, original)).toEqual({ attachmentIds: ["a1", "a2"] });
    expect(draftToUpdateInput(original, original)).toEqual({});
    expect(draftToCreateInput({ ...newDocumentDraft(), title: " DNI ", kind: "identity", issuerContactId: "c1", issuerName: "ignorado" })).toEqual({ title: "DNI", kind: "identity", issuerContactId: "c1" });
  });
});

describe("RF-NUC-76 (web): archivador del hogar", () => {
  const general = doc("d1", "Contrato de alquiler", { kind: "contract", issuerContactId: "c1", expiresOn: "2026-12-01" });
  const pet = doc("d2", "Cartilla", { kind: "certificate", subject: { moduleId: "pets", entityType: "pet", entityId: "p1" }, expiresOn: "2027-01-10" });
  const later = doc("d3", "Garantía nevera", { kind: "warranty", issuerName: "Electro Sur", expiresOn: "2027-06-01" });
  const invoice: ArchiveEntry = { type: "attachment", attachment: attachment("f1", "itv.pdf"), role: "invoice", ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "v1" } };

  it("(c) une documentos y ficheros de entidades, con su origen enlazado y el estado de la caducidad", async () => {
    const server = fakeServer([general, pet, later], { entries: () => [general, pet, later].map((document) => ({ type: "document" as const, document })).concat([invoice] as never[]) });
    await renderWithApp(<DocumentsPage household={household()} registry={webRegistry} onOpen={() => undefined} />, { fetch: server.fetch });
    await screen.findByTestId("documents-list");
    expect(screen.getAllByTestId("archive-entry").map((item) => item.dataset["type"])).toEqual(["document", "document", "document", "attachment"]);
    expect(within(entry("Contrato de alquiler")).getByTestId("document-expiry").textContent).toBe("Caducado el 1 dic 2026");
    expect(within(entry("Contrato de alquiler")).getByTestId("document-expiry").dataset["state"]).toBe("expired");
    expect(within(entry("Cartilla")).getByTestId("document-expiry").textContent).toBe("Caduca el 10 ene 2027");
    expect(within(entry("Cartilla")).getByTestId("document-expiry").dataset["state"]).toBe("soon");
    expect(within(entry("Garantía nevera")).getByTestId("document-expiry").dataset["state"]).toBe("later");
    expect(entry("Garantía nevera").textContent).toContain("Garantía · Electro Sur");
    await waitFor(() => expect(entry("Contrato de alquiler").textContent).toContain("Gestoría López"));
    await user.click(within(entry("Cartilla")).getByRole("link", { name: "Luna" }));
    expect(push).toHaveBeenCalledWith("/h/h1/pets/p1");
    // El fichero de una entidad enlaza a ella (se edita allí) y se abre en otra pestaña.
    const file = entry("itv.pdf");
    expect(file.textContent).toContain("Factura");
    expect(within(file).getByRole("link", { name: "Coche" }).getAttribute("href")).toBe("/h/h1/vehicles/v1");
    const open = within(file).getByRole("link", { name: "itv.pdf" });
    expect([open.getAttribute("href"), open.getAttribute("target"), open.getAttribute("rel")]).toEqual(["/api/v1/households/h1/attachments/f1/content?variant=original", "_blank", "noopener noreferrer"]);
  });

  it("(d) filtra por origen, tipo, texto, «Caduca pronto» y archivados", async () => {
    const server = fakeServer([]);
    await renderWithApp(<DocumentsPage household={household()} registry={webRegistry} onOpen={() => undefined} />, { fetch: server.fetch });
    expect((await screen.findByTestId("documents-empty")).textContent).toContain("El archivador está vacío");
    const origin = screen.getByLabelText("Origen") as HTMLSelectElement;
    expect([...origin.options].map((option) => option.value)).toEqual(["", "core", "pets", "vehicles"]);
    fireEvent.change(origin, { target: { value: "pets" } });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "warranty" } });
    await user.type(screen.getByLabelText("Buscar"), "nevera");
    await user.click(screen.getByLabelText("Caduca pronto"));
    await user.click(screen.getByLabelText("Ver archivados"));
    await waitFor(() => expect(server.reads.at(-1)?.get("includeArchived")).toBe("true"));
    const last = server.reads.at(-1) as URLSearchParams;
    expect([last.get("module"), last.get("kind"), last.get("q"), last.get("expiringSoon"), last.get("limit")]).toEqual(["pets", "warranty", "nevera", "true", "40"]);
    expect((await screen.findByTestId("documents-empty")).textContent).toBe("Ningún documento coincide con los filtros.");
  });

  it("?open abre el documento con sus ficheros; se edita (solo lo cambiado), se archiva y se borra con confirmación", async () => {
    const opened = doc("d1", "Póliza hogar", {
      kind: "policy",
      documentNumber: "P-1",
      issuerContactId: "c1",
      notes: "Renovar",
      attachments: [attachment("i1", "portada.jpg"), attachment("p1", "condiciones.pdf")],
    });
    const server = fakeServer([opened]);
    const onOpen = vi.fn();
    await renderWithApp(<DocumentsPage household={household()} registry={webRegistry} openId="d1" onOpen={onOpen} />, { fetch: server.fetch });
    const detail = await screen.findByTestId("document-detail");
    await waitFor(() => expect(within(detail).getByRole("heading", { name: /Póliza hogar/ })).toBeDefined());
    expect(detail.textContent).toContain("P-1");
    await waitFor(() => expect(within(detail).getByRole("link", { name: "Gestoría López" }).getAttribute("href")).toBe("/h/h1/contacts/c1"));
    expect(within(detail).getAllByTestId("attachment-gallery-item").map((item) => item.dataset["kind"])).toEqual(["image", "file"]);
    // Los ficheros de un documento se quitan al editarlo, no desde la galería.
    expect(within(detail).queryByRole("button", { name: /Borrar «/ })).toBeNull();

    await user.click(within(detail).getByTestId("document-edit"));
    fireEvent.change(screen.getByLabelText("Fecha de caducidad"), { target: { value: "2027-03-01" } });
    await user.click(screen.getByRole("button", { name: "Quitar «portada.jpg»" }));
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await waitFor(() => expect(within(screen.getByTestId("document-detail")).getByTestId("document-expiry").textContent).toBe("Caduca el 1 mar 2027"));
    expect(server.writes).toEqual([["PATCH /documents/d1", { expiresOn: "2027-03-01", attachmentIds: ["p1"] }]]);

    await user.click(screen.getByTestId("document-archive"));
    await waitFor(() => expect(screen.getByTestId("document-unarchive")).toBeDefined());
    await user.click(screen.getByTestId("document-remove"));
    await user.click(screen.getByRole("button", { name: "Borrar documento", hidden: true }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(undefined));
    expect(server.writes.slice(1)).toEqual([
      ["PATCH /documents/d1", { archived: true }],
      ["DELETE /documents/d1", null],
    ]);
  });

  it("?open de uno que no existe o no se puede leer dice «no encontrado»", async () => {
    const server = fakeServer([]);
    await renderWithApp(<DocumentsPage household={household()} registry={webRegistry} openId="nope" onOpen={() => undefined} />, { fetch: server.fetch });
    expect(await screen.findByTestId("document-not-found")).toBeDefined();
  });

  it("(a) alta con título, tipo, caducidad y un PDF ya subido (`attachmentIds`); sin permiso no se ofrece", async () => {
    const created = doc("d9", "Factura luz", { kind: "invoice" });
    const server = fakeServer([], { created });
    const onOpen = vi.fn();
    const view = await renderWithApp(<DocumentsPage household={household()} registry={webRegistry} onOpen={onOpen} />, { fetch: server.fetch });
    await user.click(await screen.findByTestId("document-new"));
    const form = screen.getByTestId("document-form");
    expect(within(form).getByRole("button", { name: "Elegir un fichero" })).toBeDefined();
    expect((within(form).getByTestId("attachment-input") as HTMLInputElement).accept).toContain("application/pdf");
    fireEvent.change(within(form).getByLabelText("Título"), { target: { value: "Factura luz" } });
    fireEvent.change(within(form).getByLabelText("Tipo"), { target: { value: "invoice" } });
    fireEvent.change(within(form).getByLabelText("Fecha de emisión"), { target: { value: "2026-12-15" } });
    fireEvent.change(within(form).getByLabelText("Fecha de caducidad"), { target: { value: "2026-12-01" } });
    await user.click(within(form).getByRole("button", { name: "Guardar documento" }));
    expect(screen.getByTestId("document-form-error").textContent).toBe("La caducidad no puede ser anterior a la emisión.");
    fireEvent.change(within(form).getByLabelText("Fecha de caducidad"), { target: { value: "2027-12-15" } });
    fireEvent.change(within(form).getByLabelText("Nombre del emisor"), { target: { value: "Eléctrica" } });
    await user.upload(within(form).getByTestId("attachment-input") as HTMLInputElement, new File(["%PDF-1.4"], "factura.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(within(form).getByTestId("document-form-files").textContent).toContain("factura.pdf"));
    await user.click(within(form).getByRole("button", { name: "Guardar documento" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("d9"));
    expect(server.writes).toEqual([
      ["POST /attachments", null],
      ["POST /documents", { title: "Factura luz", kind: "invoice", issuerName: "Eléctrica", issuedOn: "2026-12-15", expiresOn: "2027-12-15", attachmentIds: ["att-new"] }],
    ]);
    view.unmount();
    await renderWithApp(<DocumentsPage household={household(["core.document.read"])} registry={webRegistry} onOpen={() => undefined} />, { fetch: server.fetch });
    await screen.findByTestId("documents-list");
    expect(screen.queryByTestId("document-new")).toBeNull();
  });
});

describe("RF-NUC-167 (c) (web): <DocumentList subject>", () => {
  const subject = { moduleId: "vehicles", entityType: "vehicle", entityId: "v1" } as const;
  const descriptors: ModuleDescriptor[] = webRegistry.descriptors.map((descriptor) =>
    descriptor.id === "vehicles" ? { ...descriptor, documentKinds: [{ key: "vehicles.registration", labelKey: "vehicles.module.name" }] } : descriptor,
  );

  it("lista los de la entidad, añade con la entidad y los tipos de su módulo, edita y archiva", async () => {
    const own = doc("d1", "Permiso de circulación", { kind: "vehicles.registration", subject, documentNumber: "1234-ABC", attachments: [attachment("p1", "permiso.pdf")] });
    const server = fakeServer([own], { created: doc("d2", "Seguro", { kind: "policy", subject }) });
    await renderWithApp(<DocumentList household={household()} subject={subject} descriptors={descriptors} />, { fetch: server.fetch });
    const item = await screen.findByText("Permiso de circulación");
    const row = item.closest("li") as HTMLElement;
    expect(row.textContent).toContain("Vehículos · 1234-ABC");
    expect(within(row).getByTestId("attachment-gallery-file").getAttribute("href")).toBe("/api/v1/households/h1/attachments/p1/content?variant=original");
    const read = server.reads[0] as URLSearchParams;
    expect([read.get("subjectModule"), read.get("subjectType"), read.get("subjectId")]).toEqual(["vehicles", "vehicle", "v1"]);

    await user.click(screen.getByTestId("document-list-new"));
    const kinds = [...(screen.getByLabelText("Tipo") as HTMLSelectElement).options].map((option) => option.value);
    expect(kinds).toContain("vehicles.registration");
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Seguro" } });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "policy" } });
    await user.click(screen.getByRole("button", { name: "Guardar documento" }));
    await screen.findByTestId("document-list-new");
    expect(server.writes[0]).toEqual(["POST /documents", { title: "Seguro", kind: "policy", subject }]);

    await user.click(screen.getByRole("button", { name: "Editar «Permiso de circulación»" }));
    fireEvent.change(screen.getByLabelText("Número"), { target: { value: "5678-DEF" } });
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
    await waitFor(() => expect(screen.getByText("Permiso de circulación").closest("li")?.textContent).toContain("5678-DEF"));
    await user.click(screen.getByRole("button", { name: "Archivar «Permiso de circulación»" }));
    await waitFor(() => expect(screen.queryByText("Permiso de circulación")).toBeNull());
    expect(server.writes.slice(1)).toEqual([
      ["PATCH /documents/d1", { documentNumber: "5678-DEF" }],
      ["PATCH /documents/d1", { archived: true }],
    ]);
    await user.click(screen.getByRole("button", { name: "Ver archivados" }));
    await waitFor(() => expect(screen.getByText("Permiso de circulación").closest("li")?.textContent).toContain("Archivado"));
  });

  it("sin permiso de crear ni `canUpdate`, solo lista", async () => {
    const server = fakeServer([doc("d1", "Ficha técnica", { subject, canUpdate: false })]);
    await renderWithApp(<DocumentList household={household(["core.document.read"])} subject={subject} />, { fetch: server.fetch });
    await screen.findByText("Ficha técnica");
    expect(screen.queryByTestId("document-list-new")).toBeNull();
    expect(screen.queryByRole("button", { name: /Editar/ })).toBeNull();
  });
});

describe("RF-NUC-73 (web): <AttachmentGallery>", () => {
  const entity = { refModule: "pets", refType: "pet", refId: "p1" } as const;

  it("miniaturas que se abren enteras, PDF en otra pestaña, borrar lo propio y una imagen rota desaparece", async () => {
    const server = fakeServer([], {
      attachments: () =>
        Response.json({
          items: [attachment("i1", "luna.jpg"), attachment("i2", "rota.jpg"), attachment("p1", "vacunas.pdf"), attachment("i3", "ajena.jpg", { uploadedByMemberId: "m2" })],
          nextCursor: null,
        }),
    });
    await renderWithApp(<AttachmentGallery household={household()} entity={entity} attachmentRole="photo" />, { fetch: server.fetch });
    await screen.findByTestId("attachment-gallery");
    const thumbs = screen.getAllByTestId("attachment-image") as HTMLImageElement[];
    expect(thumbs.map((image) => image.getAttribute("src"))).toEqual([
      "/api/v1/households/h1/attachments/i1/content?variant=thumb",
      "/api/v1/households/h1/attachments/i2/content?variant=thumb",
      "/api/v1/households/h1/attachments/i3/content?variant=thumb",
    ]);
    // Un adjunto que ya no se puede cargar (404) desaparece sin romper la galería.
    fireEvent.error(thumbs[1] as HTMLImageElement);
    await waitFor(() => expect(screen.getAllByTestId("attachment-gallery-item")).toHaveLength(3));
    const pdf = screen.getByTestId("attachment-gallery-file");
    expect([pdf.getAttribute("href"), pdf.getAttribute("target"), pdf.getAttribute("rel")]).toEqual(["/api/v1/households/h1/attachments/p1/content?variant=original", "_blank", "noopener noreferrer"]);
    // Un MEMBER solo borra lo que subió.
    expect(screen.queryByRole("button", { name: "Borrar «ajena.jpg»" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ver «luna.jpg» a tamaño completo" }));
    const viewer = screen.getByTestId("attachment-viewer");
    expect(within(viewer).getByRole("img", { name: "luna.jpg", hidden: true }).getAttribute("src")).toBe("/api/v1/households/h1/attachments/i1/content?variant=original");
    await user.click(within(viewer).getByRole("button", { name: "Cerrar", hidden: true }));
    await user.click(screen.getByRole("button", { name: "Borrar «luna.jpg»" }));
    await user.click(screen.getByRole("button", { name: "Borrar", hidden: true }));
    await waitFor(() => expect(server.writes).toEqual([["DELETE /attachments/i1", null]]));
  });

  it("pide los adjuntos de la entidad con su papel; si la entidad ya no existe (404) no pinta nada", async () => {
    const urls: URL[] = [];
    const server = fakeServer([], {
      attachments: (url) => {
        urls.push(url);
        return notFound();
      },
    });
    const view = await renderWithApp(<AttachmentGallery household={household()} entity={entity} attachmentRole="document" />, { fetch: server.fetch });
    await waitFor(() => expect(urls).toHaveLength(1));
    const asked = urls[0] as URL;
    expect([asked.searchParams.get("refModule"), asked.searchParams.get("refType"), asked.searchParams.get("refId"), asked.searchParams.get("role")]).toEqual(["pets", "pet", "p1", "document"]);
    await waitFor(() => expect(view.container.textContent).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
