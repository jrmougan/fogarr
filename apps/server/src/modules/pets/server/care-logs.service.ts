import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function logCare(_ctx: HouseholdContext, _input: In["careLogs"]["create"], _t: Translate): Promise<Out["careLogs"]["create"]> { throw todo(); }
export async function undoCare(_ctx: HouseholdContext, _input: In["careLogs"]["remove"], _t: Translate): Promise<Out["careLogs"]["remove"]> { throw todo(); }
