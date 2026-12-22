import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listVaccinations(_ctx: HouseholdContext, _input: In["vaccinations"]["list"], _t: Translate): Promise<Out["vaccinations"]["list"]> { throw todo(); }
export async function createVaccination(_ctx: HouseholdContext, _input: In["vaccinations"]["create"], _t: Translate): Promise<Out["vaccinations"]["create"]> { throw todo(); }
export async function getVaccination(_ctx: HouseholdContext, _input: In["vaccinations"]["get"], _t: Translate): Promise<Out["vaccinations"]["get"]> { throw todo(); }
export async function updateVaccination(_ctx: HouseholdContext, _input: In["vaccinations"]["update"], _t: Translate): Promise<Out["vaccinations"]["update"]> { throw todo(); }
export async function removeVaccination(_ctx: HouseholdContext, _input: In["vaccinations"]["remove"], _t: Translate): Promise<Out["vaccinations"]["remove"]> { throw todo(); }
