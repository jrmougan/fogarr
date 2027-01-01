import { describe, expect, it } from "vitest";
import { debtorsOf, expensePayments, remainingCents, totalDebts } from "./expense-payments";

const rent = { paidByMemberId: "suso", splits: [{ memberId: "suso", amountCents: 35323 }, { memberId: "axel", amountCents: 35323 }], charges: [] };
const pay = (amountCents: number, status: string, fromMemberId = "axel", toMemberId = "suso") => ({ fromMemberId, toMemberId, amountCents, status });

describe("pagos de un gasto", () => {
  it("RF-GAS-79 CA2: suma lo confirmado y lo pendiente; lo rechazado, cancelado o anulado no cuenta", () => {
    const [axel] = expensePayments(rent, [pay(20000, "CONFIRMED"), pay(5000, "PENDING"), pay(1, "REJECTED"), pay(2, "CANCELLED"), pay(3, "VOIDED")]);
    expect(axel).toEqual({ memberId: "axel", shareCents: 35323, paidCents: 20000, pendingCents: 5000 });
    expect(axel && remainingCents(axel)).toBe(10323);
  });

  it("RF-GAS-79 CA4: si el gasto baja después, no falta nada; si cambia quien lo pagó, aquel pago deja de contar", () => {
    const cheaper = { ...rent, splits: [{ memberId: "suso", amountCents: 100 }, { memberId: "axel", amountCents: 100 }] };
    expect(expensePayments(cheaper, [pay(200, "CONFIRMED")]).map(remainingCents)).toEqual([0]);
    expect(expensePayments({ ...rent, paidByMemberId: "axel" }, [pay(35323, "CONFIRMED")])).toEqual([{ memberId: "suso", shareCents: 35323, paidCents: 0, pendingCents: 0 }]);
  });

  it("RF-GAS-79 CA1: lo que debe en total ya descuenta lo que pagó él; a quien le deben no debe nada", () => {
    expect([...totalDebts([{ memberId: "axel", projectedCents: -29323 }, { memberId: "suso", projectedCents: 29323 }])]).toEqual([["axel", 29323], ["suso", 0]]);
  });

  it("RF-GAS-79: de la parte de un menor responden sus tutores, sumada a la suya; quien pagó o tiene 0 no sale", () => {
    const expense = {
      paidByMemberId: "ana",
      splits: [{ memberId: "ana", amountCents: 100 }, { memberId: "dani", amountCents: 100 }, { memberId: "nico", amountCents: 101 }, { memberId: "eva", amountCents: 0 }],
      charges: [{ dependentMemberId: "nico", guardianMemberId: "ana", amountCents: 51 }, { dependentMemberId: "nico", guardianMemberId: "dani", amountCents: 50 }],
    };
    expect(debtorsOf(expense)).toEqual([{ memberId: "dani", shareCents: 150 }]);
  });
});
