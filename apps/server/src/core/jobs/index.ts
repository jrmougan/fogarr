// API pública de `@/core/jobs`: trabajos en segundo plano sobre pg-boss
// (02-arquitectura-modular.md, apartado 6.11; docs/decisiones/0009-trabajos-y-copias.md).
//
// `forEachHousehold` es lo que usan los trabajos de hogar de los módulos
// (docs/decisiones/0012-trabajos-de-hogar.md). La entrega de eventos como trabajos la
// declara `@/core/events` (`eventJobs`).
export { defineJob, JobDefinitionError, resolveJobOptions, validateJobs, type ResolvedJobOptions } from "./define";
export {
  configureHouseholdJobs,
  forEachCoreHousehold,
  forEachHousehold,
  type ForEachHouseholdOptions,
  type ForEachHouseholdResult,
  type HouseholdJobScope,
} from "./households";
export {
  createJobRunner,
  JOBS_SCHEMA,
  type JobLogger,
  type JobQueueDb,
  type JobRunner,
  type JobRunnerOptions,
  type JobRunnerStatus,
} from "./runner";
