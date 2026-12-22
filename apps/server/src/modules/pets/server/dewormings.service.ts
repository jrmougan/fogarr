import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listDewormings(_ctx: HouseholdContext, _input: In["dewormings"]["list"], _t: Translate): Promise<Out["dewormings"]["list"]> { throw todo(); }
export async function createDeworming(_ctx: HouseholdContext, _input: In["dewormings"]["create"], _t: Translate): Promise<Out["dewormings"]["create"]> { throw todo(); }
export async function getDeworming(_ctx: HouseholdContext, _input: In["dewormings"]["get"], _t: Translate): Promise<Out["dewormings"]["get"]> { throw todo(); }
export async function updateDeworming(_ctx: HouseholdContext, _input: In["dewormings"]["update"], _t: Translate): Promise<Out["dewormings"]["update"]> { throw todo(); }
export async function removeDeworming(_ctx: HouseholdContext, _input: In["dewormings"]["remove"], _t: Translate): Promise<Out["dewormings"]["remove"]> { throw todo(); }
