import { screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Balances, MemberBalance } from "@fogarr/module-expenses/domain/types";
import { renderWithApp } from "@/testing/render";
import { BalanceWidget } from "./balance-widget";

// El widget de verdad con los textos de verdad; los datos son los que devolverían
// `households.get` y `expenses.balances.get` por los hooks compartidos. Nada se recalcula en el
// widget: las cifras salen tal cual de la respuesta, a través de `balanceSummary`.
const mocks = vi.hoisted(() => ({
  type: "HOME" as string,
  balances: undefined as unknown as Balances,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@fogarr/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@fogarr/core/client")>()),
  useHousehold:() => ({ isPending: false, isError: false, data: { id: "h1", type: mocks.type, member: { id: "m-ana" } }, refetch: async () => undefined }),
}));
vi.mock("@fogarr/module-expenses/client/use-balances", () => ({
  useBalances: () => ({ isPending: false, isError: false, data: mocks.balances, refetch: async () => undefined }),
}));

function member(memberId: string, displayName: string, balanceCents: number, pending: { out?: number; in?: number } = {}, status: "ACTIVE" | "FORMER" = "ACTIVE"): MemberBalance {
  const pendingOutCents = pending.out ?? 0;
  const pendingInCents = pending.in ?? 0;
  return { memberId, displayName, status, hasAccount: true, balanceCents, pendingOutCents, pendingInCents, projectedCents: balanceCents + pendingOutCents - pendingInCents };
}

/** Normaliza los espacios duros que pone `Intl` en los importes. */
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

beforeEach(() => {
  mocks.type = "HOME";
});

describe("BalanceWidget (web)", () => {
  it("RF-GAS-35 CA4, RF-GAS-56: con 40 € de deuda y un pago de 40 € pendiente dice «Debes 40,00 € · 40,00 € pendientes de confirmación», sin la lista del plan", async () => {
    // El plan, calculado sobre lo proyectado, viene vacío: antes el widget decía «Debes» y nada más.
    mocks.balances = { currency: "EUR", members: [member("m-ana", "Ana", -4000, { out: 4000 }), member("m-bea", "Bea", 4000, { in: 4000 })], plan: [], myDebts: [] };
    await renderWithApp(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />);
    expect(plain(screen.getByTestId("widget-balance").textContent)).toBe("-40,00 €");
    expect(plain(screen.getByTestId("widget-balance-sentence").textContent)).toBe("Debes 40,00 € · 40,00 € pendientes de confirmación");
    // Con dos miembros no hay lista de saldos.
    expect(screen.queryByTestId("widget-balance-members")).toBeNull();
  });

  it("RF-GAS-35 CA4: a quien cobra le dice lo que le han pagado y falta confirmar", async () => {
    mocks.balances = { currency: "EUR", members: [member("m-ana", "Ana", 2500, { in: 1000 }), member("m-bea", "Bea", -2500, { out: 1000 })], plan: [], myDebts: [] };
    await renderWithApp(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />);
    expect(plain(screen.getByTestId("widget-balance-sentence").textContent)).toBe("Te deben 25,00 € · te han pagado 10,00 € sin confirmar");
  });

  it("RF-GAS-56: con más de dos miembros, el saldo de cada uno con su pendiente; quien mira sale como «Tú» y el ex miembro, marcado", async () => {
    mocks.balances = {
      currency: "EUR",
      members: [member("m-ana", "Ana", -5000, { out: 1000 }), member("m-bea", "Bea", 4000, { in: 1000 }), member("m-cris", "Cris", 1000, {}, "FORMER")],
      plan: [
        { fromMemberId: "m-ana", toMemberId: "m-bea", amountCents: 3000 },
        { fromMemberId: "m-ana", toMemberId: "m-cris", amountCents: 1000 },
      ],
      myDebts: [
        { fromMemberId: "m-ana", toMemberId: "m-bea", amountCents: 3000 },
        { fromMemberId: "m-ana", toMemberId: "m-cris", amountCents: 1000 },
      ],
    };
    await renderWithApp(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />);
    const list = screen.getByTestId("widget-balance-members");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(plain(screen.getByTestId("widget-balance-member-m-ana").textContent)).toBe("TúDebe 50,00 € · 10,00 € pendientes de confirmación");
    expect(plain(screen.getByTestId("widget-balance-member-m-bea").textContent)).toBe("BeaLe deben 40,00 € · 10,00 € por confirmar");
    expect(plain(screen.getByTestId("widget-balance-member-m-cris").textContent)).toBe("CrisLe deben 10,00 € · ya no está en el hogar");
    // El plan proyectado no se mezcla con el saldo real: no aparece «Pagas 30,00 € a Bea».
    expect(screen.queryByText(/Pagas/)).toBeNull();
  });

  it("RF-GAS-56 CA2: en el hogar personal no se pinta", async () => {
    mocks.type = "PERSONAL";
    mocks.balances = { currency: "EUR", members: [member("m-ana", "Ana", 0)], plan: [], myDebts: [] };
    const { container } = await renderWithApp(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />);
    expect(container.textContent).toBe("");
  });
});
