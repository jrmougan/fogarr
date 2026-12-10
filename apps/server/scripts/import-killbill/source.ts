// Fase 0: origen MySQL de killbill, de solo lectura y con instantánea coherente (8.2).
import type { ImportSource, SourceSnapshot } from "./types";
import { parseBoolean, parseCents, parseInstant, parseInstantOrNull, parseInteger } from "./values";

/**
 * Últimas migraciones de killbill que esta versión de la herramienta conoce. Con otra, la
 * herramienta no sabe qué columnas encontrará: código 3 antes de leer nada más.
 */
export const KNOWN_KILLBILL_MIGRATIONS = ["20260711130000_remove_list_bridge_add_aisle"] as const;

/** Tablas de killbill que entran en la huella del origen (recuento y `MAX(updatedAt)`). */
export const SOURCE_TABLES = {
  User: "createdAt",
  Couple: "createdAt",
  Membership: "updatedAt",
  Category: "updatedAt",
  Expense: "updatedAt",
  Split: "updatedAt",
  ReceiptLineItem: "updatedAt",
  Settlement: "updatedAt",
  Budget: "updatedAt",
  RecurringSeries: "updatedAt",
  Tag: "updatedAt",
  ExpenseTag: null,
  ShoppingList: "updatedAt",
  ShoppingListItem: "updatedAt",
  LedgerTransaction: "updatedAt",
  LedgerEntry: "createdAt",
} as const;

export class UnknownSourceVersionError extends Error {
  constructor(readonly migration: string) {
    super(`versión de killbill desconocida: ${migration || "(sin migraciones)"}`);
    this.name = "UnknownSourceVersionError";
  }
}

export class MissingDriverError extends Error {
  constructor() {
    super(
      "Esta imagen no incluye el cliente de MySQL. Ejecuta la importación con la imagen de importación " +
        "(docker build --target importer -f docker/Dockerfile -t fogarr:importer .).",
    );
    this.name = "MissingDriverError";
  }
}

type Raw = Record<string, unknown>;
const str = (value: unknown): string => String(value);
const optStr = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const int = (value: unknown): number => parseInteger(value) ?? 0;

/** Convierte las filas crudas del origen en la instantánea tipada. Pura (se prueba sin MySQL). */
export function toSnapshot(raw: Record<string, Raw[]>, fingerprint: SourceSnapshot["fingerprint"]): SourceSnapshot {
  const rows = (table: string) => raw[table] ?? [];
  return {
    fingerprint,
    users: rows("User").map((r) => ({
      id: str(r["id"]),
      name: str(r["name"]),
      email: optStr(r["email"]),
      avatar: optStr(r["avatar"]),
      password: optStr(r["password"]),
      isAdmin: parseBoolean(r["isAdmin"]),
      isGuest: parseBoolean(r["isGuest"]),
      upgradedAt: parseInstantOrNull(r["upgradedAt"]),
      createdAt: parseInstant(r["createdAt"]),
    })),
    couples: rows("Couple").map((r) => ({
      id: str(r["id"]),
      name: optStr(r["name"]),
      type: str(r["type"]),
      status: str(r["status"]),
      archivedAt: parseInstantOrNull(r["archivedAt"]),
      expiresAt: parseInstantOrNull(r["expiresAt"]),
      createdById: optStr(r["createdById"]),
      createdAt: parseInstant(r["createdAt"]),
    })),
    memberships: rows("Membership").map((r) => ({
      id: str(r["id"]),
      groupId: str(r["groupId"]),
      userId: str(r["userId"]),
      role: str(r["role"]),
      status: str(r["status"]),
      joinedAt: parseInstant(r["joinedAt"]),
      leftAt: parseInstantOrNull(r["leftAt"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    categories: rows("Category").map((r) => ({
      id: str(r["id"]),
      key: str(r["key"]),
      label: str(r["label"]),
      labelEn: str(r["labelEn"]),
      emoji: str(r["emoji"]),
      icon: str(r["icon"]),
      hex: str(r["hex"]),
      sortOrder: int(r["sortOrder"]),
      isSystem: parseBoolean(r["isSystem"]),
      groupId: optStr(r["groupId"]),
      ownerId: optStr(r["ownerId"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    expenses: rows("Expense").map((r) => ({
      id: str(r["id"]),
      description: str(r["description"]),
      amount: parseCents(r["amount"]),
      date: parseInstant(r["date"]),
      categoryId: optStr(r["categoryId"]),
      receiptUrl: optStr(r["receiptUrl"]),
      visibility: str(r["visibility"]),
      splitStrategy: optStr(r["splitStrategy"]),
      notes: optStr(r["notes"]),
      importFingerprint: optStr(r["importFingerprint"]),
      paidById: str(r["paidById"]),
      createdById: optStr(r["createdById"]),
      ownerId: str(r["ownerId"]),
      coupleId: optStr(r["coupleId"]),
      settlementId: optStr(r["settlementId"]),
      seriesId: optStr(r["seriesId"]),
      currency: str(r["currency"]),
      minorUnit: int(r["minorUnit"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    splits: rows("Split").map((r) => ({
      id: str(r["id"]),
      expenseId: str(r["expenseId"]),
      userId: str(r["userId"]),
      amount: parseCents(r["amount"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    lineItems: rows("ReceiptLineItem").map((r) => ({
      id: str(r["id"]),
      expenseId: str(r["expenseId"]),
      description: str(r["description"]),
      quantity: str(r["quantity"]),
      unitPrice: parseCents(r["unitPrice"]),
      lineTotal: parseCents(r["lineTotal"]),
      position: int(r["position"]),
      assignedToId: optStr(r["assignedToId"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    settlements: rows("Settlement").map((r) => ({
      id: str(r["id"]),
      date: parseInstant(r["date"]),
      fromUserId: str(r["fromUserId"]),
      toUserId: str(r["toUserId"]),
      coupleId: str(r["coupleId"]),
      amount: parseCents(r["amount"]),
      status: str(r["status"]),
      method: str(r["method"]),
      currency: str(r["currency"]),
      minorUnit: int(r["minorUnit"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    budgets: rows("Budget").map((r) => ({
      id: str(r["id"]),
      amount: parseCents(r["amount"]),
      periodStart: parseInstant(r["periodStart"]),
      periodEnd: parseInstantOrNull(r["periodEnd"]),
      periodType: str(r["periodType"]),
      categoryId: str(r["categoryId"]),
      coupleId: optStr(r["coupleId"]),
      ownerId: optStr(r["ownerId"]),
      currency: str(r["currency"]),
      minorUnit: int(r["minorUnit"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    series: rows("RecurringSeries").map((r) => ({
      id: str(r["id"]),
      description: str(r["description"]),
      amount: parseCents(r["amount"]),
      categoryId: optStr(r["categoryId"]),
      visibility: str(r["visibility"]),
      splitStrategy: optStr(r["splitStrategy"]),
      notes: optStr(r["notes"]),
      interval: str(r["interval"]),
      nextRunDate: parseInstant(r["nextRunDate"]),
      isActive: parseBoolean(r["isActive"]),
      coupleId: optStr(r["coupleId"]),
      ownerId: str(r["ownerId"]),
      paidById: str(r["paidById"]),
      templateId: optStr(r["templateId"]),
      currency: str(r["currency"]),
      minorUnit: int(r["minorUnit"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    tags: rows("Tag").map((r) => ({
      id: str(r["id"]),
      name: str(r["name"]),
      color: str(r["color"]),
      coupleId: optStr(r["coupleId"]),
      ownerId: optStr(r["ownerId"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    expenseTags: rows("ExpenseTag").map((r) => ({ expenseId: str(r["expenseId"]), tagId: str(r["tagId"]) })),
    lists: rows("ShoppingList").map((r) => ({
      id: str(r["id"]),
      name: str(r["name"]),
      description: optStr(r["description"]),
      sortOrder: int(r["sortOrder"]),
      groupId: optStr(r["groupId"]),
      ownerId: optStr(r["ownerId"]),
      createdById: optStr(r["createdById"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    listItems: rows("ShoppingListItem").map((r) => ({
      id: str(r["id"]),
      listId: str(r["listId"]),
      name: str(r["name"]),
      quantity: r["quantity"] === null || r["quantity"] === undefined ? null : int(r["quantity"]),
      unit: optStr(r["unit"]),
      note: optStr(r["note"]),
      aisle: optStr(r["aisle"]),
      checked: parseBoolean(r["checked"]),
      checkedById: optStr(r["checkedById"]),
      checkedAt: parseInstantOrNull(r["checkedAt"]),
      sortOrder: int(r["sortOrder"]),
      createdAt: parseInstant(r["createdAt"]),
      updatedAt: parseInstant(r["updatedAt"]),
    })),
    ledgerBalances: rows("LedgerBalance").map((r) => ({ groupId: str(r["groupId"]), userId: str(r["userId"]), amount: parseCents(r["amount"]) })),
  };
}

/** Consultas de lectura: columnas explícitas (las que no se migran no se leen: ni `pin`, ni `code`, ni tokens). */
const QUERIES: Record<string, string> = {
  User: "SELECT id, name, email, avatar, password, isAdmin, isGuest, upgradedAt, createdAt FROM `User` ORDER BY id",
  Couple: "SELECT id, name, type, status, archivedAt, expiresAt, createdById, createdAt FROM `Couple` ORDER BY id",
  Membership: "SELECT id, groupId, userId, role, status, joinedAt, leftAt, createdAt, updatedAt FROM `Membership` ORDER BY id",
  Category: "SELECT id, `key`, label, labelEn, emoji, icon, hex, sortOrder, isSystem, groupId, ownerId, createdAt, updatedAt FROM `Category` ORDER BY id",
  Expense:
    "SELECT id, description, CAST(amount AS CHAR) AS amount, date, categoryId, receiptUrl, visibility, splitStrategy, notes, importFingerprint, paidById, createdById, ownerId, coupleId, settlementId, seriesId, currency, minorUnit, createdAt, updatedAt FROM `Expense` ORDER BY id",
  Split: "SELECT id, expenseId, userId, CAST(amount AS CHAR) AS amount, createdAt, updatedAt FROM `Split` ORDER BY id",
  // `quantity` es DOUBLE: se lee como texto para no pasar por `float` en JavaScript.
  ReceiptLineItem:
    "SELECT id, expenseId, description, CAST(quantity AS CHAR) AS quantity, CAST(unitPrice AS CHAR) AS unitPrice, CAST(lineTotal AS CHAR) AS lineTotal, position, assignedToId, createdAt, updatedAt FROM `ReceiptLineItem` ORDER BY id",
  Settlement: "SELECT id, date, fromUserId, toUserId, coupleId, CAST(amount AS CHAR) AS amount, status, method, currency, minorUnit, createdAt, updatedAt FROM `Settlement` ORDER BY id",
  Budget: "SELECT id, CAST(amount AS CHAR) AS amount, periodStart, periodEnd, periodType, categoryId, coupleId, ownerId, currency, minorUnit, createdAt, updatedAt FROM `Budget` ORDER BY id",
  RecurringSeries:
    "SELECT id, description, CAST(amount AS CHAR) AS amount, categoryId, visibility, splitStrategy, notes, `interval`, nextRunDate, isActive, coupleId, ownerId, paidById, templateId, currency, minorUnit, createdAt, updatedAt FROM `RecurringSeries` ORDER BY id",
  Tag: "SELECT id, name, color, coupleId, ownerId, createdAt, updatedAt FROM `Tag` ORDER BY id",
  ExpenseTag: "SELECT expenseId, tagId FROM `ExpenseTag` ORDER BY expenseId, tagId",
  ShoppingList: "SELECT id, name, description, sortOrder, groupId, ownerId, createdById, createdAt, updatedAt FROM `ShoppingList` ORDER BY id",
  ShoppingListItem:
    "SELECT id, listId, name, quantity, unit, note, aisle, checked, checkedById, checkedAt, sortOrder, createdAt, updatedAt FROM `ShoppingListItem` ORDER BY id",
  LedgerBalance:
    "SELECT a.groupId, a.userId, CAST(COALESCE(SUM(e.amount), 0) AS CHAR) AS amount FROM `Account` a LEFT JOIN `LedgerEntry` e ON e.accountId = a.id GROUP BY a.groupId, a.userId ORDER BY a.groupId, a.userId",
};

/**
 * Abre el origen. `mysql2` se carga con una importación dinámica: la imagen normal no lo
 * incluye (8.1) y la herramienta termina con código 3 antes de abrir ninguna conexión.
 */
export async function createMysqlSource(url: string): Promise<ImportSource> {
  const mysql = await import("mysql2/promise").catch(() => {
    throw new MissingDriverError();
  });
  // `dateStrings`: los DATETIME(3) llegan como texto y se interpretan como UTC (Prisma escribe en UTC).
  const connection = await mysql.createConnection({ uri: url, dateStrings: true, timezone: "Z", supportBigNumbers: true, bigNumberStrings: true });
  return {
    async read(): Promise<SourceSnapshot> {
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      try {
        const select = async (sql: string) => (await connection.query(sql))[0] as Raw[];
        const [migration] = await select("SELECT migration_name FROM `_prisma_migrations` WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1");
        const lastMigration = migration ? str(migration["migration_name"]) : "";
        if (!(KNOWN_KILLBILL_MIGRATIONS as readonly string[]).includes(lastMigration)) throw new UnknownSourceVersionError(lastMigration);
        const counts: Record<string, number> = {};
        const maxUpdatedAt: Record<string, string | null> = {};
        for (const [table, column] of Object.entries(SOURCE_TABLES)) {
          const sql = column ? `SELECT COUNT(*) AS total, MAX(\`${column}\`) AS latest FROM \`${table}\`` : `SELECT COUNT(*) AS total, NULL AS latest FROM \`${table}\``;
          const [row] = await select(sql);
          counts[table] = int(row?.["total"]);
          maxUpdatedAt[table] = row?.["latest"] ? parseInstant(row["latest"]).toISOString() : null;
        }
        const raw: Record<string, Raw[]> = {};
        for (const [name, sql] of Object.entries(QUERIES)) raw[name] = await select(sql);
        return toSnapshot(raw, { lastMigration, counts, maxUpdatedAt });
      } finally {
        await connection.query("COMMIT");
      }
    },
    async close() {
      await connection.end();
    },
  };
}
