import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import { cancelPendingDelivery } from "@/core/notifications";

export const settlementRef = (settlementId: string): EntityRef => ({ moduleId: "expenses", entityType: "settlement", entityId: settlementId });

const SETTLEMENT_NOTICES = ["expenses.settlement.requested", "expenses.settlement.proposed", "expenses.settlement.confirmed", "expenses.settlement.rejected"];

/** El pago cambia de estado o de importe: lo que se avisó de él y aún esperaba para salir por correo ya no es verdad. */
export const cancelSettlementEmail = (tx: TenantDb, settlementId: string): Promise<void> => cancelPendingDelivery(tx, { types: SETTLEMENT_NOTICES, ref: settlementRef(settlementId) });
