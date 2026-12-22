import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function getPetCosts(_ctx: HouseholdContext, _input: In["pets"]["costs"], _t: Translate): Promise<Out["pets"]["costs"]> { throw todo(); }
