import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import type { MemberBalance, Settlement } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { PendingSettlementsWidget } from "../widgets/pending-settlements-widget";
import { BalancesPage } from "./balances-page";
import { ExpenseDetailPage } from "./expense-detail-page";
import { ExpensesSettingsPage } from "./expenses-settings-page";
import { SettlementDetailPage } from "./settlement-detail-page";
import { SettlementsPage } from "./settlements-page";

// Tutores (RF-GAS-19) y pagos propuestos al saldar cuentas (RF-GAS-42) en las pantallas de Gastos, con
// los hooks y los textos de verdad.

const BASE = "/api/v1/households/h1";
const PERMISSIONS = ["expenses.balance.read", "expenses.settlement.read", "expenses.settlement.create", "expenses.settings.manage"];
const view = (me = "ana", status = "ACTIVE"): HouseholdView => ({ id: "h1", name: "Casa", type: "HOME", status, timezone: "Europe/Madrid", icon: null, member: { id: me, displayName: me, role: "OWNER" }, modules: ["expenses"], permissions: PERMISSIONS });
const NAMES: Record<string, string> = { ana: "Ana", dani: "Dani", nico: "Nico", exa: "Exa" };
const person = (id: string, me: string) => ({ id, displayName: NAMES[id], avatar: null, color: null, role: "MEMBER", status: id === "exa" ? "FORMER" : "ACTIVE", hasAccount: id !== "nico", isSelf: id === me, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const balance = (memberId: string, balanceCents: number, extra: Partial<MemberBalance> = {}): MemberBalance => ({ memberId, displayName: NAMES[memberId] ?? "", status: "ACTIVE", hasAccount: memberId !== "nico", balanceCents, pendingOutCents: 0, pendingInCents: 0, projectedCents: balanceCents, ...extra });
const PROPOSED = {
  id: "s1",
  fromMemberId: "dani",
  toMemberId: "ana",
  amountCents: 2000,
  currency: "EUR",
  date: "2026-12-20",
  method: "CASH",
  note: null,
  status: "PENDING",
  origin: "CLOSING",
  createdByMemberId: null,
  resolvedByMemberId: null,
  resolvedAt: null,
  rejectionReason: null,
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  can: { update: false, cancel: false, confirm: true, reject: true, void: false },
} as unknown as Settlement;

interface Data {
  me?: string;
  balances?: MemberBalance[];
  settlements?: Settlement[];
  guardians?: string[];
  expense?: object;
}

async function show(page: ReactElement, data: Data = {}) {
  const writes: Array<[string, unknown]> = [];
  let guardians = data.guardians ?? [];
  const me = data.me ?? "ana";
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace(BASE, "");
    if (request.method !== "GET") {
      const body = (await request.json()) as { guardianMemberIds: string[] };
      writes.push([path, body]);
      guardians = body.guardianMemberIds;
      return Response.json({ memberId: "nico", includeInDefaultSplit: false, defaultShares: 1, guardianMemberIds: guardians });
    }
    if (path === "") return Response.json({ ...view(me), currency: "EUR", locale: "es", modules: [] });
    if (path === "/members") return Response.json({ items: ["ana", "dani", "nico", ...(request.url.includes("includeInactive=true") ? ["exa"] : [])].map((id) => person(id, me)), nextCursor: null });
    if (path === "/expenses/balances") return Response.json({ currency: "EUR", members: data.balances ?? [], plan: [], myDebts: [] });
    if (path === "/expenses/settlements") return Response.json({ items: data.settlements ?? [], nextCursor: null });
    if (path === "/expenses/settlements/s1") return Response.json(data.settlements?.[0]);
    if (path === "/expenses/settings") return Response.json({ defaultSplitStrategy: "EQUAL", settlementMethods: ["CASH"] });
    if (path === "/expenses/member-profiles") return Response.json({ items: ["ana", "dani", "nico"].map((memberId) => ({ memberId, includeInDefaultSplit: memberId !== "nico", defaultShares: 1, guardianMemberIds: memberId === "nico" ? guardians : [] })) });
    if (path === "/expenses/expenses/e1") return Response.json(data.expense);
    return Response.json({ items: [], nextCursor: null });
  };
  const router = createRouter({ routeTree: createRootRoute({ component: () => page }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  const rendered = await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  return { writes, rendered };
}

const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");
const row = async (name: string) => (await screen.findByTestId("balance-list")).querySelector(`[data-member="${name}"]`) as HTMLElement;

describe("tutores", () => {
  it("RF-GAS-19: en los ajustes se eligen entre los activos con cuenta y se guarda la lista completa de una vez", async () => {
    const { writes } = await show(<ExpensesSettingsPage household={view()} />);
    const card = await screen.findByTestId("member-guardians");
    expect(within(card).getAllByRole("listitem")).toHaveLength(1);
    const group = within(card).getByRole("group", { name: "Tutores de Nico" });
    expect(within(group).getAllByRole("checkbox").map((box) => (box as HTMLInputElement).labels?.[0]?.textContent)).toEqual(["Ana (Tú)", "Dani"]);
    expect(screen.getByTestId("guardians-none")).toBeDefined();
    expect(screen.getByText(/Los gastos ya apuntados no cambian/)).toBeDefined();
    fireEvent.click(within(group).getByLabelText("Ana (Tú)"));
    fireEvent.click(within(group).getByLabelText("Dani"));
    expect(writes).toEqual([]);
    fireEvent.click(within(card).getByRole("button", { name: "Guardar tutores de Nico" }));
    expect(await screen.findByText("Tutores guardados")).toBeDefined();
    expect(writes).toEqual([["/expenses/member-profiles/nico/guardians", { guardianMemberIds: ["ana", "dani"] }]]);
  });

  it("RF-GAS-19 CA2: en los saldos el menor sale «A cargo de…» y cada tutor dice por quién responde, sin que parezca deuda pendiente", async () => {
    await show(<BalancesPage household={view()} />, {
      balances: [
        balance("ana", 1500, { assumed: [{ memberId: "nico", amountCents: 12000, carriedCents: 0 }] }),
        balance("dani", -1500, { assumed: [{ memberId: "nico", amountCents: 0, carriedCents: 250 }, { memberId: "exa", amountCents: 100, carriedCents: 0 }] }),
        balance("nico", 0, { guardianMemberIds: ["ana", "dani"] }),
      ],
    });
    expect(plain(within(await row("Nico")).getByTestId("balance-state").textContent)).toBe("A cargo de Ana y Dani · Sin cuenta");
    expect(plain(within(await row("Ana")).getByTestId("balance-assumed").textContent)).toBe("Por Nico: 120,00 € en partes de todos los gastos hasta hoy, ya pagados o no");
    const dani = await row("Dani");
    expect(plain(within(dani).getByTestId("balance-carried").textContent)).toBe("Por Nico: 2,50 € que ya debía y pasó a su cargo, pagados o no");
    // Quien ya no está en los saldos también tiene nombre.
    await waitFor(() => expect(within(dani).getByTestId("balance-assumed").textContent).toContain("Por Exa"));
  });

  it("RF-GAS-19: al menor al que le deben se le dicen las dos cosas", async () => {
    await show(<BalancesPage household={view()} />, { balances: [balance("ana", -300), balance("nico", 300, { guardianMemberIds: ["ana"] })] });
    expect(plain(within(await row("Nico")).getByTestId("balance-state").textContent)).toBe("Le deben 3,00 € · A cargo de Ana · Sin cuenta");
  });

  it("RF-GAS-19 CA3: el detalle del gasto dice quién paga la parte del menor, con lo que se cargó entonces", async () => {
    const expense = {
      id: "e1", description: "Zapatos", amountCents: 1001, currency: "EUR", date: "2026-12-01", categoryId: "c", paidByMemberId: "ana", splitStrategy: "EXCLUSIVE",
      splits: [{ memberId: "nico", amountCents: 1001, inputValue: null, chargedTo: [{ memberId: "ana", amountCents: 501 }, { memberId: "dani", amountCents: 500 }] }],
      createdByMemberId: "ana", notes: null, tags: [], splitSummary: "Solo para uno", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
    };
    await show(<ExpenseDetailPage household={view()} registry={webRegistry} expenseId="e1" onRemoved={() => undefined} />, { expense });
    await waitFor(() => expect(plain(screen.getByTestId("guardian-charges").textContent)).toBe("La pagan Ana (5,01 €) y Dani (5,00 €)"));
  });
});

describe("pagos propuestos al saldar cuentas", () => {
  const cases = [
    ["ana", "Dani te debe 20,00 €", "Cuando recibas el dinero, confírmalo."],
    ["dani", "Debes 20,00 € a Ana", "Cuando se lo pagues, Ana lo confirmará."],
    ["nico", "Dani debe 20,00 € a Ana", "Lo confirma Ana cuando reciba el dinero."],
  ] as const;

  it.each(cases)("RF-GAS-42 CA3: %s lo ve en el historial sin que nadie diga que ha pagado", async (me, sentence, hint) => {
    await show(<SettlementsPage household={view(me, "SETTLING")} />, { me, settlements: [PROPOSED] });
    const list = await screen.findByTestId("settlements-list");
    await waitFor(() => expect(plain(list.textContent)).toContain(sentence));
    expect(plain(list.textContent)).toContain("Propuesto al saldar cuentas · Pendiente de pago");
    expect(within(list).getByTestId("settlement-proposed-hint").textContent).toBe(hint);
    expect(list.textContent).not.toContain("dice que");
    expect(list.textContent).not.toContain("Efectivo");
  });

  it("RF-GAS-42: el widget y el detalle dicen lo mismo, y el detalle, que lo propuso fogarr", async () => {
    const widget = await show(<PendingSettlementsWidget widgetId="w" householdId="h1" title="Pagos" />, { settlements: [PROPOSED] });
    await waitFor(() => expect(plain(screen.getByTestId("widget-pending").textContent)).toContain("Dani te debe 20,00 €"));
    widget.rendered.unmount();
    await show(<SettlementDetailPage household={view("dani", "SETTLING")} settlementId="s1" />, { me: "dani", settlements: [PROPOSED] });
    await waitFor(() => expect(plain(screen.getByRole("heading", { level: 1 }).textContent)).toBe("Debes 20,00 € a Ana"));
    expect(screen.getByTestId("settlement-status").textContent).toBe("Pendiente de pago");
    expect(screen.getByTestId("settlement-registered-by").textContent).toBe("fogarr, al saldar cuentas");
  });

  it("RF-GAS-42: en los saldos, lo propuesto no sale como pagado y el plan vacío no dice «Todo en orden»", async () => {
    await show(<BalancesPage household={view("ana", "SETTLING")} />, {
      balances: [balance("ana", 2000, { pendingInCents: 2000, projectedCents: 0 }), balance("dani", -2000, { pendingOutCents: 2000, projectedCents: 0 })],
      settlements: [PROPOSED],
    });
    const dani = await row("Dani");
    await waitFor(() => expect(plain(within(dani).getByTestId("balance-state").textContent)).toBe("Debe 20,00 € · pago propuesto de 20,00 €"));
    expect(plain(within(await row("Ana")).getByTestId("balance-state").textContent)).toBe("Le deben 20,00 € · cobro propuesto de 20,00 €");
    expect(screen.getByTestId("plan-empty").textContent).toContain("los que están pendientes dejan las cuentas a cero");
    expect(screen.getByTestId("expenses-settling-notice").textContent).toContain("fogarr propone los pagos");
  });

  it("RF-GAS-42: un pago declarado por una persona se sigue leyendo como siempre", async () => {
    await show(<SettlementsPage household={view()} />, { settlements: [{ ...PROPOSED, origin: "DECLARED" }] });
    await waitFor(() => expect(screen.getByTestId("settlements-list").textContent).toContain("Dani dice que te ha pagado"));
    expect(screen.queryByTestId("settlement-proposed-hint")).toBeNull();
  });
});
