import type { CostCopies } from "@/core/kernel";

/** La copia de trabajo del importe de un trabajo o de un recibo (apartado 8.5, RF-MAN-41 c). La mantiene `@/core/costs`. */
export const maintenanceCostCopies: CostCopies = {
  intervention: {
    async read(db, ids, { lock }) {
      const query = db.selectFrom("maintenance_intervention").select(["id", "costCents as amountCents"]).where("id", "in", ids).orderBy("id");
      return (lock ? query.forUpdate() : query).execute();
    },
    async write(tx, id, costCents) {
      await tx.updateTable("maintenance_intervention").set({ costCents }).where("id", "=", id).execute();
    },
  },
  contractBill: {
    async read(db, ids, { lock }) {
      const query = db.selectFrom("maintenance_contract_bill").select(["id", "amountCents"]).where("id", "in", ids).orderBy("id");
      return (lock ? query.forUpdate() : query).execute();
    },
    async write(tx, id, amountCents) {
      await tx.updateTable("maintenance_contract_bill").set({ amountCents }).where("id", "=", id).execute();
    },
  },
};
