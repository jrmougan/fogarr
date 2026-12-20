import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ListProposal, ListProposalTarget } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { defaultTarget } from "./accept-proposal-dialog";
import { ProposalsStrip } from "./proposals-strip";

// Franja «N propuestas» y confirmación con los componentes, los hooks compartidos y los textos
// de verdad; el servidor es un `fetch` de prueba que anota lo que se le pide.

const push = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params: Record<string, string>; children: ReactNode }) => (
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
  permissions: ["lists.list.read", "lists.list.create", "lists.item.create"],
};

function proposal(id: string, text: string, overrides: Partial<ListProposal> = {}): ListProposal {
  return {
    id,
    source: { moduleId: "pets", entityType: "supply", entityId: `s-${id}` },
    text,
    quantity: null,
    note: null,
    status: "PENDING",
    item: null,
    createdByMemberId: null,
    decidedByMemberId: null,
    decidedAt: null,
    createdAt: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
}

const targets: ListProposalTarget[] = [
  { listId: "l1", name: "Compra", isDefault: true },
  { listId: "l2", name: "Súper", isDefault: false },
];

interface Options {
  items: ListProposal[];
  targets?: ListProposalTarget[];
  canDecide?: boolean;
  /** Respuesta a las escrituras en lugar de la normal. */
  write?: () => Response;
}

function fakeServer(options: Options) {
  let pending = [...options.items];
  const writes: Array<[string, unknown]> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (path === "/list-proposals") return Response.json({ items: pending, nextCursor: null, targets: options.targets ?? targets, canDecide: options.canDecide ?? true });
    if (path === "/entities/resolve") return Response.json({ items: [{ ref: { moduleId: "pets", entityType: "supply", entityId: "s-a" }, title: "Pienso de Lúa", icon: "PawPrint", href: "/h/h1/pets/x" }], nextCursor: null });
    if (request.method === "GET") return new Response(null, { status: 503 });
    const text = await request.text();
    writes.push([path, text ? JSON.parse(text) : null]);
    if (options.write) return options.write();
    const id = path.split("/")[2];
    const found = pending.find((entry) => entry.id === id) as ListProposal;
    pending = pending.filter((entry) => entry.id !== id);
    return path.endsWith("/accept") ? Response.json({ proposal: { ...found, status: "ACCEPTED" }, href: "/lists/items/i1" }) : Response.json({ ...found, status: "DISMISSED" });
  };
  return { fetch, writes };
}

const user = userEvent.setup();
const row = (text: string) => screen.getByText(text, { exact: true }).closest("li") as HTMLElement;
// jsdom no implementa `showModal`: el `<dialog>` cuenta como oculto (por eso `hidden: true`).
const dialog = () => document.querySelector("dialog") as HTMLElement;
const dialogButton = (name: string) => within(dialog()).getByRole("button", { name, hidden: true });

describe("RF-LIS-36 (web): franja de propuestas", () => {
  it("RF-LIS-36 (CA6): con cero propuestas no hay franja", async () => {
    const server = fakeServer({ items: [] });
    await renderWithApp(<ProposalsStrip household={household} />, { fetch: server.fetch });
    await waitFor(() => expect(server.writes).toEqual([]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("list-proposals")).toBeNull();
  });

  it("RF-LIS-36 (CA6), RF-NUC-171 (a): enseña recuento, texto, cantidad y origen; sin poder decidir no hay botones", async () => {
    const server = fakeServer({ items: [proposal("a", "Pienso", { quantity: "1 saco" }), proposal("b", "Sal", { source: null })], canDecide: false, targets: [] });
    await renderWithApp(<ProposalsStrip household={household} />, { fetch: server.fetch });
    expect((await screen.findByRole("heading")).textContent).toBe("2 propuestas");
    expect(row("Pienso").textContent).toContain("1 saco");
    await user.click(await within(row("Pienso")).findByRole("link", { name: "Pienso de Lúa" }));
    expect(push).toHaveBeenCalledWith("/h/h1/pets/x");
    expect(within(row("Sal")).queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: /Añadir|Descartar/ })).toBeNull();
  });

  it("RF-LIS-36 (CA3): «Añadir» propone la lista abierta, deja corregir y envía texto, cantidad y lista", async () => {
    const server = fakeServer({ items: [proposal("a", "Pienso", { quantity: "1 saco" })] });
    await renderWithApp(<ProposalsStrip household={household} currentListId="l2" />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Añadir «Pienso» a una lista" }));
    expect((within(dialog()).getByLabelText("Lista") as HTMLSelectElement).value).toBe("l2");
    fireEvent.change(within(dialog()).getByLabelText("Cantidad"), { target: { value: " 2 sacos " } });
    fireEvent.click(dialogButton("Añadir"));
    await waitFor(() => expect(server.writes).toEqual([["/list-proposals/a/accept", { listId: "l2", text: "Pienso", quantity: "2 sacos" }]]));
    expect((await screen.findByText("«Pienso» se ha añadido a «Súper»")).tagName).toBe("OUTPUT");
    await waitFor(() => expect(screen.queryByTestId("list-proposals")).toBeNull());
  });

  it("RF-NUC-171 (c): un 409 de mi propia aceptación (reintento) cuenta como éxito; uno de otra persona, como error", async () => {
    let decidedByYou = true;
    const server = fakeServer({
      items: [proposal("a", "Pienso")],
      write: () => Response.json({ defined: true, code: "PROPOSAL_ALREADY_DECIDED", status: 409, message: "Ya decidida", data: { status: "ACCEPTED", decidedByYou } }, { status: 409 }),
    });
    await renderWithApp(<ProposalsStrip household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Añadir «Pienso» a una lista" }));
    fireEvent.click(dialogButton("Añadir"));
    expect(await screen.findByText("«Pienso» se ha añadido a «Compra»")).toBeTruthy();

    decidedByYou = false;
    await user.click(screen.getByRole("button", { name: "Añadir «Pienso» a una lista" }));
    fireEvent.click(dialogButton("Añadir"));
    expect((await within(dialog()).findByRole("alert", { hidden: true })).textContent).toBe("Otra persona ya ha decidido esta propuesta");
  });

  it("RF-LIS-36 (CA4): un 422 se enseña en la confirmación y la propuesta sigue", async () => {
    const server = fakeServer({
      items: [proposal("a", "Pienso")],
      write: () => Response.json({ defined: true, code: "ITEM_LIMIT_REACHED", status: 422, message: "La lista ha alcanzado el máximo de elementos" }, { status: 422 }),
    });
    await renderWithApp(<ProposalsStrip household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Añadir «Pienso» a una lista" }));
    fireEvent.click(dialogButton("Añadir"));
    expect((await within(dialog()).findByRole("alert", { hidden: true })).textContent).toBe("La lista ha alcanzado el máximo de elementos");
    expect(row("Pienso")).toBeTruthy();
  });

  it("RF-LIS-36 (CA8): sin destinos lo dice, no deja confirmar y ofrece crear una lista", async () => {
    const onCreateList = vi.fn();
    const server = fakeServer({ items: [proposal("a", "Pienso")], targets: [] });
    await renderWithApp(<ProposalsStrip household={household} onCreateList={onCreateList} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Añadir «Pienso» a una lista" }));
    expect(within(dialog()).getByTestId("proposal-no-targets").textContent).toContain("No hay ninguna lista de la compra activa");
    expect((dialogButton("Añadir") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialogButton("Crear una lista"));
    expect(onCreateList).toHaveBeenCalledOnce();
    expect(server.writes).toEqual([]);
  });

  it("RF-NUC-171 (e): «Descartar» envía el descarte y la franja desaparece", async () => {
    const server = fakeServer({ items: [proposal("a", "Pienso")] });
    await renderWithApp(<ProposalsStrip household={household} />, { fetch: server.fetch });
    await user.click(await screen.findByRole("button", { name: "Descartar «Pienso»" }));
    await waitFor(() => expect(screen.queryByTestId("list-proposals")).toBeNull());
    expect(server.writes.map(([path]) => path)).toEqual(["/list-proposals/a/dismiss"]);
  });
});

describe("RF-NUC-171 (b): lista de destino por defecto", () => {
  it("la abierta si es destino; si no, la predeterminada; sin destinos, ninguna", () => {
    expect(defaultTarget(targets, "l2")).toBe("l2");
    expect(defaultTarget(targets, "otra")).toBe("l1");
    expect(defaultTarget([{ listId: "x", name: "X", isDefault: false }])).toBe("x");
    expect(defaultTarget([])).toBeNull();
  });
});
