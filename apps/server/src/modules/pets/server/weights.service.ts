import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listWeights(_ctx: HouseholdContext, _input: In["weights"]["list"], _t: Translate): Promise<Out["weights"]["list"]> { throw todo(); }
export async function createWeight(_ctx: HouseholdContext, _input: In["weights"]["create"], _t: Translate): Promise<Out["weights"]["create"]> { throw todo(); }
export async function removeWeight(_ctx: HouseholdContext, _input: In["weights"]["remove"], _t: Translate): Promise<Out["weights"]["remove"]> { throw todo(); }
