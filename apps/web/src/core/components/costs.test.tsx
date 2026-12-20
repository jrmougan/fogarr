import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useCostField, useCosts, useLinkCosts } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import { useExpenses } from "@fogarr/module-expenses/client/use-expenses";
import { renderHookWithApp, renderWithApp } from "@/testing/render";
import { CostBadge } from "./cost-badge";
import { CostField } from "./cost-field";

// Campo y distintivo de coste con los hooks y las reglas de verdad; el servidor es un `fetch`
// de prueba que contesta las lecturas y anota «Pasar a Gastos».

const H = "h1";
const BASE = `/api/v1/households/${H}`;
const TODAY = "2026-12-20";
const SUBJECT = { moduleId: "vehicles", entityType: "vehicle", entityId: "v1" } as const;

const member = (id: string, displayName: string, options: { isSelf?: boolean; hasAccount?: boolean; status?: string } = {}) => ({
  id,
  displayName,
  avatar: null,
  color: null,
  role: "MEMBER",
  status: options.status ?? "ACTIVE",
  hasAccount: options.hasAccount ?? true,
  isSelf: options.isSelf ?? false,
  joinedAt: "2026-01-01T00:00:00.000Z",
  leftAt: null,
});
const MEMBERS = [member("m-ana", "Ana", { isSelf: true }), member("m-ciro", "Ciro", { hasAccount: false }), member("m-dora", "Dora", { status: "LEFT" }), member("m-eva", "Eva", { status: "LEFT" })];

function cost(overrides: Partial<Cost> = {}): Cost {
  const ref = { moduleId: "vehicles", entityType: "refuel", entityId: "r1" };
  return {
    id: "c1",
    source: ref,
    subject: SUBJECT,
    amountCents: 4205,
    currency: "EUR",
    date: "2026-12-01",
    description: "Repostaje",
    categoryHint: "vehicle",
    paidByMemberId: "m-ana",
    status: "UNLINKED",
    link: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}
const LINK = { href: "/h/h1/expenses/e1", editHref: "/h/h1/expenses/e1/edit", settled: false, splitSummary: "A partes iguales entre 2" };

interface ServerOptions {
  status?: string;
  expensesEnabled?: boolean;
  permissions?: string[];
  link?: () => Response;
}

function fakeServer(options: ServerOptions = {}) {
  const links: unknown[] = [];
  const reads = { costs: [] as string[], expenses: 0 };
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === `${BASE}/costs/link`) {
      links.push(await request.json());
      return options.link?.() ?? Response.json({ linked: ["c1"], failed: [], remaining: 0 });
    }
    if (url.pathname === `${BASE}/costs`) {
      reads.costs.push(url.search);
      return url.searchParams.has("cursor")
        ? Response.json({ items: [cost({ id: "c2" })], nextCursor: null, summary: { count: 2, totalCents: 8410, linkableCount: 2 } })
        : Response.json({ items: [cost()], nextCursor: "next", summary: { count: 2, totalCents: 8410, linkableCount: 2 } });
    }
    if (url.pathname === `${BASE}/expenses/expenses`) {
      reads.expenses += 1;
      return Response.json({ items: [], nextCursor: null, summary: { count: 0, totalCents: 0 } });
    }
    if (url.pathname === `${BASE}/members`) return Response.json({ items: MEMBERS, nextCursor: null });
    if (url.pathname === BASE) {
      return Response.json({
        id: H,
        name: "Casa",
        type: "HOME",
        status: options.status ?? "ACTIVE",
        timezone: "Europe/Madrid",
        currency: "EUR",
        locale: "es",
        icon: null,
        member: { id: "m-ana", displayName: "Ana", role: "MEMBER" },
        modules: [{ id: "expenses", enabled: options.expensesEnabled ?? true, allowed: true, name: "Gastos", icon: "Receipt", version: 1 }],
        permissions: options.permissions ?? ["expenses.expense.create"],
      });
    }
    return new Response(null, { status: 404 });
  };
  return { fetch, links, reads };
}

/** Formulario de un módulo cualquiera: enseña lo que enviaría. */
function Form({ saved }: { saved?: Cost }) {
  const field = useCostField({ householdId: H, today: TODAY, cost: saved });
  return (
    <>
      <CostField field={field} />
      <output data-testid="output">{JSON.stringify(field.output && { ...field.output, createExpense: field.output.createExpense ?? "undefined" })}</output>
    </>
  );
}
const output = () => JSON.parse(screen.getByTestId("output").textContent ?? "null") as unknown;

describe("<CostField />", () => {
  it("RF-NUC-125: pide importe, fecha y pagador (cualquier miembro activo, con o sin cuenta) y ofrece «Añadir a Gastos» marcada", async () => {
    const user = userEvent.setup();
    await renderWithApp(<Form />, { fetch: fakeServer().fetch });
    const payer = await screen.findByLabelText("¿Quién pagó?");
    await waitFor(() => expect(within(payer).getAllByRole("option").map((option) => option.textContent)).toEqual(["Ana (Tú)", "Ciro"]));
    expect(output()).toBeNull();
    await user.type(screen.getByLabelText("Importe (EUR)"), "12,50");
    expect(output()).toEqual({ amountCents: 1250, date: TODAY, paidByMemberId: "m-ana", createExpense: true });
    await user.selectOptions(payer, "Ciro");
    await user.click(screen.getByLabelText(/^Añadir a Gastos/));
    expect(output()).toEqual({ amountCents: 1250, date: TODAY, paidByMemberId: "m-ciro", createExpense: false });
    await user.type(screen.getByLabelText("Importe (EUR)"), "9");
    expect(screen.getByLabelText("Importe (EUR)").getAttribute("aria-invalid")).toBe("true");
    expect(output()).toBeNull();
  });

  it("RF-NUC-125: sin Gastos activo o sin permiso no hay casilla y no se pide el gasto", async () => {
    for (const options of [{ expensesEnabled: false }, { permissions: [] }]) {
      const view = await renderWithApp(<Form />, { fetch: fakeServer(options).fetch });
      await userEvent.type(await screen.findByLabelText("Importe (EUR)"), "3");
      expect(screen.queryByTestId("cost-add-to-expenses")).toBeNull();
      expect(screen.queryByTestId("cost-settling")).toBeNull();
      expect(output()).toMatchObject({ amountCents: 300, createExpense: false });
      view.unmount();
    }
  });

  it("RF-NUC-129: con el hogar saldando cuentas, una nota en lugar de la casilla; el coste se puede guardar", async () => {
    await renderWithApp(<Form />, { fetch: fakeServer({ status: "SETTLING" }).fetch });
    await userEvent.type(await screen.findByLabelText("Importe (EUR)"), "3");
    expect(screen.getByTestId("cost-settling").textContent).toContain("saldando cuentas");
    expect(screen.queryByTestId("cost-add-to-expenses")).toBeNull();
    expect(output()).toMatchObject({ createExpense: false });
  });

  it("RF-NUC-125: un coste con gasto no ofrece la casilla, avisa si ya está liquidado y conserva al pagador que salió", async () => {
    await renderWithApp(<Form saved={cost({ status: "LINKED", paidByMemberId: "m-dora", link: { ...LINK, settled: true } })} />, { fetch: fakeServer().fetch });
    expect(await screen.findByRole("option", { name: "Dora (ya no está en el hogar)" })).toBeDefined();
    expect(screen.queryByRole("option", { name: /Eva/ })).toBeNull();
    expect(screen.getByTestId("cost-settled-warning")).toBeDefined();
    expect(screen.queryByTestId("cost-add-to-expenses")).toBeNull();
    expect(output()).toEqual({ amountCents: 4205, date: "2026-12-01", paidByMemberId: "m-dora", createExpense: "undefined" });
  });

  it("RF-NUC-128: si el gasto no se puede cambiar, el importe, la fecha y el pagador se bloquean y se dice por qué; el resto se puede guardar", async () => {
    const saved = cost({ status: "LINKED", link: { ...LINK, editHref: null, settled: true } });
    for (const [status, text] of [["SETTLING", "saldando cuentas"], ["ACTIVE", "No tienes permiso"]] as const) {
      const view = await renderWithApp(<Form saved={saved} />, { fetch: fakeServer({ status }).fetch });
      expect((await screen.findByTestId("cost-locked")).textContent).toContain(text);
      for (const label of ["Importe (EUR)", "Fecha", "¿Quién pagó?"]) expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
      expect(screen.queryByTestId("cost-settled-warning")).toBeNull();
      expect(output()).toMatchObject({ amountCents: saved.amountCents, date: saved.date });
      view.unmount();
    }
    // Con Gastos desactivado no se bloquea nada; con su gasto editable, solo el importe 0.
    const view = await renderWithApp(<Form saved={cost({ status: "LINKED", link: null })} />, { fetch: fakeServer({ expensesEnabled: false }).fetch });
    expect(((await screen.findByLabelText("Importe (EUR)")) as HTMLInputElement).disabled).toBe(false);
    view.unmount();
    await renderWithApp(<Form saved={cost({ status: "LINKED", link: LINK })} />, { fetch: fakeServer().fetch });
    const amount = await screen.findByLabelText("Importe (EUR)");
    await userEvent.clear(amount);
    await userEvent.type(amount, "0");
    expect(await screen.findByText(/no puede ser de 0/)).toBeDefined();
    expect(output()).toBeNull();
  });

  it("RF-NUC-125: un coste guardado sin gasto empieza con la casilla desmarcada", async () => {
    await renderWithApp(<Form saved={cost({ status: "DETACHED" })} />, { fetch: fakeServer().fetch });
    expect(((await screen.findByLabelText(/^Añadir a Gastos/)) as HTMLInputElement).checked).toBe(false);
    expect(output()).toMatchObject({ createExpense: false });
  });
});

describe("<CostBadge />", () => {
  it("RF-NUC-125: importe, resumen del reparto, enlace al gasto y «Ajustar reparto» solo si se puede editar", async () => {
    const view = await renderWithApp(<CostBadge householdId={H} cost={cost({ status: "LINKED", link: LINK })} />, { fetch: fakeServer().fetch });
    expect(screen.getByTestId("cost-amount").textContent).toMatch(/^42,05\s€$/);
    expect(screen.getByText("A partes iguales entre 2")).toBeDefined();
    expect(screen.getByRole("link", { name: "Ver gasto" }).getAttribute("href")).toBe(LINK.href);
    expect(screen.getByRole("link", { name: "Ajustar reparto" }).getAttribute("href")).toBe(LINK.editHref);
    expect(screen.queryByTestId("cost-link")).toBeNull();
    view.unmount();
    await renderWithApp(<CostBadge householdId={H} cost={cost({ status: "LINKED", link: { ...LINK, editHref: null } })} />, { fetch: fakeServer().fetch });
    expect(screen.getByRole("link", { name: "Ver gasto" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Ajustar reparto" })).toBeNull();
  });

  it("RF-NUC-127: «Pasar a Gastos» enlaza el coste y deja de ofrecerse", async () => {
    const server = fakeServer();
    await renderWithApp(<CostBadge householdId={H} cost={cost({ status: "DETACHED" })} />, { fetch: server.fetch });
    expect(screen.getByText("Su gasto se borró en Gastos")).toBeDefined();
    await userEvent.click(await screen.findByRole("button", { name: "Pasar a Gastos" }));
    expect((await screen.findByRole("status")).textContent).toBe("Añadido a Gastos");
    expect(server.links).toEqual([{ costIds: ["c1"] }]);
    expect(screen.queryByTestId("cost-link")).toBeNull();
    expect(screen.queryByText("Su gasto se borró en Gastos")).toBeNull();
  });

  it("RF-NUC-127: si no se puede enlazar dice el motivo, y un error de la API se enseña tal cual", async () => {
    const answers = [
      () => Response.json({ linked: [], failed: [{ costId: "c1", reason: "INVALID" }], remaining: 0 }),
      () => Response.json({ defined: true, code: "COST_PROVIDER_INACTIVE", status: 409, message: "Gastos no está activo en este hogar" }, { status: 409 }),
    ];
    await renderWithApp(<CostBadge householdId={H} cost={cost()} />, { fetch: fakeServer({ link: () => (answers.shift() as () => Response)() }).fetch });
    await userEvent.click(await screen.findByTestId("cost-link"));
    expect((await screen.findByRole("alert")).textContent).toBe("No se ha podido añadir a Gastos. Revisa el importe, la fecha, quién pagó y el reparto del gasto");
    await userEvent.click(screen.getByTestId("cost-link"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Gastos no está activo en este hogar"));
  });

  it("RF-NUC-127: no se ofrece con importe 0 ni si el hogar no lo permite", async () => {
    const both = await renderWithApp(
      <>
        <CostBadge householdId={H} cost={cost()} />
        <CostBadge householdId={H} cost={cost({ id: "c0", amountCents: 0 })} />
      </>,
      { fetch: fakeServer().fetch },
    );
    // El de 42,05 € sí lo ofrece: el hogar ya está leído y el de 0 € sigue sin botón.
    await screen.findByTestId("cost-link");
    const [withAmount, zero] = screen.getAllByTestId("cost-badge") as [HTMLElement, HTMLElement];
    expect(within(withAmount).queryByTestId("cost-link")).not.toBeNull();
    expect(within(zero).queryByTestId("cost-link")).toBeNull();
    both.unmount();

    function Settling() {
      const field = useCostField({ householdId: H, today: TODAY });
      return (
        <>
          <span data-testid="loaded">{field.currency}</span>
          <CostBadge householdId={H} cost={cost()} />
        </>
      );
    }
    await renderWithApp(<Settling />, { fetch: fakeServer({ status: "SETTLING" }).fetch });
    await waitFor(() => expect(screen.getByTestId("loaded").textContent).toBe("EUR"));
    expect(screen.queryByTestId("cost-link")).toBeNull();
  });

  it("RF-NUC-129: tras guardar sin poder crear el gasto, avisa junto al distintivo con el motivo", async () => {
    await renderWithApp(<CostBadge householdId={H} cost={cost({ warning: { code: "COST_NOT_LINKED", reason: "POLICY" } })} />, { fetch: fakeServer().fetch });
    expect(screen.getByRole("alert").textContent).toBe("No se ha podido añadir a Gastos. El hogar no admite gastos en su estado actual");
  });
});

describe("hooks de los costes", () => {
  it("RF-NUC-127: la lista se pagina por cursor y «Pasar a Gastos» en bloque vuelve a leer los costes y lo de Gastos", async () => {
    const server = fakeServer();
    const { result } = await renderHookWithApp(
      () => {
        const costs = useCosts(H, SUBJECT, { from: "2026-01-01" });
        // Se leen al pintar, como en una pantalla: TanStack Query solo avisa de lo que se lee.
        return { costs, ids: costs.data?.pages.flatMap((page) => page.items.map((item) => item.id)), more: costs.hasNextPage, expenses: useExpenses(H), link: useLinkCosts() };
      },
      { fetch: server.fetch },
    );
    await waitFor(() => expect(result.current.costs.isSuccess && result.current.expenses.isSuccess).toBe(true));
    expect(server.reads.costs).toEqual(["?subjectModule=vehicles&subjectType=vehicle&subjectId=v1&from=2026-01-01"]);
    await act(() => result.current.costs.fetchNextPage());
    await waitFor(() => expect(result.current.ids).toEqual(["c1", "c2"]));
    expect(result.current.more).toBe(false);

    const before = server.reads.costs.length;
    await act(() => result.current.link.mutateAsync({ householdId: H, subject: SUBJECT }));
    expect(server.links).toEqual([{ subject: SUBJECT }]);
    expect(server.reads.costs.length).toBeGreaterThan(before);
    expect(server.reads.expenses).toBe(2);
  });
});
