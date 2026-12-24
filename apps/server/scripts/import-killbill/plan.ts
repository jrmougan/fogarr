// Fase 2: plan en memoria (apartado 4). Construye TODAS las filas de destino a partir de la
// instantánea, sin tocar la base de datos, y anota los avisos de cada decisión. Funciones
// puras: mismo origen y mismas opciones → mismo plan (identificadores deterministas, 3.1).
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { sumCents } from "@fogarr/core/lib/money";
import { CATEGORY_COLORS, CATEGORY_ICONS, cleanTagName, normalizeTagName, searchText } from "@fogarr/module-expenses/domain/categories";
import { expenseDedupeKey, expenseLedgerEntries } from "@fogarr/module-expenses/domain/ledger";
import { settlementDedupeKey, settlementLedgerEntries } from "@fogarr/module-expenses/domain/settlements";
import { recalculateExpenseSplit, type ItemizedLine } from "@fogarr/module-expenses/domain/receipt";
import { canonicalMemberOrder, SplitError, splitEqually } from "@fogarr/module-expenses/domain/splits";
import type { ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import type { ExpenseSplitStrategy } from "@fogarr/module-expenses/domain/types";
import { AnomalyLog } from "./anomalies";
import { anchorOf } from "./series";
import { FORMER_MEMBER, NO_EXCLUSIONS, occurrenceKey, type Exclusions } from "./exclusions";
import { receiptAttachmentId, receiptFileName } from "./files";
import { killbillOrder, sourceFormulaBalances, sourceLedgerBalances } from "./balances";
import { isSystemCategory } from "./preflight";
import { normalizeEmail } from "./preflight";
import type { Anomaly, SourceExpense, SourceMembership, SourceSnapshot, SourceSplit, TargetFacts } from "./types";
import { civilDate, cutChars, decimalToScale3, isPositiveScale3, stripNul } from "./values";

/** Fila de destino: columnas tal como se escriben (instantes `Date`, fechas civiles "YYYY-MM-DD"). */
export type Row = Record<string, unknown> & { id: string };

/** Orden de carga de la fase 3 (las tablas del libro mayor van aparte, al final). */
export const LOAD_ORDER = [
  "core_user",
  "core_account",
  "core_household",
  "core_member",
  "expenses_category",
  "expenses_tag",
  "expenses_recurring_series",
  "expenses_recurring_split",
  "expenses_expense",
  "expenses_split",
  "expenses_receipt_line_item",
  "expenses_receipt_line_assignee",
  "expenses_expense_tag",
  "expenses_import_tombstone",
  "expenses_settlement",
  "expenses_budget",
  "lists_list",
  "lists_item",
] as const;
export type PlannedTable = (typeof LOAD_ORDER)[number];

/** Hijas que se sustituyen enteras cuando su padre se reimporta (para que Σ partes = importe). */
export const CHILD_TABLES = {
  expenses_split: { parent: "expenseId", parentTable: "expenses_expense" },
  expenses_receipt_line_item: { parent: "expenseId", parentTable: "expenses_expense" },
  expenses_receipt_line_assignee: { parent: "lineItemId", parentTable: "expenses_receipt_line_item" },
  expenses_expense_tag: { parent: "expenseId", parentTable: "expenses_expense" },
  expenses_recurring_split: { parent: "seriesId", parentTable: "expenses_recurring_series" },
} as const satisfies Partial<Record<PlannedTable, { parent: string; parentTable: PlannedTable }>>;

/** Traducción de las claves de pasillo de killbill (03-listas.md, apartado 4.6). */
export const KILLBILL_AISLES: Readonly<Record<string, string>> = {
  fruta_verdura: "produce",
  lacteos: "dairy_eggs",
  carne_pescado: "meat_fish",
  panaderia: "bakery",
  congelados: "frozen",
  despensa: "pantry",
  bebidas: "beverages",
  drogueria: "household_hygiene",
  otros: "other",
};

/** Contabilidad de V-3 por tabla de origen: filas leídas, migradas y omitidas con motivo. */
export interface SourceCount {
  source: number;
  migrated: number;
  omitted: Record<string, number>;
}

export interface PlannedLedger {
  /** Una por miembro con entradas. `id` determinista; la carga reutiliza la que ya exista para ese miembro. */
  accounts: Array<{ id: string; householdId: string; memberId: string }>;
  transactions: Array<{
    id: string;
    householdId: string;
    kind: "EXPENSE" | "SETTLEMENT";
    dedupeKey: string;
    amountCents: number;
    postedDate: PlainDate;
    expenseId: string | null;
    settlementId: string | null;
    entries: Array<{ memberId: string; amountCents: number }>;
  }>;
}

/** Serie que ya está en fogarr y cuyo gasto plantilla se pasó allí a un hogar compartido. */
export interface MovedSeries {
  id: string;
  unit: ExpenseRecurringUnit;
  nextRunDate: PlainDate;
  isActive: boolean;
}

export interface ImportPlan {
  tables: Record<PlannedTable, Row[]>;
  /** Módulos por defecto de cada hogar (se insertan sin pisar los existentes). */
  modules: Array<{ householdId: string; moduleId: string }>;
  ledger: PlannedLedger;
  /** Todos los hogares migrados y sus tipos. */
  households: Map<string, string>;
  /** Saldos de referencia del origen por hogar y miembro (V-1). */
  reference: {
    formula: Map<string, Map<string, number>>;
    ledger: Map<string, Map<string, number>>;
  };
  /** Miembros (no sintéticos) de cada hogar compartido en el orden de killbill (V-5). */
  killbillMemberOrder: Map<string, string[]>;
  sourceCounts: Record<string, SourceCount>;
  /** Filas creadas por la herramienta, por tipo (V-3, justificadas una a una en el informe). */
  created: Record<string, number>;
  anomalies: Anomaly[];
  info: PlanInfo;
  /** Lo que no se importa porque se borró, se cerró o se trasladó en fogarr. */
  exclude: Exclusions;
  /** Fichas de quien borró su cuenta en fogarr: las que ya existen no se tocan. */
  formerMembers: Set<string>;
  movedSeries: MovedSeries[];
  /** Series cuyos gastos sigue creando killbill. */
  liveSeries: Set<string>;
  /** Solo algunos hogares (`--only-households`): lo que falta no es que ya no esté. */
  partial: boolean;
  /** Ids que `exclude` deja fuera, por tabla: siguen en killbill, así que no son A-STALE. */
  skipped: Record<string, Set<string>>;
  /** De ellos, los de un hogar o una cuenta borrados: el estado de la importación deja de guardarlos. */
  forget: Record<string, Set<string>>;
}

export interface PlanInfo {
  strategyNullCount: number;
  categoryNullCount: number;
  settlementIdCount: number;
  labelEnDiffers: number;
  lineSumDiffers: number;
  linesWithAssignee: number;
  /** Histograma de horas UTC de `Expense.date` (R-06). */
  expenseHourHistogram: Record<string, number>;
  indefiniteBudgets: Array<{ id: string; householdId: string; categoryId: string; validFrom: string; amountCents: number }>;
  homeHouseholds: string[];
  usersWithPassword: number;
  usersWithoutPassword: number;
  guests: number;
  /** `attachmentId`: identificador determinista del adjunto (3.1); `null` si la URL no es válida (A-RECEIPT-URL). */
  receipts: Array<{ expenseId: string; householdId: string; receiptUrl: string; attachmentId: string | null; createdAt: string; uploadedByMemberId: string | null }>;
}

export interface PlanOptions {
  timezone: string;
  now: Date;
  /** Subconjunto de hogares de destino (ensayos). `null` = todos. */
  onlyHouseholds: readonly string[] | null;
  /** Módulos por defecto de un tipo de hogar (`defaultEnabled[type]` de los descriptores). */
  modulesFor(type: string): readonly string[];
  exclude?: Exclusions;
}

const personalId = (userId: string) => `p_${userId}`;
const personalMemberId = (userId: string) => `pm_${userId}`;
const DEFAULT_NAMES: Record<string, string> = { COUPLE: "Mi hogar", GROUP: "Mi grupo", EPHEMERAL: "Mi viaje" };

function counter(): SourceCount {
  return { source: 0, migrated: 0, omitted: {} };
}

/** Construye el plan. Supone que el control previo no encontró bloqueantes. */
export function buildPlan(snapshot: SourceSnapshot, facts: TargetFacts, options: PlanOptions): ImportPlan {
  const plan = planRows(snapshot, facts, options);
  const { users, deletedHouseholds, closingHouseholds, movedExpenses } = plan.exclude;
  // Los hogares huérfanos solo existen si hay cuentas borradas.
  if (users.size + deletedHouseholds.size + closingHouseholds.size + movedExpenses.size === 0) return plan;
  // Qué se queda fuera, por diferencia con el plan que lo incluiría todo.
  const whole = planRows(snapshot, facts, { ...options, exclude: NO_EXCLUSIONS });
  for (const table of LOAD_ORDER) {
    const kept = new Set(plan.tables[table].map((row) => row.id));
    const out = whole.tables[table].filter((row) => !kept.has(row.id));
    plan.skipped[table] = new Set(out.map((row) => row.id));
    // De una cuenta o un hogar borrados se recuerda su id, y nada más.
    if (table !== "core_user" && table !== "core_household") plan.forget[table] = new Set(out.filter((row) => (table === "core_account" ? users.has(String(row["userId"])) : deletedHouseholds.has(String(row["householdId"])))).map((row) => row.id));
  }
  return plan;
}

function planRows(snapshot: SourceSnapshot, facts: TargetFacts, options: PlanOptions): ImportPlan {
  const exclude = options.exclude ?? NO_EXCLUSIONS;
  const log = new AnomalyLog();
  const tz = options.timezone;
  const subset = options.onlyHouseholds ? new Set(options.onlyHouseholds) : null;
  const tables = Object.fromEntries(LOAD_ORDER.map((table) => [table, [] as Row[]])) as Record<PlannedTable, Row[]>;
  const counts: Record<string, SourceCount> = {};
  const count = (table: string) => (counts[table] ??= counter());
  const omit = (table: string, reason: string) => {
    const entry = count(table);
    entry.omitted[reason] = (entry.omitted[reason] ?? 0) + 1;
  };
  const migrated = (table: string) => void (count(table).migrated += 1);
  const created: Record<string, number> = {};
  const made = (kind: string, n = 1) => void (created[kind] = (created[kind] ?? 0) + n);
  const info: PlanInfo = {
    strategyNullCount: 0,
    categoryNullCount: 0,
    settlementIdCount: 0,
    labelEnDiffers: 0,
    lineSumDiffers: 0,
    linesWithAssignee: 0,
    expenseHourHistogram: {},
    indefiniteBudgets: [],
    homeHouseholds: [],
    usersWithPassword: 0,
    usersWithoutPassword: 0,
    guests: 0,
    receipts: [],
  };

  /** Texto del origen: sin NUL (A-NUL) y recortado a `max` (A-TRUNCATED). */
  const text = (value: string, max: number | null, id: string, field: string): string => {
    const clean = stripNul(value);
    if (clean.changed) log.add("A-NUL", id, { field });
    if (max === null) return clean.value;
    const cut = cutChars(clean.value, max);
    if (cut.cut) log.add("A-TRUNCATED", `${id}:${field}`, { id, field, max });
    return cut.value;
  };
  const optText = (value: string | null, max: number | null, id: string, field: string) => (value === null ? null : text(value, max, id, field));

  for (const [table, rows] of Object.entries({
    User: snapshot.users,
    Couple: snapshot.couples,
    Membership: snapshot.memberships,
    Category: snapshot.categories,
    Tag: snapshot.tags,
    Expense: snapshot.expenses,
    Split: snapshot.splits,
    ReceiptLineItem: snapshot.lineItems,
    ExpenseTag: snapshot.expenseTags,
    Settlement: snapshot.settlements,
    Budget: snapshot.budgets,
    RecurringSeries: snapshot.series,
    ShoppingList: snapshot.lists,
    ShoppingListItem: snapshot.listItems,
  })) {
    count(table).source = rows.length;
  }

  const users = new Map(snapshot.users.map((user) => [user.id, user]));
  const userOf = (userId: string) => {
    const user = users.get(userId);
    if (!user) throw new Error(`usuario inexistente en el origen: ${userId}`);
    return user;
  };

  // ------------------------------------------------------------------ 4.1 Hogares
  const households = new Map<string, string>();
  const included = (householdId: string) => (subset === null || subset.has(householdId)) && !exclude.deletedHouseholds.has(householdId) && !exclude.closingHouseholds.has(householdId) && !exclude.orphanHouseholds.has(householdId);
  /** Por qué no se migra lo de un hogar que no está en el plan. */
  const why = (householdId: string, otherwise = "hogar no migrado") =>
    exclude.deletedHouseholds.has(householdId) ? "hogar borrado en fogarr" : exclude.orphanHouseholds.has(householdId) ? "solo queda gente que borró su cuenta en fogarr" : exclude.closingHouseholds.has(householdId) ? "hogar a la espera de borrarse en fogarr" : subset ? "--only-households" : otherwise;
  for (const id of exclude.users) log.add("A-ACCOUNT-DELETED", id);
  const source = new Set([...snapshot.couples.map((couple) => couple.id), ...snapshot.users.map((user) => personalId(user.id))]);
  for (const id of exclude.deletedHouseholds) if (subset === null || subset.has(id)) log.add("A-HOUSEHOLD-DELETED", id);
  for (const id of exclude.closingHouseholds) if (source.has(id) && (subset === null || subset.has(id))) log.add("A-HOUSEHOLD-REMOVAL", id);
  for (const id of exclude.orphanHouseholds) if (subset === null || subset.has(id)) log.add("A-HOUSEHOLD-ORPHAN", id);
  const formerMembers = new Set<string>();
  const couples = new Map(snapshot.couples.map((couple) => [couple.id, couple]));
  const householdRows = new Map<string, Row>();

  for (const couple of snapshot.couples) {
    if (couple.type === "INDIVIDUAL") continue;
    if (!included(couple.id)) {
      omit("Couple", why(couple.id));
      continue;
    }
    const ephemeral = couple.type === "EPHEMERAL";
    const type = couple.type === "COUPLE" ? "HOME" : "GROUP";
    const row: Row = {
      id: couple.id,
      name: couple.name === null || couple.name.trim() === "" ? (DEFAULT_NAMES[couple.type] ?? "Mi hogar") : text(couple.name, null, couple.id, "name"),
      type,
      status: ephemeral ? "ARCHIVED" : couple.status,
      timezone: tz,
      currency: "EUR",
      locale: "es",
      icon: null,
      expiresAt: null,
      archivedAt: ephemeral ? (couple.archivedAt ?? options.now) : couple.archivedAt,
      createdByUserId: couple.createdById !== null && exclude.users.has(couple.createdById) ? null : couple.createdById,
      createdAt: couple.createdAt,
      updatedAt: couple.createdAt,
    };
    if (ephemeral) {
      log.add("A-EPHEMERAL-ARCHIVED", couple.id, { household: couple.id, sourceStatus: couple.status, expiresAt: couple.expiresAt?.toISOString() ?? null });
    } else if (couple.expiresAt !== null) {
      // `expiresAt` solo cabe en EPHEMERAL (CHECK de destino): se anota y se descarta.
      log.add("A-EPHEMERAL-ARCHIVED", couple.id, { household: couple.id, sourceStatus: couple.status, expiresAt: couple.expiresAt.toISOString(), note: "expiresAt fuera de EPHEMERAL" });
    }
    if (type === "HOME") info.homeHouseholds.push(couple.id);
    households.set(couple.id, type);
    householdRows.set(couple.id, row);
    migrated("Couple");
  }

  for (const user of snapshot.users) {
    if (user.isGuest) continue;
    const id = personalId(user.id);
    if (!included(id)) continue;
    households.set(id, "PERSONAL");
    householdRows.set(id, {
      id,
      name: "Personal",
      type: "PERSONAL",
      status: "ACTIVE",
      timezone: tz,
      currency: "EUR",
      locale: "es",
      icon: null,
      expiresAt: null,
      archivedAt: null,
      createdByUserId: user.id,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
    made("hogar personal");
  }

  // ------------------------------------------------------------------ 4.3 Miembros
  const memberRows = new Map<string, Row>();
  const memberIndex = new Map<string, string>();
  const killbillMemberOrder = new Map<string, string[]>();
  const activeOrder = new Map<string, string[]>();
  const memberUser = new Map<string, string>();
  /** Clave de orden de killbill de cada miembro: (joinedAt original, userId). */
  const sortKey = new Map<string, { joinedAt: number; userId: string }>();
  const membershipsByCouple = new Map<string, SourceMembership[]>();
  for (const membership of snapshot.memberships) {
    const list = membershipsByCouple.get(membership.groupId) ?? [];
    list.push(membership);
    membershipsByCouple.set(membership.groupId, list);
  }
  const avatarOf = (userId: string, memberId: string): string | null => {
    const avatar = userOf(userId).avatar;
    if (avatar === null || avatar.trim() === "") return null;
    // Un avatar de imagen (`/uploads/…` o una URL) no se migra en esta versión.
    if (avatar.startsWith("/") || avatar.startsWith("http")) {
      log.add("A-AVATAR-IMAGE", memberId, { user: userId });
      return null;
    }
    return text(avatar, 32, memberId, "avatar");
  };

  for (const [coupleId, list] of membershipsByCouple) {
    if (!households.has(coupleId)) {
      const reason = couples.has(coupleId) && !included(coupleId) ? why(coupleId) : "espacio no migrado";
      for (let index = 0; index < list.length; index += 1) omit("Membership", reason);
      continue;
    }
    const ordered = killbillOrder(list);
    let previous: number | null = null;
    const ids: string[] = [];
    for (const membership of ordered) {
      let joinedAt = membership.joinedAt.getTime();
      if (previous !== null && joinedAt <= previous) {
        const adjusted = previous + 1;
        log.add("A-JOINEDAT-TIE", membership.id, { household: coupleId, member: membership.id, addedMs: adjusted - joinedAt });
        joinedAt = adjusted;
      }
      previous = joinedAt;
      let role = membership.role;
      if (role === "GUEST") {
        role = "LIMITED";
        log.add("A-GUEST-ROLE", membership.id, { household: coupleId });
      }
      // Quien borró su cuenta no vuelve: su ficha, si ya existe, no se toca (`formerMembers`); si es de un
      // hogar nuevo, nace de baja, sin cuenta y sin nombre, solo para que cuadren sus gastos.
      const former = exclude.users.has(membership.userId);
      if (former) formerMembers.add(membership.id);
      memberRows.set(membership.id, {
        id: membership.id,
        householdId: coupleId,
        userId: former ? null : membership.userId,
        displayName: former ? FORMER_MEMBER : text(userOf(membership.userId).name, null, membership.id, "displayName"),
        avatar: former ? null : avatarOf(membership.userId, membership.id),
        color: null,
        role,
        status: former && membership.status === "ACTIVE" ? "LEFT" : membership.status,
        preferences: null,
        joinedAt: new Date(joinedAt),
        leftAt: former && membership.status === "ACTIVE" ? options.now : membership.leftAt,
        guestTokenHash: null,
        createdAt: membership.createdAt,
        updatedAt: membership.updatedAt,
      });
      memberIndex.set(`${coupleId}|${membership.userId}`, membership.id);
      memberUser.set(membership.id, membership.userId);
      sortKey.set(membership.id, { joinedAt: membership.joinedAt.getTime(), userId: membership.userId });
      ids.push(membership.id);
      migrated("Membership");
    }
    killbillMemberOrder.set(coupleId, ids);
    // Los activos de killbill, también quien borró su cuenta en fogarr: son quienes allí se reparten los gastos.
    const active = ordered.filter((membership) => membership.status === "ACTIVE").map((membership) => membership.id);
    activeOrder.set(coupleId, active);
    if (active.length === 0) {
      log.add("A-EMPTY-SPACE", coupleId, { household: coupleId });
    } else if (!active.some((id) => memberRows.get(id)?.["role"] === "OWNER")) {
      // Si le toca a quien borró su cuenta en fogarr, lo decide la carga, que ve quién es propietario allí
      // (`keepOwners`): ascender aquí a otra persona podría darle un papel que en fogarr nadie le dio.
      const oldest = active[0] as string;
      if (!formerMembers.has(oldest)) {
        const row = memberRows.get(oldest) as Row;
        log.add("A-OWNER-PROMOTED", oldest, { household: coupleId, member: oldest, previousRole: String(row["role"]) });
        row["role"] = "OWNER";
      }
    }
  }
  for (const coupleId of households.keys()) {
    if (households.get(coupleId) !== "PERSONAL" && !membershipsByCouple.has(coupleId)) {
      log.add("A-EMPTY-SPACE", coupleId, { household: coupleId });
      killbillMemberOrder.set(coupleId, []);
      activeOrder.set(coupleId, []);
    }
  }
  for (const user of snapshot.users) {
    const householdId = personalId(user.id);
    if (!households.has(householdId)) continue;
    const id = personalMemberId(user.id);
    memberRows.set(id, {
      id,
      householdId,
      userId: user.id,
      displayName: text(user.name, null, id, "displayName"),
      avatar: avatarOf(user.id, id),
      color: null,
      role: "OWNER",
      status: "ACTIVE",
      preferences: null,
      joinedAt: user.createdAt,
      leftAt: null,
      guestTokenHash: null,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
    memberIndex.set(`${householdId}|${user.id}`, id);
    memberUser.set(id, user.id);
    activeOrder.set(householdId, [id]);
    made("miembro de hogar personal");
  }

  /** Miembros sintéticos (3.2, caso 3): se emiten al final con el `joinedAt` más antiguo que los referencia. */
  const synthetic = new Map<string, { householdId: string; userId: string; joinedAt: Date }>();
  /** `memberOf` de 3.2: pertenencia → personal → sintético `REMOVED`. Lanza si el usuario no existe. */
  const memberOf = (householdId: string, userId: string, at: Date): string => {
    const known = memberIndex.get(`${householdId}|${userId}`);
    if (known) return known;
    userOf(userId);
    const id = `mx_${householdId}_${userId}`;
    const existing = synthetic.get(id);
    if (existing) {
      if (at < existing.joinedAt) existing.joinedAt = at;
    } else {
      synthetic.set(id, { householdId, userId, joinedAt: at });
      log.add("A-MEMBER-SYNTH", id, { household: householdId, user: userId });
    }
    return id;
  };
  /** Columnas de autoría o asignación (borrado `SetNull`): sin pertenencia, `null`. */
  const authorOf = (householdId: string, userId: string | null): string | null => (userId ? (memberIndex.get(`${householdId}|${userId}`) ?? null) : null);

  // ------------------------------------------------------------------ 3.3 Ámbito
  /**
   * Hogar de destino de una fila con el par «grupo XOR personal». `null` si no tiene (huérfana)
   * o si su hogar no se migra (subconjunto). Anota A-XOR-BOTH.
   */
  const scopeOf = (groupId: string | null, ownerId: string | null, rowId: string): string | null => {
    if (groupId !== null) {
      if (ownerId !== null) log.add("A-XOR-BOTH", rowId, { household: groupId });
      return groupId;
    }
    if (ownerId !== null) return personalId(ownerId);
    return null;
  };

  // ------------------------------------------------------------------ 4.4 Categorías
  const sourceCategories = new Map(snapshot.categories.map((category) => [category.id, category]));
  const categoryRows = new Map<string, Row>();
  const categoryHome = new Map<string, string | null>();
  /** Categoría planificada en cada hogar por clave (para reutilizar en lugar de clonar). */
  const categoryByKey = new Map<string, string>();
  const systemCategoryId = (key: string) => {
    const id = facts.systemCategories.get(key);
    if (!id) throw new Error(`falta la categoría de sistema «${key}» en destino`);
    return id;
  };
  const styleOk = (icon: string, hex: string) => (CATEGORY_ICONS as readonly string[]).includes(icon) && (CATEGORY_COLORS as readonly string[]).includes(hex.toLowerCase());
  const categoryRow = (id: string, householdId: string, source: (typeof snapshot.categories)[number]): Row => {
    if (!styleOk(source.icon, source.hex)) log.add("A-CATEGORY-STYLE", id, { household: householdId, icon: source.icon, hex: source.hex });
    return {
      id,
      householdId,
      isSystem: false,
      key: text(source.key, null, id, "key"),
      name: text(source.label, 40, id, "name"),
      emoji: text(source.emoji, null, id, "emoji"),
      icon: source.icon,
      hex: source.hex,
      sortOrder: source.sortOrder,
      archivedAt: null,
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
    };
  };
  for (const category of snapshot.categories) {
    if (isSystemCategory(category)) {
      omit("Category", "sistema (se mapea por key)");
      continue;
    }
    if (category.labelEn !== category.label) info.labelEnDiffers += 1;
    const home = scopeOf(category.groupId, category.ownerId, category.id);
    categoryHome.set(category.id, home);
    if (home === null || !households.has(home)) continue; // huérfana o fuera del subconjunto: se decide al final
    categoryRows.set(category.id, categoryRow(category.id, home, category));
    if (!categoryByKey.has(`${home}|${category.key}`)) categoryByKey.set(`${home}|${category.key}`, category.id);
  }
  /** Categoría de destino para una referencia desde el hogar `householdId` (3.5). */
  const resolveCategory = (categoryId: string | null, householdId: string, refId: string): string => {
    if (categoryId === null) return systemCategoryId("other");
    const source = sourceCategories.get(categoryId);
    if (!source) return systemCategoryId("other");
    if (isSystemCategory(source)) return systemCategoryId(source.key);
    if (categoryHome.get(categoryId) === householdId) return categoryId;
    const sameKey = categoryByKey.get(`${householdId}|${source.key}`);
    log.add("A-CROSS-REF", `${refId}:category`, { row: refId, category: categoryId, household: householdId, resolution: sameKey ? "misma clave" : "clon" });
    if (sameKey) return sameKey;
    const cloneId = `${categoryId}_${householdId}`;
    if (!categoryRows.has(cloneId)) {
      categoryRows.set(cloneId, categoryRow(cloneId, householdId, source));
      categoryByKey.set(`${householdId}|${source.key}`, cloneId);
      made("categoría clonada");
    }
    return cloneId;
  };

  // ------------------------------------------------------------------ 4.12 Etiquetas
  const sourceTags = new Map(snapshot.tags.map((tag) => [tag.id, tag]));
  const tagRows = new Map<string, Row>();
  const tagHome = new Map<string, string | null>();
  const tagByName = new Map<string, string>();
  const tagRow = (id: string, householdId: string, source: (typeof snapshot.tags)[number]): Row => {
    let name = text(cleanTagName(source.name), 40, id, "name").trim();
    if (name === "") name = "(sin nombre)";
    return { id, householdId, name, nameNormalized: normalizeTagName(name), color: source.color, createdAt: source.createdAt, updatedAt: source.updatedAt };
  };
  for (const tag of snapshot.tags) {
    const home = scopeOf(tag.coupleId, tag.ownerId, tag.id);
    tagHome.set(tag.id, home);
    if (home === null || !households.has(home)) continue;
    const row = tagRow(tag.id, home, tag);
    tagRows.set(tag.id, row);
    const key = `${home}|${String(row["nameNormalized"])}`;
    if (!tagByName.has(key)) tagByName.set(key, tag.id);
  }
  const resolveTag = (tagId: string, householdId: string, refId: string): string | null => {
    const source = sourceTags.get(tagId);
    if (!source) return null;
    if (tagHome.get(tagId) === householdId) return tagId;
    const normalized = normalizeTagName(cutChars(cleanTagName(source.name), 40).value.trim() || "(sin nombre)");
    const sameName = tagByName.get(`${householdId}|${normalized}`);
    log.add("A-CROSS-REF", `${refId}:tag:${tagId}`, { row: refId, tag: tagId, household: householdId, resolution: sameName ? "mismo nombre" : "clon" });
    if (sameName) return sameName;
    const cloneId = `${tagId}_${householdId}`;
    if (!tagRows.has(cloneId)) {
      tagRows.set(cloneId, tagRow(cloneId, householdId, source));
      tagByName.set(`${householdId}|${normalized}`, cloneId);
      made("etiqueta clonada");
    }
    return cloneId;
  };

  // ------------------------------------------------------------------ 4.11 (paso previo) Series
  const sourceExpenses = new Map(snapshot.expenses.map((expense) => [expense.id, expense]));
  const seriesHome = new Map<string, string>();
  for (const series of snapshot.series) {
    const home = series.coupleId ?? personalId(series.ownerId);
    if (series.coupleId === null && series.visibility === "SHARED") log.add("A-VISIBILITY", series.id, { table: "RecurringSeries" });
    if (series.coupleId !== null && series.visibility === "PERSONAL") log.add("A-VISIBILITY", series.id, { table: "RecurringSeries" });
    const template = series.templateId ? sourceExpenses.get(series.templateId) : undefined;
    const viable = template !== undefined || series.amount > 0;
    if (!households.has(home)) {
      omit("RecurringSeries", why(home));
      continue;
    }
    if (!viable) {
      // Sin plantilla y con importe ≤ 0: no cabe en destino (CHECK amountCents > 0).
      log.add("A-SERIES-NO-TEMPLATE", series.id, { household: home, reason: "sin plantilla e importe ≤ 0: no se migra" });
      omit("RecurringSeries", "sin plantilla e importe ≤ 0");
      continue;
    }
    seriesHome.set(series.id, home);
  }

  // ------------------------------------------------------------------ 4.5 a 4.7 Gastos
  const splitsByExpense = new Map<string, SourceSplit[]>();
  for (const split of snapshot.splits) {
    const list = splitsByExpense.get(split.expenseId) ?? [];
    list.push(split);
    splitsByExpense.set(split.expenseId, list);
  }
  const linesByExpense = new Map<string, typeof snapshot.lineItems>();
  for (const line of snapshot.lineItems) {
    const list = linesByExpense.get(line.expenseId) ?? [];
    list.push(line);
    linesByExpense.set(line.expenseId, list);
  }
  const tagsByExpense = new Map<string, string[]>();
  for (const link of snapshot.expenseTags) {
    const list = tagsByExpense.get(link.expenseId) ?? [];
    list.push(link.tagId);
    tagsByExpense.set(link.expenseId, list);
  }

  interface PlannedExpense {
    householdId: string;
    shared: boolean;
    amountCents: number;
    date: PlainDate;
    paidByMemberId: string;
    strategy: ExpenseSplitStrategy;
    /** `splitStrategy` guardado en killbill (no fiable; solo para A-STRATEGY-CHANGED). */
    storedStrategy: string | null;
    splits: Array<{ memberId: string; amountCents: number }>;
    /** Líneas del ticket tal como quedan en destino (total y asignados). */
    lines: ItemizedLine[];
    tagIds: string[];
    row: Row;
  }
  const plannedExpenses = new Map<string, PlannedExpense>();
  const occurrences = new Map<string, Array<{ expenseId: string; createdAt: Date }>>();
  const fingerprints = new Map<string, Array<{ expenseId: string; createdAt: Date }>>();
  const tombstones = new Map<string, Array<{ expenseId: string; createdAt: Date; fingerprint: string }>>();

  /**
   * Estrategia inferida (4.5): la etiqueta que decide los recálculos futuros, no las partes.
   * `ITEMIZED` es aquí solo candidata: se confirma al final del plan, cuando el orden canónico
   * de los miembros es definitivo (`confirmItemized`), y si no reproduce las partes pasa a `CUSTOM`.
   */
  const inferStrategy = (expense: SourceExpense, householdId: string, splits: Array<{ memberId: string; amountCents: number }>, materialized: boolean, paidBy: string): ExpenseSplitStrategy => {
    if ((linesByExpense.get(expense.id) ?? []).some((line) => line.assignedToId !== null)) return "ITEMIZED";
    if (splits.length === 1 && splits[0]?.amountCents === expense.amount && splits[0]?.memberId !== paidBy && expense.splitStrategy === "EXCLUSIVE") return "EXCLUSIVE";
    if (materialized) return "EQUAL";
    const holders = [...splits].sort((a, b) => {
      const ka = sortKey.get(a.memberId) ?? { joinedAt: synthetic.get(a.memberId)?.joinedAt.getTime() ?? 0, userId: memberUser.get(a.memberId) ?? synthetic.get(a.memberId)?.userId ?? "" };
      const kb = sortKey.get(b.memberId) ?? { joinedAt: synthetic.get(b.memberId)?.joinedAt.getTime() ?? 0, userId: memberUser.get(b.memberId) ?? synthetic.get(b.memberId)?.userId ?? "" };
      return ka.joinedAt - kb.joinedAt || (ka.userId < kb.userId ? -1 : ka.userId > kb.userId ? 1 : 0);
    });
    if (holders.length > 0 && expense.amount > 0) {
      const equal = splitEqually(expense.amount, holders.map((holder) => holder.memberId));
      if (equal.every((part, index) => part.amountCents === holders[index]?.amountCents)) return "EQUAL";
    }
    void householdId;
    return "CUSTOM";
  };

  for (const expense of snapshot.expenses) {
    const shared = expense.coupleId !== null;
    const householdId = expense.coupleId ?? personalId(expense.ownerId);
    if (!households.has(householdId)) {
      omit("Expense", why(householdId));
      continue;
    }
    // El de una serie, también si lo creó fogarr: allí tenía otro identificador.
    const sameDate = shared ? undefined : exclude.movedOccurrences.get(occurrenceKey(householdId, expense.seriesId, civilDate(expense.date, tz)));
    if (!shared && (exclude.movedExpenses.has(`${householdId}|${expense.id}`) || (sameDate !== undefined && !sourceExpenses.has(sameDate)))) {
      log.add("A-EXPENSE-MOVED", expense.id, { household: householdId, series: expense.seriesId });
      omit("Expense", "pasado a un hogar compartido en fogarr");
      continue;
    }
    if (shared && expense.visibility === "PERSONAL") log.add("A-VISIBILITY", expense.id, { table: "Expense" });
    if (!shared && expense.visibility === "SHARED") log.add("A-VISIBILITY", expense.id, { table: "Expense" });
    const hour = String(expense.date.getUTCHours()).padStart(2, "0");
    info.expenseHourHistogram[hour] = (info.expenseHourHistogram[hour] ?? 0) + 1;
    if (expense.splitStrategy === null) info.strategyNullCount += 1;
    if (expense.categoryId === null) info.categoryNullCount += 1;
    if (expense.settlementId !== null) info.settlementIdCount += 1;

    const date = civilDate(expense.date, tz);
    let paidBy: string;
    const splits: Array<{ id: string; memberId: string; amountCents: number; createdAt: Date; updatedAt: Date }> = [];
    let materialized = false;
    if (shared) {
      paidBy = memberOf(householdId, expense.paidById, expense.createdAt);
      const source = splitsByExpense.get(expense.id) ?? [];
      if (source.length > 0) {
        for (const split of source) {
          splits.push({ id: split.id, memberId: memberOf(householdId, split.userId, expense.createdAt), amountCents: split.amount, createdAt: split.createdAt, updatedAt: split.updatedAt });
        }
        for (let n = source.length; n > 0; n -= 1) migrated("Split");
      } else {
        materialized = true;
        const active = activeOrder.get(householdId) ?? [];
        for (const part of splitEqually(expense.amount, active)) {
          splits.push({ id: `sp_${expense.id}_${part.memberId}`, memberId: part.memberId, amountCents: part.amountCents, createdAt: expense.createdAt, updatedAt: expense.updatedAt });
        }
        log.add("A-SPLIT-MATERIALIZED", expense.id, { household: householdId, parts: active.length });
        made("parte materializada", active.length);
      }
    } else {
      paidBy = personalMemberId(expense.ownerId);
      if (expense.paidById !== expense.ownerId) log.add("A-PERSONAL-PAYER", expense.id, { household: householdId });
      for (let n = (splitsByExpense.get(expense.id) ?? []).length; n > 0; n -= 1) omit("Split", "gasto personal (una parte por el total)");
      splits.push({ id: `sp_${expense.id}_${paidBy}`, memberId: paidBy, amountCents: expense.amount, createdAt: expense.createdAt, updatedAt: expense.updatedAt });
      made("parte de gasto personal");
    }
    const strategy: ExpenseSplitStrategy = shared ? inferStrategy(expense, householdId, splits, materialized, paidBy) : "EQUAL";

    const description = text(expense.description, 200, expense.id, "description");
    const seriesId = expense.seriesId !== null && seriesHome.get(expense.seriesId) === householdId ? expense.seriesId : null;
    if (expense.seriesId !== null && seriesId === null && seriesHome.has(expense.seriesId)) {
      log.add("A-CROSS-REF", `${expense.id}:series`, { row: expense.id, series: expense.seriesId, household: householdId, resolution: "seriesId a NULL (serie de otro hogar)" });
    }
    const row: Row = {
      id: expense.id,
      householdId,
      description,
      descriptionSearch: searchText(description),
      amountCents: expense.amount,
      currency: "EUR",
      date,
      categoryId: resolveCategory(expense.categoryId, householdId, expense.id),
      paidByMemberId: paidBy,
      createdByMemberId: authorOf(householdId, expense.createdById),
      splitStrategy: strategy,
      notes: optText(expense.notes, 2000, expense.id, "notes"),
      importFingerprint: null,
      originModule: null,
      originType: null,
      originId: null,
      // `receiptAttachmentId` no va en el plan: lo escribe la fase 6 al copiar el ticket, y la
      // carga no lo toca al reimportar (07, apartado 6).
      seriesId,
      occurrenceDate: null,
      createdAt: expense.createdAt,
      updatedAt: expense.updatedAt,
    };
    if (seriesId !== null) {
      const key = `${seriesId}|${date}`;
      const list = occurrences.get(key) ?? [];
      list.push({ expenseId: expense.id, createdAt: expense.createdAt });
      occurrences.set(key, list);
    }
    if (expense.importFingerprint !== null) {
      if (!shared) {
        const key = `${householdId}|${expense.importFingerprint}`;
        const list = fingerprints.get(key) ?? [];
        list.push({ expenseId: expense.id, createdAt: expense.createdAt });
        fingerprints.set(key, list);
      } else {
        const owner = users.get(expense.ownerId);
        const personal = personalId(expense.ownerId);
        if (exclude.deletedHouseholds.has(personal) || exclude.closingHouseholds.has(personal)) {
          // Su hogar personal no se importa: no hay a quién avisar de que ese movimiento ya entró.
        } else if (!owner || owner.isGuest || !households.has(personal) || !/^[0-9a-f]{64}$/.test(expense.importFingerprint)) {
          log.add("A-FINGERPRINT", expense.id, { household: householdId, reason: "huella de un gasto compartido sin hogar personal donde guardarla" });
        } else {
          const key = `${personal}|${expense.importFingerprint}`;
          const list = tombstones.get(key) ?? [];
          list.push({ expenseId: expense.id, createdAt: expense.createdAt, fingerprint: expense.importFingerprint });
          tombstones.set(key, list);
        }
      }
    }
    tables.expenses_expense.push(row);
    migrated("Expense");
    for (const split of splits) {
      tables.expenses_split.push({ id: split.id, householdId, expenseId: expense.id, memberId: split.memberId, amountCents: split.amountCents, inputValue: null, createdAt: split.createdAt, updatedAt: split.updatedAt });
    }

    // Líneas de ticket y su asignado (4.7).
    const lines = linesByExpense.get(expense.id) ?? [];
    const plannedLines: ItemizedLine[] = [];
    const holders = new Set(splits.map((split) => split.memberId));
    if (lines.length > 0 && sumCents(lines.map((line) => line.lineTotal)) !== expense.amount) info.lineSumDiffers += 1;
    for (const line of lines) {
      let quantity = decimalToScale3(line.quantity);
      if (quantity === null || !isPositiveScale3(quantity)) {
        log.add("A-ITEM-QUANTITY", line.id, { table: "ReceiptLineItem", value: line.quantity, result: "1.000" });
        quantity = "1.000";
      }
      tables.expenses_receipt_line_item.push({
        id: line.id,
        householdId,
        expenseId: expense.id,
        position: Math.max(0, line.position),
        description: text(line.description, 200, line.id, "description"),
        quantity,
        unitPriceCents: line.unitPrice,
        totalCents: line.lineTotal,
        createdAt: line.createdAt,
        updatedAt: line.updatedAt,
      });
      migrated("ReceiptLineItem");
      let assignee: string | null = null;
      if (line.assignedToId !== null) {
        info.linesWithAssignee += 1;
        const memberId = authorOf(householdId, line.assignedToId);
        if (memberId === null) {
          log.add("A-LINE-ASSIGNEE", line.id, { household: householdId, expense: expense.id, reason: "sin pertenencia en el hogar" });
        } else if (!holders.has(memberId)) {
          // fogarr exige que una línea se asigne a quien participa en el gasto (RF-GAS-26 CA4):
          // con la fila, cualquier recálculo del gasto respondería RECEIPT_ASSIGNEE_INVALID.
          log.add("A-LINE-ASSIGNEE", line.id, { household: householdId, expense: expense.id, reason: "sin parte en el gasto" });
        } else {
          assignee = memberId;
          tables.expenses_receipt_line_assignee.push({ id: `la_${line.id}`, householdId, lineItemId: line.id, memberId, createdAt: line.createdAt });
          made("asignado de línea");
        }
      }
      plannedLines.push({ totalCents: line.lineTotal, assigneeMemberIds: assignee === null ? [] : [assignee] });
    }

    const tagIds: string[] = [];
    for (const tagId of tagsByExpense.get(expense.id) ?? []) {
      const resolved = resolveTag(tagId, householdId, expense.id);
      if (resolved !== null && !tagIds.includes(resolved)) tagIds.push(resolved);
    }
    plannedExpenses.set(expense.id, { householdId, shared, amountCents: expense.amount, date, paidByMemberId: paidBy, strategy, storedStrategy: expense.splitStrategy, splits, lines: plannedLines, tagIds, row });
    if (expense.receiptUrl !== null) {
      const fileName = receiptFileName(expense.receiptUrl);
      info.receipts.push({ expenseId: expense.id, householdId, receiptUrl: expense.receiptUrl, attachmentId: fileName === null ? null : receiptAttachmentId(fileName, householdId), createdAt: expense.createdAt.toISOString(), uploadedByMemberId: (row["createdByMemberId"] as string | null) ?? paidBy });
    }
  }
  for (const line of snapshot.lineItems) if (!plannedExpenses.has(line.expenseId)) omit("ReceiptLineItem", "gasto no migrado");
  for (const split of snapshot.splits) {
    const expense = sourceExpenses.get(split.expenseId);
    if (expense && !plannedExpenses.has(split.expenseId)) omit("Split", "gasto no migrado");
  }

  // Ocurrencias repetidas en la misma fecha (único (seriesId, occurrenceDate)): la más antigua la conserva.
  const byCreated = (a: { createdAt: Date; expenseId: string }, b: { createdAt: Date; expenseId: string }) => a.createdAt.getTime() - b.createdAt.getTime() || a.expenseId.localeCompare(b.expenseId);
  for (const [key, list] of occurrences) {
    const sorted = [...list].sort(byCreated);
    const keeper = plannedExpenses.get(sorted[0]?.expenseId ?? "");
    if (keeper) keeper.row["occurrenceDate"] = keeper.date;
    for (const other of sorted.slice(1)) log.add("A-OCCURRENCE-DUP", other.expenseId, { series: key.split("|")[0] ?? "", date: key.split("|")[1] ?? "" });
  }
  for (const [key, list] of fingerprints) {
    const sorted = [...list].sort(byCreated);
    const keeper = plannedExpenses.get(sorted[0]?.expenseId ?? "");
    if (keeper) keeper.row["importFingerprint"] = key.slice(key.indexOf("|") + 1);
    for (const other of sorted.slice(1)) log.add("A-FINGERPRINT", other.expenseId, { reason: "huella repetida en el mismo hogar" });
  }
  for (const [key, list] of tombstones) {
    const sorted = [...list].sort(byCreated);
    const first = sorted[0];
    if (!first) continue;
    tables.expenses_import_tombstone.push({
      id: `it_${first.expenseId}`,
      householdId: key.slice(0, key.indexOf("|")),
      importFingerprint: first.fingerprint,
      movedExpenseId: first.expenseId,
      createdAt: first.createdAt,
      updatedAt: first.createdAt,
    });
    made("huella trasladada");
    for (const other of sorted.slice(1)) log.add("A-FINGERPRINT", other.expenseId, { reason: "huella repetida en el hogar personal" });
  }
  for (const link of snapshot.expenseTags) {
    if (!plannedExpenses.has(link.expenseId)) omit("ExpenseTag", "gasto no migrado");
    else migrated("ExpenseTag");
  }

  // ------------------------------------------------------------------ 4.11 Series
  const unitOf = (interval: string): ExpenseRecurringUnit => (interval === "weekly" ? "WEEK" : interval === "yearly" ? "YEAR" : "MONTH");
  const movedSeries: MovedSeries[] = [];
  const liveSeries = new Set<string>();
  for (const series of snapshot.series) {
    const householdId = seriesHome.get(series.id);
    if (householdId === undefined) continue;
    const personal = households.get(householdId) === "PERSONAL";
    if (series.templateId !== null && exclude.importedSeries.has(series.id) && exclude.movedExpenses.has(`${householdId}|${series.templateId}`)) {
      // Pasar el gasto a compartido terminó la serie en fogarr o la dejó allí: sin su plantilla solo se siguen su fecha y su final.
      omit("RecurringSeries", "su gasto se pasó a un hogar compartido en fogarr");
      movedSeries.push({ id: series.id, unit: unitOf(series.interval), nextRunDate: civilDate(series.nextRunDate, tz), isActive: series.isActive });
      if (series.isActive) liveSeries.add(series.id);
      continue;
    }
    const sourceTemplate = series.templateId ? sourceExpenses.get(series.templateId) : undefined;
    const template = sourceTemplate ? plannedExpenses.get(sourceTemplate.id) : undefined;
    const usable = template !== undefined && template.householdId === householdId;
    let ended = !series.isActive || !usable;
    if (series.isActive && !usable) log.add("A-SERIES-NO-TEMPLATE", series.id, { household: householdId, reason: template ? "plantilla de otro hogar" : "sin plantilla" });
    const paidBy = usable ? template.paidByMemberId : personal ? personalMemberId(series.ownerId) : memberOf(householdId, series.paidById, series.createdAt);
    if (!personal && synthetic.has(paidBy)) {
      if (!ended) log.add("A-SERIES-NO-TEMPLATE", series.id, { household: householdId, reason: "pagador sin pertenencia" });
      ended = true;
    }
    let strategy: ExpenseSplitStrategy = "EQUAL";
    let allParticipants = true;
    const recurringSplits: Array<{ memberId: string; amountCents: number }> = [];
    if (usable && !personal) {
      strategy = template.strategy === "ITEMIZED" ? "CUSTOM" : template.strategy;
      const holders = template.splits.map((split) => split.memberId).sort();
      const active = [...(activeOrder.get(householdId) ?? [])].sort();
      allParticipants = strategy === "EQUAL" && holders.length === active.length && holders.every((id, index) => id === active[index]);
      if (!allParticipants) recurringSplits.push(...template.splits);
    }
    const unit = unitOf(series.interval);
    const nextRunDate = civilDate(series.nextRunDate, tz);
    const instances = snapshot.expenses.filter((expense) => expense.seriesId === series.id).sort((a, b) => a.date.getTime() - b.date.getTime());
    const startDate = usable ? template.date : instances[0] ? civilDate(instances[0].date, tz) : nextRunDate;
    const description = usable ? String(template.row["description"]) : text(series.description, 200, series.id, "description");
    const anchorDay = unit === "WEEK" ? null : Number(nextRunDate.slice(8, 10));
    if (!ended) liveSeries.add(series.id);
    tables.expenses_recurring_series.push({
      id: series.id,
      householdId,
      description,
      amountCents: usable ? template.amountCents : series.amount,
      categoryId: usable ? template.row["categoryId"] : resolveCategory(series.categoryId, householdId, series.id),
      paidByMemberId: paidBy,
      splitStrategy: strategy,
      notes: usable ? template.row["notes"] : optText(series.notes, 2000, series.id, "notes"),
      allParticipants,
      tagIds: usable ? template.tagIds : [],
      unit,
      every: 1,
      anchorDay,
      ...anchorOf({ unit, every: 1, startDate, anchorDay }, nextRunDate),
      endDate: null,
      nextRunDate,
      status: ended ? "ENDED" : "ACTIVE",
      // Sus gastos los crea killbill hasta el cambio definitivo (`--finalize`).
      awaitsImport: true,
      failureCode: null,
      failedAt: null,
      createdByMemberId: authorOf(householdId, series.ownerId),
      createdAt: series.createdAt,
      updatedAt: series.updatedAt,
    });
    migrated("RecurringSeries");
    for (const split of recurringSplits) {
      tables.expenses_recurring_split.push({ id: `rs_${series.id}_${split.memberId}`, householdId, seriesId: series.id, memberId: split.memberId, amountCents: split.amountCents, inputValue: null, createdAt: series.createdAt });
      made("parte de serie");
    }
  }

  // ------------------------------------------------------------------ 4.8 Liquidaciones
  for (const settlement of snapshot.settlements) {
    const householdId = settlement.coupleId;
    if (!households.has(householdId)) {
      omit("Settlement", why(householdId));
      continue;
    }
    if (settlement.amount === 0) {
      log.add("A-SETTLEMENT-ZERO", settlement.id, {
        household: householdId,
        date: civilDate(settlement.date, tz),
        status: settlement.status,
        from: authorOf(householdId, settlement.fromUserId) ?? `usuario ${settlement.fromUserId}`,
        to: authorOf(householdId, settlement.toUserId) ?? `usuario ${settlement.toUserId}`,
      });
      omit("Settlement", "importe 0 (A-SETTLEMENT-ZERO)");
      continue;
    }
    const from = memberOf(householdId, settlement.fromUserId, settlement.createdAt);
    const to = memberOf(householdId, settlement.toUserId, settlement.createdAt);
    const resolved = settlement.status === "CONFIRMED" || settlement.status === "REJECTED";
    tables.expenses_settlement.push({
      id: settlement.id,
      householdId,
      fromMemberId: from,
      toMemberId: to,
      amountCents: settlement.amount,
      currency: "EUR",
      date: civilDate(settlement.date, tz),
      method: settlement.method,
      status: settlement.status,
      note: null,
      rejectionReason: null,
      createdByMemberId: from,
      resolvedByMemberId: resolved ? to : null,
      resolvedAt: resolved ? settlement.updatedAt : null,
      createdAt: settlement.createdAt,
      updatedAt: settlement.updatedAt,
    });
    migrated("Settlement");
  }

  // ------------------------------------------------------------------ 4.10 Presupuestos
  const currentMonth = civilDate(options.now, tz).slice(0, 7);
  const previousMonth = addToPlainDate(`${currentMonth}-01`, { months: -1 }).slice(0, 7);
  const budgetCandidates = new Map<string, Array<{ row: Row; updatedAt: Date }>>();
  for (const budget of snapshot.budgets) {
    const householdId = scopeOf(budget.coupleId, budget.ownerId, budget.id);
    if (householdId === null || !households.has(householdId)) {
      if (householdId === null) log.add("A-XOR-NONE", budget.id, { table: "Budget" });
      omit("Budget", householdId === null ? "sin hogar (A-XOR-NONE)" : why(householdId));
      continue;
    }
    if (budget.periodType !== "MONTH" || budget.amount <= 0) {
      log.add("A-BUDGET-SKIPPED", budget.id, { household: householdId, reason: budget.periodType !== "MONTH" ? `periodo ${budget.periodType}` : "importe ≤ 0" });
      omit("Budget", "A-BUDGET-SKIPPED");
      continue;
    }
    const validFrom = `${civilDate(budget.periodStart, tz).slice(0, 7)}-01`;
    const categoryId = resolveCategory(budget.categoryId, householdId, budget.id);
    const row: Row = {
      id: budget.id,
      householdId,
      categoryId,
      amountCents: budget.amount,
      validFrom,
      validTo: addToPlainDate(validFrom, { months: 1 }),
      createdByMemberId: null,
      createdAt: budget.createdAt,
      updatedAt: budget.updatedAt,
    };
    const key = `${householdId}|${categoryId}|${validFrom}`;
    const list = budgetCandidates.get(key) ?? [];
    list.push({ row, updatedAt: budget.updatedAt });
    budgetCandidates.set(key, list);
  }
  // Las colisiones se resuelven después de aplicar las fusiones de categorías (más abajo).

  // ------------------------------------------------------------------ 4.13 Listas
  const plannedLists = new Map<string, string>();
  for (const list of snapshot.lists) {
    const householdId = scopeOf(list.groupId, list.ownerId, list.id);
    if (householdId === null) {
      log.add("A-XOR-NONE", list.id, { table: "ShoppingList" });
      omit("ShoppingList", "sin hogar (A-XOR-NONE)");
      continue;
    }
    if (!households.has(householdId)) {
      omit("ShoppingList", why(householdId));
      continue;
    }
    tables.lists_list.push({
      id: list.id,
      householdId,
      type: "SHOPPING",
      name: text(list.name, 60, list.id, "name"),
      description: optText(list.description, 200, list.id, "description"),
      icon: null,
      color: null,
      visibility: "HOUSEHOLD",
      ownerMemberId: null,
      dueDate: null,
      sortOrder: list.sortOrder,
      revision: 0,
      archivedAt: null,
      createdByMemberId: authorOf(householdId, list.createdById),
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
    });
    plannedLists.set(list.id, householdId);
    migrated("ShoppingList");
  }
  for (const item of snapshot.listItems) {
    const householdId = plannedLists.get(item.listId);
    if (householdId === undefined) {
      omit("ShoppingListItem", "lista no migrada");
      continue;
    }
    let quantity: string | null = null;
    if (item.quantity !== null) {
      const scaled = decimalToScale3(item.quantity);
      if (scaled === null || !isPositiveScale3(scaled) || Number(scaled) > 100_000) log.add("A-ITEM-QUANTITY", item.id, { table: "ShoppingListItem", value: item.quantity, result: null });
      else quantity = scaled;
    }
    let aisleKey: string | null = null;
    if (item.aisle !== null && item.aisle.trim() !== "") {
      aisleKey = KILLBILL_AISLES[item.aisle.trim()] ?? null;
      if (aisleKey === null) log.add("A-AISLE-UNKNOWN", item.id, { value: item.aisle });
    }
    tables.lists_item.push({
      id: item.id,
      householdId,
      listId: item.listId,
      name: text(item.name, 120, item.id, "name"),
      quantity,
      unit: optText(item.unit, 20, item.id, "unit"),
      note: optText(item.note, 500, item.id, "note"),
      aisleKey,
      isChecked: item.checked,
      checkedByMemberId: item.checked ? authorOf(householdId, item.checkedById) : null,
      checkedAt: item.checked ? item.checkedAt : null,
      assignedToMemberId: null,
      dueDate: null,
      url: null,
      estimatedPriceCents: null,
      sortOrder: item.sortOrder,
      createdByMemberId: null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });
    migrated("ShoppingListItem");
  }

  // ------------------------------------------------------------------ Huérfanas sin referencias
  for (const category of snapshot.categories) {
    if (isSystemCategory(category)) continue;
    const home = categoryHome.get(category.id) ?? null;
    if (categoryRows.has(category.id)) {
      migrated("Category");
    } else if (home === null) {
      log.add("A-XOR-NONE", category.id, { table: "Category" });
      omit("Category", "sin hogar (A-XOR-NONE; se clona donde se usa)");
    } else {
      omit("Category", why(home));
    }
  }
  for (const tag of snapshot.tags) {
    const home = tagHome.get(tag.id) ?? null;
    if (tagRows.has(tag.id)) {
      migrated("Tag");
    } else if (home === null) {
      log.add("A-XOR-NONE", tag.id, { table: "Tag" });
      omit("Tag", "sin hogar (A-XOR-NONE; se clona donde se usa)");
    } else {
      omit("Tag", why(home));
    }
  }

  // ------------------------------------------------------------------ Fusiones (4.4 y 4.12)
  const categoryAlias = new Map<string, string>();
  const byKey = new Map<string, Row[]>();
  for (const row of categoryRows.values()) {
    const key = `${String(row["householdId"])}|${String(row["key"])}`;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (a["createdAt"] as Date).getTime() - (b["createdAt"] as Date).getTime() || a.id.localeCompare(b.id));
    const keeper = sorted[0] as Row;
    for (const other of sorted.slice(1)) {
      categoryAlias.set(other.id, keeper.id);
      categoryRows.delete(other.id);
      log.add("A-CATEGORY-MERGED", other.id, { household: String(keeper["householdId"]), kept: keeper.id, key: String(keeper["key"]) });
    }
  }
  const tagAlias = new Map<string, string>();
  const byName = new Map<string, Row[]>();
  for (const row of tagRows.values()) {
    const key = `${String(row["householdId"])}|${String(row["nameNormalized"])}`;
    byName.set(key, [...(byName.get(key) ?? []), row]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (a["createdAt"] as Date).getTime() - (b["createdAt"] as Date).getTime() || a.id.localeCompare(b.id));
    const keeper = sorted[0] as Row;
    for (const other of sorted.slice(1)) {
      tagAlias.set(other.id, keeper.id);
      tagRows.delete(other.id);
      log.add("A-TAG-MERGED", other.id, { household: String(keeper["householdId"]), kept: keeper.id, keptName: String(keeper["name"]), mergedName: String(other["name"]) });
    }
  }
  const category = (id: unknown) => categoryAlias.get(String(id)) ?? String(id);
  const tag = (id: string) => tagAlias.get(id) ?? id;
  for (const row of [...tables.expenses_expense, ...tables.expenses_recurring_series]) row["categoryId"] = category(row["categoryId"]);
  for (const row of tables.expenses_recurring_series) row["tagIds"] = [...new Set((row["tagIds"] as string[]).map(tag))];
  tables.expenses_category.push(...categoryRows.values());
  tables.expenses_tag.push(...tagRows.values());
  const expenseTagIds = new Set<string>();
  for (const [expenseId, planned] of plannedExpenses) {
    for (const tagId of new Set(planned.tagIds.map(tag))) {
      const id = `et_${expenseId}_${tagId}`;
      if (expenseTagIds.has(id)) continue;
      expenseTagIds.add(id);
      tables.expenses_expense_tag.push({ id, householdId: planned.householdId, expenseId, tagId, createdAt: planned.row["createdAt"] });
    }
  }

  // Presupuestos: colisiones tras las fusiones y regla vigente (4.10, reglas 2 y 3).
  const budgetsByKey = new Map<string, Array<{ row: Row; updatedAt: Date }>>();
  for (const list of budgetCandidates.values()) {
    for (const candidate of list) {
      candidate.row["categoryId"] = category(candidate.row["categoryId"]);
      const key = `${String(candidate.row["householdId"])}|${String(candidate.row["categoryId"])}|${String(candidate.row["validFrom"])}`;
      budgetsByKey.set(key, [...(budgetsByKey.get(key) ?? []), candidate]);
    }
  }
  const latestByCategory = new Map<string, Row>();
  for (const list of budgetsByKey.values()) {
    const sorted = [...list].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.row.id.localeCompare(b.row.id));
    const keeper = sorted[0]?.row as Row;
    for (const other of sorted.slice(1)) {
      log.add("A-BUDGET-SKIPPED", other.row.id, { household: String(other.row["householdId"]), reason: `colisión con ${keeper.id}` });
      omit("Budget", "A-BUDGET-SKIPPED");
    }
    tables.expenses_budget.push(keeper);
    migrated("Budget");
    const key = `${String(keeper["householdId"])}|${String(keeper["categoryId"])}`;
    const latest = latestByCategory.get(key);
    if (!latest || String(keeper["validFrom"]) > String(latest["validFrom"])) latestByCategory.set(key, keeper);
  }
  for (const latest of latestByCategory.values()) {
    const month = String(latest["validFrom"]).slice(0, 7);
    if (month === currentMonth || month === previousMonth) {
      latest["validTo"] = null;
      info.indefiniteBudgets.push({ id: latest.id, householdId: String(latest["householdId"]), categoryId: String(latest["categoryId"]), validFrom: String(latest["validFrom"]), amountCents: Number(latest["amountCents"]) });
    }
  }

  // ------------------------------------------------------------------ Miembros sintéticos y usuarios
  for (const [id, synth] of synthetic) {
    const former = exclude.users.has(synth.userId);
    if (former) formerMembers.add(id);
    memberRows.set(id, {
      id,
      householdId: synth.householdId,
      userId: former ? null : synth.userId,
      displayName: former ? FORMER_MEMBER : text(userOf(synth.userId).name, null, id, "displayName"),
      avatar: former ? null : avatarOf(synth.userId, id),
      color: null,
      role: "MEMBER",
      status: "REMOVED",
      preferences: null,
      joinedAt: synth.joinedAt,
      leftAt: null,
      guestTokenHash: null,
      createdAt: synth.joinedAt,
      updatedAt: synth.joinedAt,
    });
    made("miembro sintético");
  }
  const neededUsers = subset === null ? new Set(snapshot.users.map((user) => user.id)) : new Set([...memberRows.values()].map((row) => String(row["userId"])));
  for (const user of snapshot.users) {
    if (exclude.users.has(user.id)) {
      omit("User", "cuenta borrada en fogarr");
      continue;
    }
    if (!neededUsers.has(user.id)) {
      omit("User", "--only-households");
      continue;
    }
    if (user.isGuest) info.guests += 1;
    const email = user.email ? normalizeEmail(user.email) : null;
    if (!user.isGuest && email === null) log.add("A-NO-EMAIL", user.id);
    tables.core_user.push({
      id: user.id,
      name: text(user.name, null, user.id, "name"),
      email: user.isGuest ? null : email,
      emailVerified: !user.isGuest && email !== null,
      image: null,
      locale: null,
      isInstanceAdmin: user.isAdmin,
      isGuest: user.isGuest,
      upgradedAt: user.upgradedAt,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
    migrated("User");
    if (user.isGuest) continue;
    if (user.password === null) {
      info.usersWithoutPassword += 1;
      log.add("A-NO-PASSWORD", user.id);
      continue;
    }
    info.usersWithPassword += 1;
    tables.core_account.push({
      id: `cred_${user.id}`,
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: user.password,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
  }
  tables.core_household.push(...householdRows.values());
  tables.core_member.push(...memberRows.values());

  // ------------------------------------------------------------------ 4.5 Confirmación de ITEMIZED y A-STRATEGY-CHANGED
  // Con los miembros ya definitivos (los sintéticos fijan aquí su `joinedAt`), el orden canónico
  // de destino es el que usará el servidor al recalcular: `(joinedAt, id)`.
  const canonicalPosition = new Map<string, number>();
  {
    const byHousehold = new Map<string, Array<{ id: string; joinedAt: Date }>>();
    for (const row of memberRows.values()) {
      const householdId = String(row["householdId"]);
      const list = byHousehold.get(householdId) ?? [];
      list.push({ id: row.id, joinedAt: row["joinedAt"] as Date });
      byHousehold.set(householdId, list);
    }
    for (const list of byHousehold.values()) canonicalMemberOrder(list).forEach((member, index) => canonicalPosition.set(member.id, index));
  }
  for (const [expenseId, planned] of plannedExpenses) {
    if (planned.strategy === "ITEMIZED") {
      const check = confirmItemized(planned.amountCents, planned.splits, planned.lines, canonicalPosition);
      if (!check.ok) {
        planned.strategy = "CUSTOM";
        planned.row["splitStrategy"] = "CUSTOM";
        log.add("A-ITEMIZED-AS-CUSTOM", expenseId, { household: planned.householdId, source: check.source.join(" / "), itemized: check.itemized?.join(" / ") ?? null, reason: check.reason });
      }
    }
    if (planned.shared && planned.storedStrategy !== null && planned.storedStrategy !== planned.strategy) {
      log.add("A-STRATEGY-CHANGED", expenseId, { household: planned.householdId, stored: planned.storedStrategy, inferred: planned.strategy });
    }
  }
  const modules = [...households.entries()].flatMap(([householdId, type]) => options.modulesFor(type).map((moduleId) => ({ householdId, moduleId })));

  // ------------------------------------------------------------------ 4.9 Libro mayor regenerado
  const ledger: PlannedLedger = { accounts: [], transactions: [] };
  const accounts = new Map<string, string>();
  const account = (householdId: string, memberId: string) => {
    if (!accounts.has(memberId)) {
      const id = `lacc_${memberId}`;
      accounts.set(memberId, id);
      ledger.accounts.push({ id, householdId, memberId });
    }
  };
  for (const [expenseId, planned] of plannedExpenses) {
    if (!planned.shared) continue;
    const entries = expenseLedgerEntries({ amountCents: planned.amountCents, paidByMemberId: planned.paidByMemberId, splits: planned.splits });
    if (entries.length === 0) continue;
    for (const entry of entries) account(planned.householdId, entry.memberId);
    ledger.transactions.push({ id: `ltx_e_${expenseId}`, householdId: planned.householdId, kind: "EXPENSE", dedupeKey: expenseDedupeKey(expenseId), amountCents: planned.amountCents, postedDate: planned.date, expenseId, settlementId: null, entries });
  }
  for (const row of tables.expenses_settlement) {
    if (row["status"] !== "CONFIRMED") continue;
    const entries = settlementLedgerEntries({ fromMemberId: String(row["fromMemberId"]), toMemberId: String(row["toMemberId"]), amountCents: Number(row["amountCents"]) }, "confirm");
    for (const entry of entries) account(String(row["householdId"]), entry.memberId);
    ledger.transactions.push({ id: `ltx_s_${row.id}`, householdId: String(row["householdId"]), kind: "SETTLEMENT", dedupeKey: settlementDedupeKey(row.id, "confirm"), amountCents: Number(row["amountCents"]), postedDate: String(row["date"]), expenseId: null, settlementId: row.id, entries });
  }

  // ------------------------------------------------------------------ Saldos de referencia por miembro
  const toMembers = (balances: Map<string, Map<string, number>>) => {
    const result = new Map<string, Map<string, number>>();
    for (const [coupleId, byUser] of balances) {
      if (!households.has(coupleId)) continue;
      const inner = new Map<string, number>();
      for (const [userId, cents] of byUser) {
        const memberId = memberIndex.get(`${coupleId}|${userId}`) ?? (synthetic.has(`mx_${coupleId}_${userId}`) ? `mx_${coupleId}_${userId}` : `usuario:${userId}`);
        inner.set(memberId, (inner.get(memberId) ?? 0) + cents);
      }
      result.set(coupleId, inner);
    }
    return result;
  };

  return {
    tables,
    modules,
    ledger,
    households,
    reference: { formula: toMembers(sourceFormulaBalances(snapshot)), ledger: toMembers(sourceLedgerBalances(snapshot)) },
    killbillMemberOrder,
    sourceCounts: counts,
    created,
    anomalies: log.list(),
    info,
    exclude,
    formerMembers,
    movedSeries,
    liveSeries,
    partial: subset !== null,
    skipped: {},
    forget: {},
  };
}

/** Resultado de `confirmItemized`: partes de origen y las que calcularía fogarr, en orden canónico. */
export type ItemizedCheck = { ok: true } | { ok: false; source: number[]; itemized: number[] | null; reason: string };

/**
 * Regla 2 de 4.5: un gasto con líneas asignadas solo queda `ITEMIZED` si el reparto por líneas
 * de fogarr (`recalculateExpenseSplit`, lo mismo que hará el servidor al editar el importe o las
 * líneas) reproduce EXACTAMENTE sus partes de origen. Si no, el primer recálculo movería saldos
 * por una regla distinta de la de killbill. Pura: no toca el plan.
 */
export function confirmItemized(
  amountCents: number,
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>,
  lines: readonly ItemizedLine[],
  canonicalPosition: ReadonlyMap<string, number>,
): ItemizedCheck {
  const stored = [...splits].sort((a, b) => (canonicalPosition.get(a.memberId) ?? 0) - (canonicalPosition.get(b.memberId) ?? 0) || (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0));
  const source = stored.map((part) => part.amountCents);
  let computed;
  try {
    computed = recalculateExpenseSplit(
      amountCents,
      "ITEMIZED",
      stored.map((part) => ({ memberId: part.memberId, amountCents: part.amountCents, inputValue: null, active: true })),
      lines,
    );
  } catch (error) {
    // SPLIT_NEGATIVE, RECEIPT_ASSIGNEE_INVALID, más de 300 líneas…: el servidor tampoco podría recalcularlo.
    return { ok: false, source, itemized: null, reason: error instanceof SplitError ? error.code : error instanceof Error ? error.name : "error" };
  }
  const byMember = new Map(computed.map((part) => [part.memberId, part.amountCents]));
  const itemized = stored.map((part) => byMember.get(part.memberId) ?? 0);
  if (computed.length === stored.length && itemized.every((cents, index) => cents === source[index])) return { ok: true };
  return { ok: false, source, itemized, reason: "partes distintas" };
}
