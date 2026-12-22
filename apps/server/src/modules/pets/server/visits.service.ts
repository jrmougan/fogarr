import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listVisits(_ctx: HouseholdContext, _input: In["visits"]["list"], _t: Translate): Promise<Out["visits"]["list"]> { throw todo(); }
export async function createVisit(_ctx: HouseholdContext, _input: In["visits"]["create"], _t: Translate): Promise<Out["visits"]["create"]> { throw todo(); }
export async function getVisit(_ctx: HouseholdContext, _input: In["visits"]["get"], _t: Translate): Promise<Out["visits"]["get"]> { throw todo(); }
export async function updateVisit(_ctx: HouseholdContext, _input: In["visits"]["update"], _t: Translate): Promise<Out["visits"]["update"]> { throw todo(); }
export async function removeVisit(_ctx: HouseholdContext, _input: In["visits"]["remove"], _t: Translate): Promise<Out["visits"]["remove"]> { throw todo(); }
export async function completeVisit(_ctx: HouseholdContext, _input: In["visits"]["complete"], _t: Translate): Promise<Out["visits"]["complete"]> { throw todo(); }
export async function cancelVisit(_ctx: HouseholdContext, _input: In["visits"]["cancel"], _t: Translate): Promise<Out["visits"]["cancel"]> { throw todo(); }
