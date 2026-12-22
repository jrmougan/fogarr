import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import type { In, Out } from "./contract-types";
const todo = () => new Error("Mascotas: pendiente");
export async function listPets(_ctx: HouseholdContext, _input: In["pets"]["list"], _t: Translate): Promise<Out["pets"]["list"]> { throw todo(); }
export async function createPet(_ctx: HouseholdContext, _input: In["pets"]["create"], _t: Translate): Promise<Out["pets"]["create"]> { throw todo(); }
export async function getPet(_ctx: HouseholdContext, _input: In["pets"]["get"], _t: Translate): Promise<Out["pets"]["get"]> { throw todo(); }
export async function updatePet(_ctx: HouseholdContext, _input: In["pets"]["update"], _t: Translate): Promise<Out["pets"]["update"]> { throw todo(); }
export async function setPetStatus(_ctx: HouseholdContext, _input: In["pets"]["setStatus"], _t: Translate): Promise<Out["pets"]["setStatus"]> { throw todo(); }
