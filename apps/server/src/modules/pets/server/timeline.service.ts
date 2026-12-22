import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listTimeline(_ctx: HouseholdContext, _input: In["pets"]["timeline"], _t: Translate): Promise<Out["pets"]["timeline"]> { throw todo(); }
