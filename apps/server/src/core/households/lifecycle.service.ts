import type { HouseholdSetTypeInput, HouseholdTransferInput } from "@fogarr/core/contract";
import type { HouseholdContext } from "@/core/kernel";

/** `households.setType` (RF-NUC-26). */
export async function setHouseholdType(_ctx: HouseholdContext, _input: HouseholdSetTypeInput): Promise<void> {
  throw new Error("pendiente");
}
/** `households.transferOwnership` (RF-NUC-35). */
export async function transferOwnership(_ctx: HouseholdContext, _input: HouseholdTransferInput): Promise<void> {
  throw new Error("pendiente");
}
