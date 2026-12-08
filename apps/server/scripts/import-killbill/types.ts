// Tipos del importador de killbill (docs/spec/07-migracion-desde-killbill.md).

export const EXIT = {
  OK: 0,
  BLOCKERS: 1,
  VERIFICATION_FAILED: 2,
  CONFIG: 3,
  FILES_INCOMPLETE: 4,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type Severity = "blocker" | "warning";

/** Anomalía del control previo: `B-…` detiene la importación; `A-…` solo avisa. */
export interface Anomaly {
  code: string;
  severity: Severity;
  count: number;
  /** Identificadores de origen afectados (nunca correos ni importes). */
  ids: string[];
}

// ---- Instantánea del origen. Solo los campos que usa lo ya implementado.
// TODO(import): completar con el mapa campo a campo del apartado 4 de la especificación.

export interface SourceExpense {
  id: string;
  /** Importe en unidades menores (céntimos), como en killbill. */
  amount: number;
  currency: string;
  minorUnit: number;
  coupleId: string | null;
  paidById: string;
}

export interface SourceSplit {
  id: string;
  expenseId: string;
  userId: string;
  amount: number;
}

export interface SourceSnapshot {
  /** Última migración aplicada en killbill (`_prisma_migrations`). */
  lastMigration: string;
  /** Recuento por tabla de origen, para la huella y el informe. */
  counts: Record<string, number>;
  userIds: string[];
  expenses: SourceExpense[];
  splits: SourceSplit[];
}

/** Fase 0: lectura del origen en una transacción de solo lectura con instantánea coherente. */
export interface ImportSource {
  read(options: { onlyHouseholds: string[] | null }): Promise<SourceSnapshot>;
  close(): Promise<void>;
}

/** Filas de destino construidas en memoria (fase 2). TODO(import): una lista por tabla. */
export interface ImportPlan {
  /** Filas previstas por tabla de destino. */
  rows: Record<string, number>;
}

export interface LoadResult {
  created: Record<string, number>;
  updated: Record<string, number>;
}

export interface VerificationResult {
  ok: boolean;
  /** Comprobaciones V-1 a V-6 del apartado 8.6. */
  checks: Array<{ code: string; ok: boolean; detail?: string }>;
}

/**
 * Destino de la importación. `withTransaction` abre UNA transacción PostgreSQL y la
 * revierte si `work` devuelve `commit: false` (modo simulación o verificación fallida).
 */
export interface ImportTarget {
  isSealed(): Promise<boolean>;
  withTransaction<T>(work: (tx: ImportTransaction) => Promise<{ commit: boolean; value: T }>): Promise<T>;
  seal(): Promise<void>;
}

export interface ImportTransaction {
  load(plan: ImportPlan): Promise<LoadResult>;
  verify(snapshot: SourceSnapshot, plan: ImportPlan): Promise<VerificationResult>;
  recordState(state: Record<string, unknown>): Promise<void>;
}

export interface ImportReport {
  tool: { name: "import-killbill"; version: number };
  mode: "dry-run" | "import" | "finalize";
  startedAt: string;
  durationMs: number;
  timezone: string;
  source: { lastMigration: string; counts: Record<string, number> } | null;
  anomalies: Anomaly[];
  plan: ImportPlan | null;
  load: LoadResult | null;
  verification: VerificationResult | null;
  committed: boolean;
  /** Fases que este esqueleto todavía no implementa. */
  pending: string[];
  exitCode: ExitCode;
}
