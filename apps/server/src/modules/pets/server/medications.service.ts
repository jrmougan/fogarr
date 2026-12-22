import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listMedications(_ctx: HouseholdContext, _input: In["medications"]["list"], _t: Translate): Promise<Out["medications"]["list"]> { throw todo(); }
export async function createMedication(_ctx: HouseholdContext, _input: In["medications"]["create"], _t: Translate): Promise<Out["medications"]["create"]> { throw todo(); }
export async function getMedication(_ctx: HouseholdContext, _input: In["medications"]["get"], _t: Translate): Promise<Out["medications"]["get"]> { throw todo(); }
export async function updateMedication(_ctx: HouseholdContext, _input: In["medications"]["update"], _t: Translate): Promise<Out["medications"]["update"]> { throw todo(); }
export async function removeMedication(_ctx: HouseholdContext, _input: In["medications"]["remove"], _t: Translate): Promise<Out["medications"]["remove"]> { throw todo(); }
export async function pauseMedication(_ctx: HouseholdContext, _input: In["medications"]["pause"], _t: Translate): Promise<Out["medications"]["pause"]> { throw todo(); }
export async function resumeMedication(_ctx: HouseholdContext, _input: In["medications"]["resume"], _t: Translate): Promise<Out["medications"]["resume"]> { throw todo(); }
export async function finishMedication(_ctx: HouseholdContext, _input: In["medications"]["finish"], _t: Translate): Promise<Out["medications"]["finish"]> { throw todo(); }
