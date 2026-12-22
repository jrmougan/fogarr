import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listCareTasks(_ctx: HouseholdContext, _input: In["careTasks"]["list"], _t: Translate): Promise<Out["careTasks"]["list"]> { throw todo(); }
export async function createCareTask(_ctx: HouseholdContext, _input: In["careTasks"]["create"], _t: Translate): Promise<Out["careTasks"]["create"]> { throw todo(); }
export async function getCareTask(_ctx: HouseholdContext, _input: In["careTasks"]["get"], _t: Translate): Promise<Out["careTasks"]["get"]> { throw todo(); }
export async function updateCareTask(_ctx: HouseholdContext, _input: In["careTasks"]["update"], _t: Translate): Promise<Out["careTasks"]["update"]> { throw todo(); }
export async function removeCareTask(_ctx: HouseholdContext, _input: In["careTasks"]["remove"], _t: Translate): Promise<Out["careTasks"]["remove"]> { throw todo(); }
