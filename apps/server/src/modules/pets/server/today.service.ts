import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function getToday(_ctx: HouseholdContext, _input: In["today"]["get"], _t: Translate): Promise<Out["today"]["get"]> { throw todo(); }
