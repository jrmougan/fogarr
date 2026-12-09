// API pública de `@/core/jobs`: trabajos en segundo plano sobre pg-boss
// (02-arquitectura-modular.md, apartado 6.11; docs/decisiones/0009-trabajos-y-copias.md).
//
// TODO(core/jobs): `forEachHousehold(moduleId, fn)` para los trabajos de hogar de los
// módulos (exige decidir el contexto de sistema). La entrega de eventos como trabajos la
// declara `@/core/events` (`eventJobs`).
export { defineJob, JobDefinitionError, resolveJobOptions, validateJobs, type ResolvedJobOptions } from "./define";
export {
  createJobRunner,
  JOBS_SCHEMA,
  type JobLogger,
  type JobQueueDb,
  type JobRunner,
  type JobRunnerOptions,
  type JobRunnerStatus,
} from "./runner";
