import { describe, expect, it } from "@jest/globals";
import { expense, settlement } from "./fixtures";
import { canCreateExpense, canDeclareSettlement, editableInApp, expensePermissions, myBalanceCents, pendingForMe, planAction, settlementSentenceKey } from "./view";

const MEMBER = ["expenses.expense.create", "expenses.expense.updateOwn", "expenses.expense.deleteOwn", "expenses.expense.update", "expenses.expense.delete", "expenses.settlement.create", "expenses.settlement.read"];
const LIMITED = ["expenses.expense.create", "expenses.expense.updateOwn", "expenses.expense.deleteOwn", "expenses.settlement.create", "expenses.settlement.read"];
const household = (permissions: string[], overrides: { type?: string; status?: string } = {}) => ({ type: "SHARED", status: "ACTIVE", permissions, member: { id: "m-ana" }, ...overrides });

describe("qué enseña la aplicación según el hogar y los permisos (apartado 7)", () => {
  it("RF-GAS-04 y RF-GAS-05: el propio gasto con «…Own»; el de otro, solo con el permiso completo (LIMITED no)", () => {
    const mine = expense({ id: "e1", createdByMemberId: "m-ana" });
    const theirs = expense({ id: "e2", createdByMemberId: "m-bea" });
    expect(expensePermissions(household(LIMITED), mine)).toEqual({ edit: true, remove: true });
    expect(expensePermissions(household(LIMITED), theirs)).toEqual({ edit: false, remove: false });
    expect(expensePermissions(household(MEMBER), theirs)).toEqual({ edit: true, remove: true });
    // Con el hogar liquidándose o archivado no se escriben gastos (RF-GAS-09).
    expect(expensePermissions(household(MEMBER, { status: "SETTLING" }), mine)).toEqual({ edit: false, remove: false });
    expect(canCreateExpense(household(MEMBER, { status: "SETTLING" }))).toBe(false);
    expect(canCreateExpense(household(MEMBER))).toBe(true);
  });

  it("RF-GAS-37: se salda también en SETTLING; nunca en el hogar personal ni archivado", () => {
    expect(canDeclareSettlement(household(MEMBER, { status: "SETTLING" }))).toBe(true);
    expect(canDeclareSettlement(household(MEMBER, { status: "ARCHIVED" }))).toBe(false);
    expect(canDeclareSettlement(household(MEMBER, { type: "PERSONAL" }))).toBe(false);
  });

  it("RF-GAS-36 y RF-GAS-41: «Pagar» si debo, «Me han pagado» si cobro, «Registrar pago» solo para quien gestiona", () => {
    expect(planAction({ fromMemberId: "m-ana", toMemberId: "m-bea", amountCents: 1 }, "m-ana", false)).toBe("pay");
    expect(planAction({ fromMemberId: "m-bea", toMemberId: "m-ana", amountCents: 1 }, "m-ana", false)).toBe("received");
    expect(planAction({ fromMemberId: "m-bea", toMemberId: "m-cris", amountCents: 1 }, "m-ana", false)).toBeNull();
    expect(planAction({ fromMemberId: "m-bea", toMemberId: "m-cris", amountCents: 1 }, "m-ana", true)).toBe("register");
  });

  it("RF-GAS-38: primero los pagos que puedo confirmar; después los míos que esperan; los ajenos, no", () => {
    const toConfirm = settlement({ id: "s1", can: { update: false, confirm: true, reject: true, cancel: false, void: false } });
    const myOwn = settlement({ id: "s2", fromMemberId: "m-ana", toMemberId: "m-bea" });
    const others = settlement({ id: "s3", fromMemberId: "m-bea", toMemberId: "m-cris" });
    const done = settlement({ id: "s4", status: "CONFIRMED" });
    expect(pendingForMe([myOwn, others, toConfirm, done], "m-ana").map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(settlementSentenceKey(toConfirm, "m-ana")).toBe("expenses.settlements.sentence.pendingToMe");
    expect(myBalanceCents({ members: [] }, "m-ana")).toBe(0);
  });

  it("RF-GAS-32: un gasto por líneas del ticket se edita en la aplicación; uno con una estrategia desconocida, en la web", () => {
    expect(editableInApp(expense({ id: "e1", splitStrategy: "CUSTOM" }))).toBe(true);
    expect(editableInApp(expense({ id: "e1", splitStrategy: "ITEMIZED" }))).toBe(true);
    expect(editableInApp({ splitStrategy: "FUTURA" })).toBe(false);
  });
});
