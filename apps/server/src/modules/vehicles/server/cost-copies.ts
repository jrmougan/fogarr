import { unitPriceFor } from "@fogarr/module-vehicles/domain/energy";
import { MAX_UNIT_PRICE_MILLIS } from "@fogarr/module-vehicles/domain/types";
import type { CostCopies, CostCopy } from "@/core/kernel";
import type { CostableEntity } from "./cost-link";

type Table = "vehicles_refuel" | "vehicles_service_record" | "vehicles_inspection" | "vehicles_insurance_policy" | "vehicles_tax_payment" | "vehicles_fine" | "vehicles_other_cost";

const copyIn = (table: Table): CostCopy => ({
  async read(db, ids, { lock }) {
    const query = db.selectFrom(table).select(["id", "amountCents"]).where("id", "in", ids).orderBy("id");
    return (lock ? query.forUpdate() : query).execute();
  },
  async write(tx, id, amountCents) {
    await tx.updateTable(table).set({ amountCents }).where("id", "=", id).execute();
  },
});

/** El importe de cada registro sigue a su coste; su fecha, no (apartado 8.1). Lo mantiene `@/core/costs`. */
export const vehiclesCostCopies: CostCopies = {
  refuel: {
    ...copyIn("vehicles_refuel"),
    // El precio por unidad deja de cuadrar y se rehace con el importe nuevo.
    async write(tx, id, amountCents) {
      const { quantityMilli } = await tx.selectFrom("vehicles_refuel").select("quantityMilli").where("id", "=", id).executeTakeFirstOrThrow();
      const price = unitPriceFor(quantityMilli, amountCents);
      await tx.updateTable("vehicles_refuel").set({ amountCents, unitPriceMillis: price > MAX_UNIT_PRICE_MILLIS ? null : price }).where("id", "=", id).execute();
    },
  },
  serviceRecord: copyIn("vehicles_service_record"),
  inspection: copyIn("vehicles_inspection"),
  insurancePolicy: copyIn("vehicles_insurance_policy"),
  taxPayment: copyIn("vehicles_tax_payment"),
  fine: copyIn("vehicles_fine"),
  otherCost: copyIn("vehicles_other_cost"),
} satisfies Record<CostableEntity, CostCopy>;
