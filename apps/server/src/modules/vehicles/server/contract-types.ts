import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { vehiclesContract } from "@fogarr/module-vehicles/contract";

/** Entradas y salidas de cada procedimiento: `In["refuels"]["create"]`. */
export type In = InferContractRouterInputs<typeof vehiclesContract>;
export type Out = InferContractRouterOutputs<typeof vehiclesContract>;
