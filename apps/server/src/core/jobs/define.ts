import { isCronExpression } from "@/core/config";
import type { JobDef } from "@/core/kernel";

/** `<ownerId>.<nombre>[.<más>]`: `core.attachments.purge`, `expenses.recurring.materialize`. */
const JOB_NAME_PATTERN = /^[a-z][a-z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/;

export class JobDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobDefinitionError";
  }
}

/**
 * Declara un trabajo (02-arquitectura-modular.md, apartado 6.11). No ejecuta nada: valida la
 * forma y devuelve la definición. Los del núcleo los reúne `src/bootstrap.ts`; los de un
 * módulo van en `jobs` de su manifiesto de servidor.
 */
export function defineJob(def: JobDef): JobDef {
  if (!JOB_NAME_PATTERN.test(def.name)) {
    throw new JobDefinitionError(`Nombre de trabajo no válido: «${def.name}» (se espera <propietario>.<nombre>)`);
  }
  if (def.cron !== undefined && !isCronExpression(def.cron)) {
    throw new JobDefinitionError(`${def.name}: expresión cron no válida (cinco campos): «${def.cron}»`);
  }
  for (const [field, min] of [["retryLimit", 0], ["retryDelaySeconds", 0], ["expireInSeconds", 1]] as const) {
    const value = def[field];
    if (value !== undefined && (!Number.isInteger(value) || value < min)) {
      throw new JobDefinitionError(`${def.name}: ${field} debe ser un entero ≥ ${min}`);
    }
  }
  return def;
}

export interface ResolvedJobOptions {
  retryLimit: number;
  retryDelaySeconds: number;
  expireInSeconds: number;
  exclusive: boolean;
  catchUp: boolean;
}

/** Valores por defecto de una definición. */
export function resolveJobOptions(def: JobDef): ResolvedJobOptions {
  return {
    retryLimit: def.retryLimit ?? 3,
    retryDelaySeconds: def.retryDelaySeconds ?? 30,
    expireInSeconds: def.expireInSeconds ?? 900,
    exclusive: def.exclusive ?? def.cron !== undefined,
    catchUp: def.catchUp ?? false,
  };
}

/** Valida el conjunto: cada definición por separado y sin nombres repetidos. */
export function validateJobs(jobs: readonly JobDef[]): readonly JobDef[] {
  const seen = new Set<string>();
  for (const job of jobs) {
    defineJob(job);
    if (seen.has(job.name)) throw new JobDefinitionError(`Trabajo declarado dos veces: ${job.name}`);
    seen.add(job.name);
  }
  return jobs;
}
