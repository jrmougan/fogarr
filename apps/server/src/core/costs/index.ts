// API pública de `@/core/costs`: costes de los módulos y su «gasto asociado»
// (docs/arquitectura/02-arquitectura-modular.md, apartado 6.8; RF-NUC-125 a RF-NUC-129 y RF-NUC-174).
export {
  allocateCost,
  allocationsOf,
  deallocateCost,
  listCostTargets,
  similarCosts,
  removeAllocationsFor,
  sumAllocatedCosts,
} from "./allocations.service";
export { configureCosts, type CostsConfig } from "./config";
export { followCostUpdated, syncCostCopies, syncCostCopiesJob } from "./copies";
export {
  getCostFor,
  linkCosts,
  listCosts,
  listCostsBySubject,
  countExpenseDocuments,
  lockCostSource,
  recordCost,
  removeCost,
  sumCostsBySubject,
  syncFromProvider,
  updateCost,
  type CostPatch,
  type CostRange,
  type ProviderChange,
  type RecordCostInput,
} from "./costs.service";
