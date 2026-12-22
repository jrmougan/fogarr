import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function locateEntity(_ctx: HouseholdContext, _input: In["entities"]["locate"], _t: Translate): Promise<Out["entities"]["locate"]> { throw todo(); }
