// Tipos del importador de killbill (docs/spec/07-migracion-desde-killbill.md).

import type { TargetOccurrence } from "./series";

export const EXIT = {
  OK: 0,
  BLOCKERS: 1,
  VERIFICATION_FAILED: 2,
  CONFIG: 3,
  FILES_INCOMPLETE: 4,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type Severity = "blocker" | "warning";

/** Detalle de una anomalía para el informe: identificadores, fechas, recuentos. Nunca correos ni hashes. */
export type AnomalyDetail = Record<string, string | number | boolean | null>;

/** Anomalía: `B-…` detiene la importación; `A-…` solo avisa. */
export interface Anomaly {
  code: string;
  severity: Severity;
  count: number;
  /** Identificadores de origen afectados (nunca correos ni importes con nombres). */
  ids: string[];
  details?: AnomalyDetail[];
}

// ---------------------------------------------------------------------------------------
// Instantánea del origen (apartado 4). Instantes ya convertidos a `Date` (UTC); importes en
// céntimos enteros (`NaN` si el origen trae algo que no es un entero: B-AMOUNT-FORMAT).

export interface SourceUser {
  id: string;
  name: string;
  email: string | null;
  avatar: string | null;
  /** Hash bcrypt. Nunca se registra ni entra en el informe. */
  password: string | null;
  isAdmin: boolean;
  isGuest: boolean;
  upgradedAt: Date | null;
  createdAt: Date;
}

export interface SourceCouple {
  id: string;
  name: string | null;
  type: string;
  status: string;
  archivedAt: Date | null;
  expiresAt: Date | null;
  createdById: string | null;
  createdAt: Date;
}

export interface SourceMembership {
  id: string;
  groupId: string;
  userId: string;
  role: string;
  status: string;
  joinedAt: Date;
  leftAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceCategory {
  id: string;
  key: string;
  label: string;
  labelEn: string;
  emoji: string;
  icon: string;
  hex: string;
  sortOrder: number;
  isSystem: boolean;
  groupId: string | null;
  ownerId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceExpense {
  id: string;
  description: string;
  amount: number;
  date: Date;
  categoryId: string | null;
  receiptUrl: string | null;
  visibility: string;
  splitStrategy: string | null;
  notes: string | null;
  importFingerprint: string | null;
  paidById: string;
  createdById: string | null;
  ownerId: string;
  coupleId: string | null;
  settlementId: string | null;
  seriesId: string | null;
  currency: string;
  minorUnit: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceSplit {
  id: string;
  expenseId: string;
  userId: string;
  amount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceLineItem {
  id: string;
  expenseId: string;
  description: string;
  /** `DOUBLE` de MySQL leído como TEXTO (`CAST(… AS CHAR)`): nunca pasa por `float`. */
  quantity: string;
  unitPrice: number;
  lineTotal: number;
  position: number;
  assignedToId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceSettlement {
  id: string;
  date: Date;
  fromUserId: string;
  toUserId: string;
  coupleId: string;
  amount: number;
  status: string;
  method: string;
  currency: string;
  minorUnit: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceBudget {
  id: string;
  amount: number;
  periodStart: Date;
  periodEnd: Date | null;
  periodType: string;
  categoryId: string;
  coupleId: string | null;
  ownerId: string | null;
  currency: string;
  minorUnit: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceSeries {
  id: string;
  description: string;
  amount: number;
  categoryId: string | null;
  visibility: string;
  splitStrategy: string | null;
  notes: string | null;
  interval: string;
  nextRunDate: Date;
  isActive: boolean;
  coupleId: string | null;
  ownerId: string;
  paidById: string;
  templateId: string | null;
  currency: string;
  minorUnit: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceTag {
  id: string;
  name: string;
  color: string;
  coupleId: string | null;
  ownerId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceExpenseTag {
  expenseId: string;
  tagId: string;
}

export interface SourceList {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  groupId: string | null;
  ownerId: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SourceListItem {
  id: string;
  listId: string;
  name: string;
  /** Texto del número: entero hasta 20261006110001 y con decimales después. */
  quantity: string | null;
  unit: string | null;
  note: string | null;
  aisle: string | null;
  checked: boolean;
  checkedById: string | null;
  checkedAt: Date | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Saldo del libro mayor de killbill por espacio y usuario (Σ `LedgerEntry.amount` de su `Account`). */
export interface SourceLedgerBalance {
  groupId: string;
  userId: string;
  amount: number;
}

export interface SourceFingerprint {
  /** Última migración aplicada en killbill (`_prisma_migrations`). */
  lastMigration: string;
  /** Recuento por tabla. */
  counts: Record<string, number>;
  /** `MAX(updatedAt)` (o `createdAt`) por tabla, en ISO. */
  maxUpdatedAt: Record<string, string | null>;
}

export interface SourceSnapshot {
  fingerprint: SourceFingerprint;
  users: SourceUser[];
  couples: SourceCouple[];
  memberships: SourceMembership[];
  categories: SourceCategory[];
  expenses: SourceExpense[];
  splits: SourceSplit[];
  lineItems: SourceLineItem[];
  settlements: SourceSettlement[];
  budgets: SourceBudget[];
  series: SourceSeries[];
  tags: SourceTag[];
  expenseTags: SourceExpenseTag[];
  lists: SourceList[];
  listItems: SourceListItem[];
  ledgerBalances: SourceLedgerBalance[];
}

/** Fase 0: lectura del origen en una transacción de solo lectura con instantánea coherente. */
export interface ImportSource {
  read(): Promise<SourceSnapshot>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------
// Datos del destino que el control previo y el plan necesitan conocer antes de escribir.

export interface TargetFacts {
  /** `key` → `id` de las categorías de sistema sembradas en fogarr. */
  systemCategories: Map<string, string>;
  /** Correo normalizado → `id` de los usuarios que ya existen en fogarr. */
  existingEmails: Map<string, string>;
  /** `id` → lo que hace falta de cada cuenta de fogarr para saber si conserva su correo (`keepsEmail`). */
  existingAccounts: Map<string, { id: string; email: string | null; emailVerified: boolean; updatedAt: Date }>;
  /** `<householdId>|<userId>` → `id` de los miembros con cuenta que ya existen en fogarr. */
  existingMembers: Map<string, string>;
  /** `id` → hogar de las listas que ya existen en fogarr. */
  existingLists: Map<string, string>;
  /** Hogares que ya existen en fogarr. */
  existingHouseholds: Set<string>;
  /** `<householdId>|<key>` → `id` de las categorías propias que ya existen en fogarr. */
  existingCategories: Map<string, string>;
  /** ¿Hay dispositivos emparejados en la instancia? (A-DEVICES-PAIRED) */
  devicesPaired: boolean;
  /** Usuarios que existen en fogarr. */
  existingUsers: Set<string>;
  /** `<hogar>|<gasto>` pasados a un hogar compartido en fogarr (`expenses_shared_expense`). */
  movedExpenses: Set<string>;
  /** De ellos, los de una serie: su `occurrenceKey` → el gasto que se pasó. */
  movedOccurrences: Map<string, string>;
  /** Gastos de series que ya están en fogarr, también los que ha creado su trabajo. */
  occurrences: TargetOccurrence[];
  /** Gastos ya importados que hay en fogarr → su hogar, y si tienen allí algo que no puede cambiar de hogar con ellos. */
  expenseHomes: Map<string, { householdId: string; tied: boolean }>;
  /** Hogares de fogarr a la espera de borrarse (RF-NUC-28). */
  closingHouseholds: string[];
  /** Estado de una importación anterior (`core_instance_setting` `import.killbill`). */
  previousState: ImportState | null;
}

/** Campo → huella de lo importado, o la marca de que ya es de fogarr. */
export type FieldBaseline = Record<string, string>;

/** Lo que se guarda en `core_instance_setting` (`import.killbill`) al confirmar. */
export interface ImportState {
  toolVersion: number;
  importedAt: string;
  source: SourceFingerprint;
  counts: Record<string, number>;
  /** Identificadores importados por tabla de destino (para detectar filas obsoletas, A-STALE). */
  ids: Record<string, string[]>;
  /**
   * Huella, por tabla, fila y campo, de lo que la última importación dejó en lo que una persona puede
   * cambiar en fogarr (`fogarr-changes.ts`). No está en lo importado antes del 2026-12-23.
   */
  baseline?: Partial<Record<string, Record<string, FieldBaseline>>>;
  /** Etiquetas de killbill que no se crearon → la de fogarr que llevan sus gastos. Si esa se borra, no vuelven. */
  replacedTags?: Record<string, string>;
  /** Series que esperan a killbill y él ya no crea: el cambio definitivo las deja en pausa. */
  stoppedSeries?: string[];
  sealed?: boolean;
  sealedAt?: string;
}
