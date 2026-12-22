import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listCarePlanTemplates(_ctx: HouseholdContext, _input: In["carePlanTemplates"]["list"], _t: Translate): Promise<Out["carePlanTemplates"]["list"]> { throw todo(); }
export async function listCarePlans(_ctx: HouseholdContext, _input: In["carePlans"]["list"], _t: Translate): Promise<Out["carePlans"]["list"]> { throw todo(); }
export async function createCarePlan(_ctx: HouseholdContext, _input: In["carePlans"]["create"], _t: Translate): Promise<Out["carePlans"]["create"]> { throw todo(); }
export async function getCarePlan(_ctx: HouseholdContext, _input: In["carePlans"]["get"], _t: Translate): Promise<Out["carePlans"]["get"]> { throw todo(); }
export async function updateCarePlan(_ctx: HouseholdContext, _input: In["carePlans"]["update"], _t: Translate): Promise<Out["carePlans"]["update"]> { throw todo(); }
export async function removeCarePlan(_ctx: HouseholdContext, _input: In["carePlans"]["remove"], _t: Translate): Promise<Out["carePlans"]["remove"]> { throw todo(); }
