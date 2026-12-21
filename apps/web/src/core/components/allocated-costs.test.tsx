import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Cost } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { AllocatedCosts } from "./allocated-costs";

const BASE = "/api/v1/households/h1";
const SUBJECT = { moduleId: "maintenance", entityType: "asset", entityId: "a1" } as const;
const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  timezone: "Europe/Madrid",
  icon: null,
  member: { id: "m-ana", displayName: "Ana", role: "OWNER" },
  modules: ["expenses", "maintenance"],
  permissions: ["expenses.expense.create"],
};

const cost = (id: string, overrides: Partial<Cost> = {}): Cost => ({
  id,
  source: { moduleId: "expenses", entityType: "expense", entityId: `e-${id}` },
  subject: SUBJECT,
  amountCents: 1_200,
  currency: "EUR",
  date: "2026-12-01",
  description: "Junta",
  categoryHint: null,
  paidByMemberId: "m-bea",
  status: "LINKED",
  link: { href: `/h/h1/expenses/e-${id}`, editHref: null, settled: false, splitSummary: "A partes iguales entre 2" },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});
const DETACHED = cost("c2", { description: "Bomba", amountCents: 3_000, status: "DETACHED", link: null });

function fakeServer(pages: Cost[][], deallocate: () => Response = () => Response.json({ expenseId: "e-c2" })) {
  const reads: URLSearchParams[] = [];
  const writes: unknown[] = [];
  const all = pages.flat();
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === `${BASE}/costs/deallocate`) {
      writes.push(await request.json());
      return deallocate();
    }
    if (url.pathname === `${BASE}/costs`) {
      reads.push(url.searchParams);
      const index = Number(url.searchParams.get("cursor") ?? 0);
      return Response.json({
        items: pages[index] ?? [],
        nextCursor: index + 1 < pages.length ? String(index + 1) : null,
        summary: { count: all.length, totalCents: all.reduce((sum, item) => sum + item.amountCents, 0), linkableCount: 0 },
      });
    }
    if (url.pathname === `${BASE}/members`) return Response.json({ items: [{ id: "m-bea", displayName: "Bea", role: "MEMBER", status: "ACTIVE" }], nextCursor: null });
    if (url.pathname === BASE) return Response.json({ ...household, currency: "EUR", locale: "es", modules: [{ id: "expenses", name: "Gastos", enabled: true }] });
    return new Response(null, { status: 404 });
  };
  return { fetch, reads, writes };
}

async function show(server: ReturnType<typeof fakeServer>, canManage = true) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <p>ficha</p>
          <AllocatedCosts household={household} subject={SUBJECT} canManage={canManage} />
        </>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch: server.fetch });
  await screen.findByText("ficha");
}

describe("gastos imputados a una entidad", () => {
  it("RF-NUC-174: total, concepto, fecha, quién pagó y enlace al gasto, paginado y solo lo imputado desde Gastos", async () => {
    const server = fakeServer([[cost("c1")], [cost("c3", { description: "Filtro" })]]);
    await show(server);
    const row = await screen.findByTestId("allocated-cost");
    await waitFor(() => expect(row.textContent).toContain("Bea"));
    expect(row.textContent).toContain("Junta");
    expect(row.textContent).toContain("2026");
    expect(screen.getByTestId("cost-amount").textContent).toContain("12,00");
    expect(screen.getByTestId("allocated-total").textContent).toContain("24,00");
    expect(screen.getByRole("link", { name: "Ver gasto" }).getAttribute("href")).toBe("/h/h1/expenses/e-c1");
    expect(screen.queryByTestId("allocated-remove")).toBeNull();
    expect(server.reads[0]?.get("sourceModule")).toBe("expenses");
    await userEvent.click(screen.getByRole("button", { name: "Ver más" }));
    await waitFor(() => expect(screen.getAllByTestId("allocated-cost")).toHaveLength(2));
  });

  it("RF-NUC-174: sin gastos imputados no pinta nada", async () => {
    const server = fakeServer([[]]);
    await show(server);
    await waitFor(() => expect(server.reads).toHaveLength(1));
    expect(screen.queryByText("Gastos imputados")).toBeNull();
  });

  it("RF-NUC-174: si su gasto se borró lo dice, ofrece «Pasar a Gastos» y se quita con confirmación", async () => {
    const server = fakeServer([[DETACHED]]);
    await show(server);
    await screen.findByText("Su gasto se borró en Gastos");
    expect(await screen.findByRole("button", { name: "Pasar a Gastos" })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Quitar «Bomba»" }));
    expect(server.writes).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Quitar", hidden: true }));
    await waitFor(() => expect(server.writes).toEqual([{ expenseId: "e-c2", expectedSubject: SUBJECT }]));
    await waitFor(() => expect(screen.queryByText("¿Quitar este coste?")).toBeNull());
  });

  it("RF-NUC-174: sin poder registrar costes no se ofrece quitarlo", async () => {
    await show(fakeServer([[DETACHED]]), false);
    await screen.findByTestId("allocated-cost");
    expect(screen.queryByTestId("allocated-remove")).toBeNull();
  });
});
