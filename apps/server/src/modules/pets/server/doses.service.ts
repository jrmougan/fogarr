import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listDoses(_ctx: HouseholdContext, _input: In["medicationDoses"]["list"], _t: Translate): Promise<Out["medicationDoses"]["list"]> { throw todo(); }
export async function logDose(_ctx: HouseholdContext, _input: In["medicationDoses"]["create"], _t: Translate): Promise<Out["medicationDoses"]["create"]> { throw todo(); }
export async function undoDose(_ctx: HouseholdContext, _input: In["medicationDoses"]["remove"], _t: Translate): Promise<Out["medicationDoses"]["remove"]> { throw todo(); }
