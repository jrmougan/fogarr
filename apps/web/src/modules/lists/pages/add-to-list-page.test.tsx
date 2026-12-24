import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { repeatQuickAction, type HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { AddToListPage } from "./add-to-list-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params: Record<string, string>; children: ReactNode }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")} {...rest}>
      {children}
    </a>
  ),
}));

const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: ["lists"],
  permissions: ["lists.list.read", "lists.list.create", "lists.item.create"],
};
const list = (id: string, name: string, type: string) => ({
  id,
  name,
  type,
  icon: null,
  color: null,
  visibility: "HOUSEHOLD",
  sortOrder: 0,
  archivedAt: null,
  itemCount: 0,
  checkedCount: 0,
  description: null,
  ownerMemberId: null,
  createdByMemberId: null,
  myPendingCount: 0,
  revision: 1,
  pendingAssigneeIds: [],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
});
const LISTS = [list("l1", "Pendientes", "TODO"), list("l2", "Compra", "SHOPPING"), list("l3", "Farmacia", "SHOPPING")];

interface Item {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
}
const item = (listId: string, { id, name, quantity = null, unit = null }: Partial<Item>) => ({
  id: id ?? "x",
  listId,
  name: name ?? "",
  quantity,
  unit,
  note: null,
  aisleKey: null,
  isChecked: false,
  checkedByMemberId: null,
  checkedAt: null,
  assignedToMemberId: null,
  sortOrder: 1,
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
});

const SUGGESTIONS = [{ id: "s1", name: "Leche", aisleKey: null, unit: "l", lastQuantity: null }];
const reads: string[] = [];
async function show({ lists = LISTS, home = household, refuse = () => false }: { lists?: typeof LISTS; home?: HouseholdView; refuse?: () => boolean } = {}) {
  const writes: Array<[string, Record<string, unknown>]> = [];
  reads.length = 0;
  await renderWithApp(<AddToListPage household={home} />, {
    fetch: async (request) => {
      const path = new URL(request.url).pathname.replace("/api/v1/households/h1/lists", "");
      if (request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push([path, body]);
        if (refuse()) return Response.json({ defined: true, code: "ITEM_LIMIT_REACHED", status: 409, message: "La lista ya tiene el máximo de elementos" }, { status: 409 });
        return Response.json({ item: item("l2", body as Partial<Item>), revision: 2 }, { status: 201 });
      }
      reads.push(path);
      if (path === "/suggestions") return Response.json({ items: SUGGESTIONS });
      const found = lists.find(({ id }) => path === `/lists/${id}`);
      if (found) return Response.json({ list: found, items: found.id === "l2" ? [item("l2", { id: "i0", name: "Pan" })] : [], sections: [], revision: 1 });
      return Response.json({ items: lists, nextCursor: null });
    },
  });
  return writes;
}
const input = () => screen.findByLabelText<HTMLInputElement>("Añadir elemento");
const added = () => within(screen.getByTestId("add-to-list-added")).queryAllByRole("listitem").map((entry) => entry.textContent);

describe("RF-NUC-66 (Listas): añadir a la lista desde el botón «+»", () => {
  it("RF-NUC-66, RF-LIS-07: propone la primera lista de la compra y añade varios seguidos, con su cantidad, sin salir y sin perder el foco", async () => {
    const writes = await show();
    const field = await input();
    expect((screen.getByLabelText("Lista") as HTMLSelectElement).value).toBe("l2");
    await waitFor(() => expect(document.activeElement).toBe(field));
    await userEvent.type(field, "2 leche{Enter}");
    expect(field.value).toBe("");
    await userEvent.type(field, "1,5 kg tomates{Enter}");
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(added()).toEqual(["«tomates», añadido a «Compra»", "«leche», añadido a «Compra»"]));
    expect(writes.map(([path, body]) => [path, body["name"], body["quantity"], body["unit"]])).toEqual([
      ["/lists/l2/items", "leche", "2", undefined],
      ["/lists/l2/items", "tomates", "1.5", "kg"],
    ]);
    // La región existía antes de tener contenido: un lector de pantalla lo anuncia.
    expect(screen.getByTestId("add-to-list-added").getAttribute("aria-live")).toBe("polite");
    expect(screen.getByRole("link", { name: "Abrir «Compra»" }).getAttribute("href")).toBe("/h/h1/lists/l2");
  });

  it("RF-NUC-66 (e): elegir otra vez «Añadir a la lista» devuelve el foco al campo y conserva lo tecleado", async () => {
    await show();
    const field = await input();
    await userEvent.type(field, "arroz");
    screen.getByLabelText("Lista").focus();
    repeatQuickAction("lists.addItem");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.value).toBe("arroz");
  });

  it("RF-NUC-66: al elegir otra lista se conserva lo tecleado y va a esa", async () => {
    const writes = await show();
    await userEvent.type(await input(), "2 kg clavos");
    await userEvent.selectOptions(screen.getByLabelText("Lista"), "l1");
    expect((await input()).value).toBe("2 kg clavos");
    await userEvent.click(screen.getByRole("button", { name: "Añadir" }));
    // En una lista de tareas no hay cantidades: todo es el nombre.
    await waitFor(() => expect(writes.map(([path, body]) => [path, body["name"]])).toEqual([["/lists/l1/items", "2 kg clavos"]]));
  });

  it("RF-NUC-66, RF-LIS-07: lo que ya está pendiente se avisa y se puede añadir igualmente", async () => {
    const writes = await show();
    const field = await input();
    await waitFor(() => expect(reads).toContain("/lists/l2"));
    await userEvent.type(field, "pan{Enter}");
    expect(await screen.findByText(/«Pan» ya está en la lista/)).toBeTruthy();
    expect(writes).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Añadir igualmente" }));
    await waitFor(() => expect(writes).toHaveLength(1));
  });

  it("RF-NUC-66, RF-LIS-20: ofrece los frecuentes del hogar y, al escribir, los que casan, con la cantidad tecleada", async () => {
    const writes = await show();
    const field = await input();
    await userEvent.click(await screen.findByRole("button", { name: "Frecuentes" }));
    expect(within(screen.getByTestId("suggestions")).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.type(field, "2 lec");
    await userEvent.click(within(await screen.findByTestId("suggestions")).getByText("Leche"));
    await waitFor(() => expect(added()).toEqual(["«Leche», añadido a «Compra»"]));
    expect(writes).toEqual([["/lists/l2/items", expect.objectContaining({ name: "Leche", quantity: "2", unit: "l" })]]);
    expect(field.value).toBe("");
  });

  it("RF-NUC-66: sin red lo dice enseguida, sin enviarlo ni perderlo, y al volver se reintenta", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const writes = await show();
    await userEvent.type(await input(), "sal{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("No se ha añadido «sal» a «Compra»");
    await userEvent.click(screen.getByRole("button", { name: "Reintentar «sal»" }));
    expect(writes).toEqual([]);
    online.mockRestore();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar «sal»" }));
    await waitFor(() => expect(added()).toEqual(["«sal», añadido a «Compra»"]));
  });

  it("RF-NUC-66: si el servidor lo rechaza dice qué, dónde y por qué; seguir escribiendo no lo borra, y se puede reintentar o quitar", async () => {
    let refuse = true;
    const writes = await show({ refuse: () => refuse });
    const field = await input();
    await userEvent.type(field, "2 leche{Enter}tomates");
    const failed = async () => (await screen.findByRole("alert")).textContent;
    expect(await failed()).toContain("No se ha añadido «leche» a «Compra». La lista ya tiene el máximo de elementos");
    await userEvent.type(field, " cherry");
    expect(await failed()).toContain("«leche»");
    expect(field.value).toBe("tomates cherry");
    expect(added()).toEqual([]);

    refuse = false;
    await userEvent.click(screen.getByRole("button", { name: "Reintentar «leche»" }));
    await waitFor(() => expect(added()).toEqual(["«leche», añadido a «Compra»"]));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);

    refuse = true;
    await userEvent.type(field, "{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Quitar el aviso de «tomates cherry»" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("RF-NUC-66: sin listas lo dice y enlaza a crear una, a quien puede", async () => {
    await show({ lists: [] });
    expect((await screen.findByTestId("add-to-list-empty")).textContent).toBe("Todavía no hay ninguna lista");
    expect(screen.getByRole("link", { name: "Crear una lista" }).getAttribute("href")).toBe("/h/h1/lists");
    expect(screen.queryByTestId("add-to-list-form")).toBeNull();
  });

  it("RF-NUC-66: sin poder crear listas no hay enlace, y con el hogar archivado no hay formulario", async () => {
    await show({ lists: [], home: { ...household, permissions: ["lists.item.create"] } });
    await screen.findByTestId("add-to-list-empty");
    expect(screen.queryByRole("link")).toBeNull();
    await show({ home: { ...household, status: "ARCHIVED" } });
    expect(await screen.findByTestId("add-to-list-read-only")).toBeTruthy();
    expect(screen.queryByTestId("add-to-list-form")).toBeNull();
  });
});
