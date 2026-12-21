import type { InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { PageQuery } from "@fogarr/core/contract";
import { sumInt } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { canReadCosts, contactRefs } from "./common";
import { contractsOfContact } from "./contract-records";
import { notFound } from "./errors";
import { historyPage } from "./history";

type Out = InferContractRouterOutputs<typeof maintenanceContract>["contacts"];

/** Pagado a un contacto: sus trabajos y, si se pueden ver los contratos, los recibos de los suyos (RF-MAN-44 d). */
async function paidTo(ctx: HouseholdContext, contactId: string): Promise<number | null> {
  if (!canReadCosts(ctx)) return null;
  const works = await ctx.db.selectFrom("maintenance_intervention").select((eb) => sumInt(eb, "costCents").as("total")).where("contactId", "=", contactId).executeTakeFirstOrThrow();
  if (!ctx.can("maintenance.contract.read")) return works.total;
  const bills = await ctx.db
    .selectFrom("maintenance_contract_bill")
    .select((eb) => sumInt(eb, "amountCents").as("total"))
    .where("contractId", "in", (eb) => eb.selectFrom("maintenance_contract").select("id").where("contactId", "=", contactId))
    .executeTakeFirstOrThrow();
  return works.total + bills.total;
}

/** Historial con un contacto de la agenda (RF-MAN-44): trabajos e incidencias por páginas, sus contratos y lo pagado. */
export async function getContactHistory(ctx: HouseholdContext, input: PageQuery & { contactId: string }, _t: Translate): Promise<Out["history"]> {
  requirePermission(ctx, "maintenance.intervention.read");
  const { contactId } = input;
  const contact = (await contactRefs(ctx, [contactId]))(contactId);
  if (!contact) throw notFound("Contacto");
  const [page, contracts, totalPaidCents] = await Promise.all([
    historyPage(ctx, { contactId }, input),
    ctx.can("maintenance.contract.read") ? contractsOfContact(ctx, contactId) : [],
    paidTo(ctx, contactId),
  ]);
  return { contact, ...page, contracts, totalPaidCents, currency: ctx.household.currency };
}
