import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from "@tanstack/react-router";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { ExpenseDetailPage } from "../pages/expense-detail-page";

// «Pasar a un hogar compartido» (RF-GAS-08) desde el detalle, con los hooks, el editor de reparto y el
// enrutador de verdad; el servidor es un `fetch` de prueba que anota lo que se le envía.

const PERMISSIONS = ["expenses.expense.create", "expenses.expense.update", "expenses.expense.updateOwn", "expenses.recurring.read"];
const summary = (id: string, name: string, extra: object = {}) => ({ id, name, type: "HOME", status: "ACTIVE", icon: null, role: "MEMBER", memberCount: 3, ...extra });
const HOUSEHOLDS = [
  summary("p1", "Ana", { type: "PERSONAL", role: "OWNER" }),
  summary("h1", "Casa"),
  summary("h2", "Piso"),
  summary("usd", "Nueva York"),
  summary("off", "Sin gastos"),
  summary("guest", "De visita", { role: "GUEST" }),
  summary("closing", "Saldando", { status: "SETTLING" }),
];
const detail = (id: string) => {
  const item = HOUSEHOLDS.find((household) => household.id === id);
  return {
    ...item,
    timezone: "Europe/Madrid",
    currency: id === "usd" ? "USD" : "EUR",
    locale: "es",
    member: { id: "m-ana", displayName: "Ana", role: item?.role },
    modules: [{ id: "expenses", name: "Gastos", enabled: id !== "off", allowed: true, icon: "Wallet", version: 1 }],
    permissions: PERMISSIONS,
  };
};
const member = (id: string, displayName: string, hasAccount = true) => ({ id, displayName, avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount, isSelf: id === "m-ana", joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const category = (id: string, key: string, name: string) => ({ id, key, name, emoji: "📦", hex: "#888888", isSystem: true, position: 0 });

interface Options {
  expense?: Partial<Expense>;
  households?: string[];
  /** El destino no tiene la categoría del gasto. */
  otherCategories?: boolean;
  series?: object[];
  share?: (attempt: number) => Response | Promise<Response>;
  type?: string;
}

const conflict = (code: string, message: string, data?: object) => Response.json({ defined: true, code, status: 409, message, data }, { status: 409 });
const done = (discardedTags: string[] = []) => Response.json({ householdId: "h1", expense: { ...base, id: "e2" }, discardedTags });
const base = {
  id: "e1",
  description: "Cena",
  amountCents: 3000,
  currency: "EUR",
  date: "2026-12-01",
  categoryId: "c-food",
  paidByMemberId: "m-ana",
  splitStrategy: "EQUAL",
  splits: [{ memberId: "m-ana", amountCents: 3000, inputValue: null }],
  createdByMemberId: "m-ana",
  notes: null,
  tags: [],
  splitSummary: "Todo para 1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
} as unknown as Expense;

async function show(options: Options = {}) {
  const sent: Array<Record<string, unknown>> = [];
  let reads = 0;
  const visible = options.households ?? ["p1", "h1"];
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace("/api/v1/households", "");
    if (path === "") return Response.json({ items: HOUSEHOLDS.filter((item) => visible.includes(item.id)), nextCursor: null });
    const [, id = "", ...rest] = path.split("/");
    const tail = rest.join("/");
    if (tail === "") return Response.json(detail(id));
    if (tail === "expenses/expenses/e1/share") {
      sent.push((await request.json()) as Record<string, unknown>);
      return (await options.share?.(sent.length)) ?? done();
    }
    if (tail === "expenses/expenses/e1") {
      reads += 1;
      return Response.json({ ...base, ...options.expense, updatedAt: `2026-12-0${reads}T10:00:00.000Z` });
    }
    if (tail === "members") return Response.json({ items: id === "p1" ? [member("m-ana", "Ana")] : [member("m-ana", "Ana"), member("m-bea", "Bea"), member("m-nico", "Nico", false)], nextCursor: null });
    if (tail === "expenses/categories") return Response.json({ items: id === "p1" ? [category("c-food", "food", "Comida")] : options.otherCategories ? [category("c-other", "other", "Otros")] : [category("c-food", "food", "Comida")] });
    if (tail === "expenses/settings") return Response.json({ defaultSplitStrategy: "EQUAL", settlementMethods: ["CASH"] });
    if (tail === "expenses/member-profiles") {
      return Response.json({
        items: [
          { memberId: "m-ana", includeInDefaultSplit: true, defaultShares: 1 },
          { memberId: "m-bea", includeInDefaultSplit: true, defaultShares: 1 },
          { memberId: "m-nico", includeInDefaultSplit: false, defaultShares: 1, guardianMemberIds: ["m-ana", "m-bea"] },
        ],
      });
    }
    if (tail === "expenses/recurring") return Response.json({ items: options.series ?? [] });
    return Response.json({ items: [], nextCursor: null });
  };
  const household: HouseholdView = { id: "p1", name: "Ana", type: options.type ?? "PERSONAL", status: "ACTIVE", timezone: "Europe/Madrid", icon: null, member: { id: "m-ana", displayName: "Ana", role: "OWNER" }, modules: ["expenses"], permissions: PERMISSIONS };
  function Page() {
    const { householdId, expenseId } = useParams({ strict: false }) as { householdId: string; expenseId: string };
    return householdId === "p1" ? <ExpenseDetailPage household={household} registry={webRegistry} expenseId={expenseId} onRemoved={() => undefined} /> : <p>destino</p>;
  }
  const root = createRootRoute({ component: Outlet });
  const route = createRoute({ getParentRoute: () => root, path: "/h/$householdId/expenses/$expenseId", component: Page });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ["/h/p1/expenses/e1"] }) });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  await screen.findByTestId("expense-detail");
  return { sent, router };
}

const open = async () => userEvent.click(screen.getByTestId("expense-share"));
const submit = () => screen.getByRole("button", { name: "Pasar el gasto", hidden: true }) as HTMLButtonElement;
const path = (router: { history: { location: { pathname: string } } }) => router.history.location.pathname;
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

describe("pasar un gasto personal a un hogar compartido", () => {
  it("RF-GAS-08 CA2: propone a quien lo pasa y el reparto del destino, avisa de qué se verá y al acabar abre el gasto allí", async () => {
    const { sent, router } = await show();
    await open();
    const form = await screen.findByTestId("share-form");
    expect(screen.getByTestId("share-dialog").textContent).toContain("no se puede deshacer");
    expect(screen.getByTestId("share-visible").textContent).toContain("las notas y el ticket");
    expect((within(form).getByLabelText("¿Quién pagó?") as HTMLSelectElement).value).toBe("m-ana");
    expect(within(form).queryByLabelText("Categoría")).toBeNull();
    fireEvent.click(submit());
    await waitFor(() => expect(path(router)).toBe("/h/h1/expenses/e2"));
    expect(sent).toEqual([
      { targetHouseholdId: "h1", paidByMemberId: "m-ana", expectedUpdatedAt: "2026-12-01T10:00:00.000Z", split: { strategy: "EQUAL", participants: [{ memberId: "m-ana" }, { memberId: "m-bea" }] } },
    ]);
  });

  it("RF-GAS-08: solo ofrece hogares compartidos activos, con la misma moneda, con Gastos y sin ser invitado", async () => {
    await show({ households: HOUSEHOLDS.map((item) => item.id) });
    await open();
    const select = await screen.findByLabelText("Hogar");
    expect(within(select).getAllByRole("option", { hidden: true }).map((option) => option.textContent)).toEqual(["Elige un hogar", "Casa", "Piso"]);
    expect(screen.queryByTestId("share-form")).toBeNull();
  });

  it("RF-GAS-08: sin ningún hogar que valga lo explica; en un hogar compartido no hay botón", async () => {
    await show({ households: ["p1", "usd"] });
    await open();
    expect((await screen.findByTestId("share-no-targets")).textContent).toContain("misma moneda");
  });

  it("RF-GAS-08 CA4: desde un hogar compartido no se ofrece", async () => {
    await show({ type: "HOME" });
    expect(screen.queryByTestId("expense-share")).toBeNull();
  });

  it("RF-GAS-08 CA3: si el destino no tiene la categoría hay que elegir una, y se dice qué etiquetas no han pasado", async () => {
    const { sent, router } = await show({ otherCategories: true, share: () => done(["Vacaciones", "Trabajo"]) });
    await open();
    const select = await screen.findByLabelText("Categoría");
    expect(submit().disabled).toBe(true);
    fireEvent.change(select, { target: { value: "c-other" } });
    fireEvent.click(submit());
    expect((await screen.findByTestId("share-discarded-tags")).textContent).toContain("«Vacaciones» y «Trabajo»");
    expect(sent[0]).toMatchObject({ categoryId: "c-other" });
    await userEvent.click(screen.getByTestId("expense-shared-open"));
    expect(path(router)).toBe("/h/h1/expenses/e2");
  });

  it("RF-GAS-08 CA3: con CATEGORY_REQUIRED del servidor se pide la categoría y se puede volver a enviar", async () => {
    const { sent, router } = await show({ share: (attempt) => (attempt === 1 ? Response.json({ defined: true, code: "CATEGORY_REQUIRED", status: 422, message: "Elige una de las suyas" }, { status: 422 }) : done()) });
    await open();
    await screen.findByTestId("share-form");
    fireEvent.click(submit());
    fireEvent.change(await screen.findByLabelText("Categoría"), { target: { value: "c-food" } });
    fireEvent.click(submit());
    await waitFor(() => expect(path(router)).toBe("/h/h1/expenses/e2"));
    expect(sent.map((body) => body["categoryId"])).toEqual([undefined, "c-food"]);
  });

  it("RF-GAS-08 CA4: si ya estaba pasado no es un error: dice dónde está y enlaza al gasto", async () => {
    await show({ share: () => conflict("EXPENSE_ALREADY_SHARED", "Ya está", { targetHouseholdId: "h1", expenseId: "e9" }) });
    await open();
    await screen.findByTestId("share-form");
    fireEvent.click(submit());
    expect((await screen.findByTestId("expense-shared")).textContent).toBe("Este gasto ya se había pasado a «Casa»");
    expect(screen.getByTestId("expense-shared-open").getAttribute("href")).toBe("/h/h1/expenses/e9");
  });

  it("RF-GAS-08 CA4: un doble clic envía una sola petición", async () => {
    let answer: (response: Response) => void = () => undefined;
    const { sent, router } = await show({ share: () => new Promise<Response>((resolve) => (answer = resolve)) });
    await open();
    await screen.findByTestId("share-form");
    fireEvent.click(submit());
    fireEvent.click(submit());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(submit().disabled).toBe(true);
    fireEvent.click(submit());
    answer(done());
    await waitFor(() => expect(path(router)).toBe("/h/h1/expenses/e2"));
    expect(sent).toHaveLength(1);
  });

  it("RF-GAS-08: si el gasto cambió, «Volver a cargar» lo lee otra vez y envía la versión nueva", async () => {
    const { sent, router } = await show({ share: (attempt) => (attempt === 1 ? conflict("EXPENSE_CONFLICT", "Ha cambiado") : done()) });
    await open();
    await screen.findByTestId("share-form");
    fireEvent.click(submit());
    fireEvent.click(await screen.findByTestId("share-reload"));
    await waitFor(() => expect(screen.queryByTestId("share-error")).toBeNull());
    // El formulario se monta de nuevo cuando llega la lectura.
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.click(submit());
    await waitFor(() => expect(path(router)).toBe("/h/h1/expenses/e2"));
    expect(sent.map((body) => body["expectedUpdatedAt"])).toEqual(["2026-12-01T10:00:00.000Z", "2026-12-02T10:00:00.000Z"]);
  });

  it("RF-GAS-08 CA5: el primero de una serie activa se la lleva, y sin tocar el reparto se envía sin lista", async () => {
    const recurrence = { seriesId: "s1", unit: "MONTH", every: 1, status: "ACTIVE", nextRunDate: "2027-01-01" };
    const series = [{ id: "s1", description: "Cena", amountCents: 3000, currency: "EUR", categoryId: "c-food", paidByMemberId: "m-ana", unit: "MONTH", every: 1, status: "ACTIVE", startDate: "2026-12-01", nextRunDate: "2027-01-01", failureCode: null }];
    const { sent } = await show({ expense: { recurrence, occurrenceDate: "2026-12-01" } as Partial<Expense>, series });
    await open();
    expect((await screen.findByTestId("share-series-note")).textContent).toContain("Es el primero de una serie");
    fireEvent.click(submit());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty("split");
  });

  it("RF-GAS-08: avisa de lo que le pasa al coste de origen y a la imputación; con documentos no deja seguir", async () => {
    await show({ expense: { origin: { moduleId: "vehicles", entityType: "refuel", entityId: "r1" }, allocation: { moduleId: "maintenance", title: "Caldera" }, documentCount: 1 } as Partial<Expense> });
    await open();
    expect(screen.getByTestId("share-origin-note").textContent).toContain("se queda sin gasto");
    expect(screen.getByTestId("share-allocation-note").textContent).toContain("«Caldera»");
    expect(screen.getByTestId("share-documents")).toBeDefined();
    expect(screen.queryByTestId("share-form")).toBeNull();
  });

  it("RF-GAS-19 (reparto en el destino): si participa alguien con tutores allí, dice quién paga su parte", async () => {
    await show();
    await open();
    const editor = await screen.findByTestId("split-editor");
    fireEvent.click(within(editor).getAllByRole("checkbox", { hidden: true })[2] as HTMLElement);
    expect(plain(within(editor).getByTestId("guardian-charges").textContent)).toBe("La pagan Ana (5,00 €) y Bea (5,00 €)");
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();
  });
});
