import { describe, expect, it } from "vitest";
import es from "../i18n/es.json";
import { BALANCE_LIST_MIN_MEMBERS, balanceSentence, balanceSummary, proposedTotals } from "./balance-summary";
import type { MemberBalance } from "./types";

function member(memberId: string, balanceCents: number, pending: { out?: number; in?: number } = {}, status: "ACTIVE" | "FORMER" = "ACTIVE"): MemberBalance {
  const pendingOutCents = pending.out ?? 0;
  const pendingInCents = pending.in ?? 0;
  return {
    memberId,
    displayName: memberId.toUpperCase(),
    status,
    hasAccount: true,
    balanceCents,
    pendingOutCents,
    pendingInCents,
    projectedCents: balanceCents + pendingOutCents - pendingInCents,
  };
}

/** ¿Existe la clave en los textos del módulo (`es` es la fuente de verdad)? */
function hasText(key: string): boolean {
  const path = key.split(".").slice(1);
  let node: unknown = (es as Record<string, unknown>)["expenses"];
  for (const part of path) {
    if (typeof node !== "object" || node === null) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

describe("balanceSummary: «Tu saldo» con lo pendiente junto al saldo real", () => {
  it("RF-GAS-35 CA4: deuda de 40 € con un pago pendiente de 40 €: «Debes 40 €» y «40 € pendientes de confirmación», sin restar lo pendiente del saldo", () => {
    // A debe 40 a B y ha declarado ya un pago de 40 que B no ha confirmado: el plan (sobre lo
    // proyectado) queda vacío, pero el saldo real sigue siendo −40.
    const summary = balanceSummary({ members: [member("a", -4000, { out: 4000 }), member("b", 4000, { in: 4000 })] }, "a");
    expect(summary.balanceCents).toBe(-4000);
    expect(summary.pendingOutCents).toBe(4000);
    expect(summary.sentence).toEqual([
      { key: "expenses.widgets.youOweAmount", amountCents: 4000 },
      { key: "expenses.widgets.youPendingOut", amountCents: 4000 },
    ]);
  });

  it("RF-GAS-35 CA4: quien cobra ve lo que le han declarado y aún no ha confirmado", () => {
    const summary = balanceSummary({ members: [member("a", -4000, { out: 1500 }), member("b", 4000, { in: 1500 })] }, "b");
    expect(summary.sentence).toEqual([
      { key: "expenses.widgets.owedToYouAmount", amountCents: 4000 },
      { key: "expenses.widgets.youPendingIn", amountCents: 1500 },
    ]);
  });

  it("RF-GAS-35 CA3: cero es cero, «Estás en paz», sin importe; y quien no aparece (ex miembro en paz) también", () => {
    expect(balanceSummary({ members: [member("a", 0), member("b", 0)] }, "a").sentence).toEqual([{ key: "expenses.widgets.allSettled" }]);
    const absent = balanceSummary({ members: [member("a", 1), member("b", -1)] }, "c");
    expect(absent).toMatchObject({ balanceCents: 0, pendingOutCents: 0, pendingInCents: 0, sentence: [{ key: "expenses.widgets.allSettled" }] });
  });

  it("RF-GAS-35: una deuda de 1 céntimo se dice, no se redondea a «en paz»", () => {
    expect(balanceSummary({ members: [member("a", -1), member("b", 1)] }, "a").sentence).toEqual([{ key: "expenses.widgets.youOweAmount", amountCents: 1 }]);
  });

  it("RF-GAS-56: con dos miembros no hay lista; con más de dos, la lista de todos en el orden de la API, con su pendiente y los ex miembros marcados", () => {
    expect(balanceSummary({ members: [member("a", -500), member("b", 500)] }, "a").members).toBeNull();
    expect(BALANCE_LIST_MIN_MEMBERS).toBe(3);

    const summary = balanceSummary({ members: [member("a", -5000, { out: 1000 }), member("b", 4000, { in: 1000 }), member("c", 1000, {}, "FORMER")] }, "b");
    expect(summary.members).toEqual([
      {
        memberId: "a",
        displayName: "A",
        isMe: false,
        former: false,
        balanceCents: -5000,
        sentence: [
          { key: "expenses.balances.owesAmount", amountCents: 5000 },
          { key: "expenses.balances.pendingOut", amountCents: 1000 },
        ],
      },
      {
        memberId: "b",
        displayName: "B",
        isMe: true,
        former: false,
        balanceCents: 4000,
        sentence: [
          { key: "expenses.balances.isOwedAmount", amountCents: 4000 },
          { key: "expenses.balances.pendingIn", amountCents: 1000 },
        ],
      },
      { memberId: "c", displayName: "C", isMe: false, former: true, balanceCents: 1000, sentence: [{ key: "expenses.balances.isOwedAmount", amountCents: 1000 }] },
    ]);
  });

  it("RF-GAS-35 CA4: el resumen no usa el plan; recibe solo los saldos y no recalcula ninguna cifra", () => {
    const members = [member("a", -2500, { out: 700, in: 300 }), member("b", 2500, { in: 700, out: 300 })];
    const summary = balanceSummary({ members }, "a");
    expect([summary.balanceCents, summary.pendingOutCents, summary.pendingInCents]).toEqual([-2500, 700, 300]);
    expect(summary.sentence.map((part) => part.amountCents)).toEqual([2500, 700, 300]);
  });

  it("RF-GAS-35 CA4: todas las claves que puede devolver existen en los textos en español", () => {
    const keys = new Set<string>();
    for (const balanceCents of [-1, 0, 1]) {
      for (const perspective of ["self", "other"] as const) {
        for (const part of balanceSentence({ balanceCents, pendingOutCents: 1, pendingInCents: 1 }, perspective)) keys.add(part.key);
      }
    }
    expect(keys.size).toBe(10);
    for (const key of keys) expect(hasText(key), key).toBe(true);
  });
});

describe("pagos propuestos al saldar cuentas", () => {
  const closing = { fromMemberId: "a", toMemberId: "b", amountCents: 2000, status: "PENDING", origin: "CLOSING" };

  it("RF-GAS-42: lo propuesto se dice aparte de lo declarado, sin afirmar que alguien haya pagado", () => {
    const proposed = proposedTotals([closing, { ...closing, amountCents: 500, origin: "DECLARED" }, { ...closing, status: "CONFIRMED" }]);
    expect(balanceSentence({ balanceCents: -2500, pendingOutCents: 2500, pendingInCents: 0 }, "self", proposed.get("a"))).toEqual([
      { key: "expenses.widgets.youOweAmount", amountCents: 2500 },
      { key: "expenses.widgets.youPendingOut", amountCents: 500 },
      { key: "expenses.balances.proposedOut", amountCents: 2000 },
    ]);
    expect(balanceSentence({ balanceCents: 2000, pendingOutCents: 0, pendingInCents: 2000 }, "self", proposed.get("b"))).toEqual([
      { key: "expenses.widgets.owedToYouAmount", amountCents: 2000 },
      { key: "expenses.balances.proposedIn", amountCents: 2000 },
    ]);
  });

  it("RF-GAS-42: si los pagos leídos son más recientes que los saldos, nunca se propone más de lo pendiente", () => {
    expect(balanceSentence({ balanceCents: -100, pendingOutCents: 0, pendingInCents: 0 }, "other", { pendingOutCents: 100, pendingInCents: 0 })).toEqual([{ key: "expenses.balances.owesAmount", amountCents: 100 }]);
  });
});
