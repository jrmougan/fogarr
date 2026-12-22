import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { petsContract } from "@fogarr/module-pets/contract";

/** Entradas y salidas de cada procedimiento: `In["visits"]["create"]`. */
export type In = InferContractRouterInputs<typeof petsContract>;
export type Out = InferContractRouterOutputs<typeof petsContract>;
