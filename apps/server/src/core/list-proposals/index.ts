// API pública de `@/core/list-proposals`: propuestas de los módulos a una lista
// (docs/arquitectura/02-arquitectura-modular.md, apartado 6.15; RF-NUC-170 y RF-NUC-171).
//
// Un módulo propone con `propose` (o `proposeFrom`, desde un trabajo) en la transacción de su
// escritura y retira con `withdraw`; los clientes ven, confirman y descartan con las rutas
// `listProposals.*`. El módulo con `providers.listTarget` (Listas) añade el elemento y replica las
// pendientes con `loadProposalsForSync` y `proposalsSnapshotPage`.
export { configureListProposals, type ListProposalsConfig } from "./config";
export {
  acceptProposal,
  dismissProposal,
  listProposals,
  loadProposalsForSync,
  lockListTargets,
  propose,
  proposeFrom,
  proposalsSnapshotPage,
  withdraw,
  type ProposalOrigin,
  type ProposeAccept,
  type ProposeInput,
  type ProposeResult,
} from "./list-proposals.service";
