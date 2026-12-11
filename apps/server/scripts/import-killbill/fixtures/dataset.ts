// Datos INVENTADOS de killbill para las pruebas del importador (8.6, «Prueba automatizada»).
// Ningún dato procede de una instancia real. Filas tal como las devuelve MySQL con
// `dateStrings` (instantes «AAAA-MM-DD hh:mm:ss.mmm» en UTC) y en el orden de las tablas.
//
// Cubre lo que pide la especificación: un espacio de dos (con `joinedAt` idéntico y
// `Membership.id` al revés que los `userId`), uno de cuatro con un miembro `LEFT` que pagó,
// un efímero activo con un invitado, un gasto antiguo sin partes de importe impar, un ticket
// por líneas con descuento negativo y un `receiptUrl` cuyo fichero falta, otro cuyas partes
// de killbill no reproduce el reparto por líneas de fogarr (A-ITEMIZED-AS-CUSTOM), liquidaciones en
// los tres estados y una de 0 €, un gasto compartido con categoría personal, uno sin
// categoría, uno cuyo `splitStrategy` contradice sus partes, etiquetas que solo difieren en
// mayúsculas (personales repetidas, y una personal usada en un hogar compartido que ya tiene
// otra con el mismo nombre normalizado), una serie mensual con plantilla
// desigual (cuyas dos instancias comparten la foto del ticket), presupuestos de varios meses
// de una categoría, una lista con las nueve claves de pasillo y, para la fase 6, un ticket
// PNG presente y otro que no se puede descodificar.

/** Ficheros de tickets que la prueba de integración escribe en la copia de `uploads` (fase 6). */
export const RECEIPT_JPEG = "7b0c2f4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.jpg";
export const RECEIPT_PNG = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a.png";
export const RECEIPT_BROKEN = "0f1e2d3c-4b5a-4968-8776-655443322110.jpg";

/** Contraseña inventada de todos los usuarios de prueba con cuenta. */
export const TEST_PASSWORD = "prueba-killbill-2026";
/** bcrypt (coste 10) de `TEST_PASSWORD`, como los que guarda killbill. */
export const TEST_PASSWORD_HASH = "$2b$10$ZmV.FU/g/O6AKbfMBgKD6e0sbZ9pLr3sARytPUuGqJhK6sJPvEpSi";
/** Instante «ahora» fijo de las pruebas (decide qué presupuesto queda como regla indefinida). */
export const TEST_NOW = new Date("2026-12-10T10:00:00.000Z");
export const LAST_MIGRATION = "20260711130000_remove_list_bridge_add_aisle";

export type RawRow = Record<string, string | number | null>;
export type RawDataset = Record<string, RawRow[]>;

const t = (value: string) => `${value}.000`;
const FINGERPRINT = "a".repeat(64);

export function user(id: string, name: string, email: string | null, extra: Partial<RawRow> = {}): RawRow {
  return { id, name, email, pin: null, avatar: null, password: email ? TEST_PASSWORD_HASH : null, createdAt: t("2025-01-01 09:00:00"), isAdmin: 0, isGuest: 0, upgradedAt: null, ...extra };
}

export function category(id: string, key: string, label: string, emoji: string, icon: string, hex: string, extra: Partial<RawRow> = {}): RawRow {
  return { id, key, label, labelEn: label, emoji, icon, color: "text-x", bgColor: "bg-x", hex, sortOrder: 0, isSystem: 0, groupId: null, ownerId: null, createdAt: t("2025-01-01 00:00:00"), updatedAt: t("2025-01-01 00:00:00"), ...extra };
}

export function expense(id: string, amount: number, paidById: string, coupleId: string | null, date: string, extra: Partial<RawRow> = {}): RawRow {
  return {
    id,
    description: `Gasto ${id}`,
    amount,
    date: t(date),
    paidById,
    coupleId,
    receiptUrl: null,
    settlementId: null,
    notes: null,
    visibility: coupleId ? "SHARED" : "PERSONAL",
    ownerId: paidById,
    createdAt: t(date),
    updatedAt: t(date),
    currency: "EUR",
    minorUnit: 2,
    splitStrategy: "EQUAL",
    categoryId: "kc_food",
    seriesId: null,
    importFingerprint: null,
    createdById: paidById,
    ...extra,
  };
}

export const split = (expenseId: string, userId: string, amount: number): RawRow => ({ id: `s_${expenseId}_${userId}`, amount, expenseId, userId, createdAt: t("2025-01-01 00:00:00"), updatedAt: t("2025-01-01 00:00:00") });

export function membership(id: string, groupId: string, userId: string, role: string, joinedAt: string, extra: Partial<RawRow> = {}): RawRow {
  return { id, groupId, userId, role, status: "ACTIVE", joinedAt: t(joinedAt), leftAt: null, createdAt: t(joinedAt), updatedAt: t(joinedAt), guestTokenHash: null, ...extra };
}

export function line(id: string, expenseId: string, description: string, quantity: number, unitPrice: number, lineTotal: number, position: number, assignedToId: string | null): RawRow {
  return { id, expenseId, description, quantity, unitPrice, lineTotal, position, assignedToId, createdAt: t("2026-02-01 12:00:00"), updatedAt: t("2026-02-01 12:00:00") };
}

function item(id: string, listId: string, name: string, aisle: string | null, extra: Partial<RawRow> = {}): RawRow {
  return { id, listId, name, quantity: null, unit: null, note: null, checked: 0, checkedById: null, checkedAt: null, sortOrder: 0, createdAt: t("2026-03-01 10:00:00"), updatedAt: t("2026-03-01 10:00:00"), aisle, ...extra };
}

/** Dataset base (sin libro mayor: lo añade `withKillbillLedger`). */
export function baseDataset(): RawDataset {
  return {
    User: [
      user("u_ana", "Ana", " Ana@Example.TEST ", { isAdmin: 1, avatar: "🦊" }),
      user("u_bea", "Bea", "bea@example.test", { avatar: "/uploads/avatar-bea.png" }),
      user("u_carl", "Carlos", "carl@example.test"),
      user("u_dani", "Dani", "dani@example.test"),
      user("u_fran", "Fran", "fran@example.test"),
      user("u_gina", "Gina", null, { isGuest: 1 }),
      user("u_hugo", "Hugo", "hugo@example.test", { password: null }),
    ],
    Couple: [
      { id: "c_pareja", name: "Casa", code: "codigo-1", createdAt: t("2025-02-01 10:00:00"), archivedAt: null, createdById: "u_ana", expiresAt: null, status: "ACTIVE", type: "COUPLE" },
      { id: "c_pisokb", name: "Piso compartido", code: "codigo-2", createdAt: t("2025-03-01 10:00:00"), archivedAt: null, createdById: "u_carl", expiresAt: null, status: "ACTIVE", type: "GROUP" },
      { id: "c_viaje", name: null, code: "codigo-3", createdAt: t("2026-06-01 10:00:00"), archivedAt: null, createdById: "u_carl", expiresAt: t("2026-08-01 00:00:00"), status: "ACTIVE", type: "EPHEMERAL" },
    ],
    Membership: [
      // Mismo `joinedAt`; `mb_2` (Ana) ordena DESPUÉS de `mb_1` (Bea) por id, pero ANTES por userId.
      membership("mb_2", "c_pareja", "u_ana", "OWNER", "2025-02-01 10:00:00"),
      membership("mb_1", "c_pareja", "u_bea", "MEMBER", "2025-02-01 10:00:00"),
      membership("mp_ana", "c_pisokb", "u_ana", "ADMIN", "2025-03-01 10:00:00"),
      membership("mp_carl", "c_pisokb", "u_carl", "OWNER", "2025-03-02 10:00:00"),
      membership("mp_dani", "c_pisokb", "u_dani", "MEMBER", "2025-03-03 10:00:00"),
      membership("mp_fran", "c_pisokb", "u_fran", "MEMBER", "2025-03-04 10:00:00", { status: "LEFT", leftAt: t("2025-09-01 10:00:00") }),
      membership("mv_carl", "c_viaje", "u_carl", "OWNER", "2026-06-01 10:00:00"),
      membership("mv_gina", "c_viaje", "u_gina", "GUEST", "2026-06-02 10:00:00"),
    ],
    Category: [
      category("kc_food", "food", "Comida", "🍔", "Utensils", "#fb923c", { isSystem: 1 }),
      category("kc_other", "other", "Otros", "📦", "Package", "#9ca3af", { isSystem: 1 }),
      category("kc_hobby", "hobbies", "Aficiones", "🎸", "Music", "#8b5cf6", { ownerId: "u_ana" }),
      // Icono y color fuera de los registros de fogarr: A-CATEGORY-STYLE.
      category("kc_clean", "limpieza", "Limpieza", "🧹", "Brush", "#123456", { groupId: "c_pisokb" }),
    ],
    Expense: [
      // Antiguo, sin partes e impar: se materializa a partes iguales (501 / 500).
      expense("e_old", 1001, "u_ana", "c_pareja", "2025-03-10 12:00:00", { splitStrategy: null }),
      // Compartido con categoría PERSONAL de Ana: A-CROSS-REF y clon.
      expense("e_catpers", 2000, "u_bea", "c_pareja", "2025-04-02 12:00:00", { categoryId: "kc_hobby" }),
      // Sin categoría; 23:30 UTC = día siguiente en Madrid.
      expense("e_nocat", 1500, "u_ana", "c_pareja", "2025-04-30 23:30:00", { categoryId: null }),
      // `splitStrategy` EQUAL que contradice sus partes (700 / 300): A-STRATEGY-CHANGED.
      // Su foto empieza como un JPEG pero no se puede descodificar: A-RECEIPT-TYPE en la fase 6.
      expense("e_strategy", 1000, "u_ana", "c_pareja", "2025-05-05 12:00:00", { receiptUrl: `/uploads/${RECEIPT_BROKEN}` }),
      expense("e_odd", 1000, "u_carl", "c_pisokb", "2025-04-01 12:00:00"),
      // Pagado por un miembro que después se fue (LEFT).
      expense("e_fran", 4000, "u_fran", "c_pisokb", "2025-05-01 12:00:00", { categoryId: "kc_clean" }),
      // Ticket por líneas con descuento negativo y fichero ausente.
      expense("e_ticket", 2500, "u_ana", "c_pisokb", "2026-02-01 12:00:00", { splitStrategy: "ITEMIZED", receiptUrl: "/uploads/no-existe.jpg" }),
      // Ticket por líneas cuyas partes (400 / 1000) NO salen del reparto por líneas de fogarr
      // (300 de Carlos y 900 de Dani más 200 sin desglosar → 350 / 1050): A-ITEMIZED-AS-CUSTOM.
      // Su foto es un PNG que sí está (fase 6: se copia como WebP con miniatura).
      expense("e_ticket_kb", 1400, "u_carl", "c_pisokb", "2026-03-01 12:00:00", { splitStrategy: "ITEMIZED", receiptUrl: `/uploads/${RECEIPT_PNG}` }),
      // Serie mensual con plantilla desigual y una instancia posterior. Las dos comparten la
      // foto del contrato (killbill copia `receiptUrl` a cada instancia): un adjunto y dos enlaces.
      expense("e_alq", 1000, "u_carl", "c_pisokb", "2026-11-01 12:00:00", { splitStrategy: "CUSTOM", seriesId: "rs_alq", description: "Alquiler trastero", receiptUrl: `/uploads/${RECEIPT_JPEG}` }),
      expense("e_alq2", 1000, "u_carl", "c_pisokb", "2026-12-01 12:00:00", { splitStrategy: "CUSTOM", seriesId: "rs_alq", description: "Alquiler trastero", receiptUrl: `/uploads/${RECEIPT_JPEG}` }),
      expense("e_viaje", 3000, "u_gina", "c_viaje", "2026-06-10 12:00:00", { ownerId: "u_carl", createdById: "u_carl" }),
      // Personales de Ana: uno con etiquetas y huella; otro pagado por otra persona (A-PERSONAL-PAYER).
      expense("e_pers1", 900, "u_ana", null, "2026-01-15 12:00:00", { importFingerprint: FINGERPRINT, splitStrategy: null }),
      expense("e_pers2", 450, "u_bea", null, "2026-01-16 12:00:00", { ownerId: "u_ana", createdById: "u_ana", splitStrategy: null }),
    ],
    Split: [
      split("e_catpers", "u_ana", 1000),
      split("e_catpers", "u_bea", 1000),
      split("e_nocat", "u_ana", 750),
      split("e_nocat", "u_bea", 750),
      split("e_strategy", "u_ana", 700),
      split("e_strategy", "u_bea", 300),
      split("e_odd", "u_ana", 334),
      split("e_odd", "u_carl", 333),
      split("e_odd", "u_dani", 333),
      split("e_fran", "u_ana", 1000),
      split("e_fran", "u_carl", 1000),
      split("e_fran", "u_dani", 1000),
      split("e_fran", "u_fran", 1000),
      split("e_ticket", "u_carl", 200),
      split("e_ticket", "u_dani", 2300),
      split("e_ticket_kb", "u_carl", 400),
      split("e_ticket_kb", "u_dani", 1000),
      split("e_alq", "u_ana", 500),
      split("e_alq", "u_carl", 300),
      split("e_alq", "u_dani", 200),
      split("e_alq2", "u_ana", 500),
      split("e_alq2", "u_carl", 300),
      split("e_alq2", "u_dani", 200),
      split("e_viaje", "u_carl", 1500),
      split("e_viaje", "u_gina", 1500),
    ],
    ReceiptLineItem: [
      line("li_1", "e_ticket", "Leche", 2, 150, 300, 0, "u_carl"),
      line("li_2", "e_ticket", "Vino", 1.5, 1600, 2400, 1, "u_dani"),
      // Descuento negativo asignado a alguien sin pertenencia: A-LINE-ASSIGNEE.
      line("li_3", "e_ticket", "Descuento", 1, -200, -200, 2, "u_hugo"),
      line("li_4", "e_ticket_kb", "Pan", 1, 300, 300, 0, "u_carl"),
      line("li_5", "e_ticket_kb", "Queso", 1, 900, 900, 1, "u_dani"),
    ],
    Settlement: [
      { id: "st_pend", date: t("2025-06-01 12:00:00"), fromUserId: "u_bea", toUserId: "u_ana", amount: 500, status: "PENDING", method: "BIZUM", coupleId: "c_pareja", createdAt: t("2025-06-01 12:00:00"), updatedAt: t("2025-06-01 12:00:00"), currency: "EUR", minorUnit: 2 },
      { id: "st_conf", date: t("2025-06-02 12:00:00"), fromUserId: "u_bea", toUserId: "u_ana", amount: 300, status: "CONFIRMED", method: "CASH", coupleId: "c_pareja", createdAt: t("2025-06-02 12:00:00"), updatedAt: t("2025-06-03 12:00:00"), currency: "EUR", minorUnit: 2 },
      { id: "st_rej", date: t("2025-06-04 12:00:00"), fromUserId: "u_ana", toUserId: "u_bea", amount: 200, status: "REJECTED", method: "TRANSFER", coupleId: "c_pareja", createdAt: t("2025-06-04 12:00:00"), updatedAt: t("2025-06-05 12:00:00"), currency: "EUR", minorUnit: 2 },
      { id: "st_zero", date: t("2025-06-06 12:00:00"), fromUserId: "u_bea", toUserId: "u_ana", amount: 0, status: "CONFIRMED", method: "CASH", coupleId: "c_pareja", createdAt: t("2025-06-06 12:00:00"), updatedAt: t("2025-06-06 12:00:00"), currency: "EUR", minorUnit: 2 },
      { id: "st_piso", date: t("2025-10-01 12:00:00"), fromUserId: "u_dani", toUserId: "u_fran", amount: 1000, status: "CONFIRMED", method: "BIZUM", coupleId: "c_pisokb", createdAt: t("2025-10-01 12:00:00"), updatedAt: t("2025-10-01 12:00:00"), currency: "EUR", minorUnit: 2 },
    ],
    Budget: [
      { id: "b_oct", amount: 30000, coupleId: "c_pareja", ownerId: null, createdAt: t("2026-10-01 08:00:00"), updatedAt: t("2026-10-01 08:00:00"), currency: "EUR", minorUnit: 2, categoryId: "kc_food", periodStart: t("2026-10-01 00:00:00"), periodEnd: t("2026-10-31 23:59:59"), periodType: "MONTH" },
      { id: "b_nov", amount: 32000, coupleId: "c_pareja", ownerId: null, createdAt: t("2026-11-01 08:00:00"), updatedAt: t("2026-11-01 08:00:00"), currency: "EUR", minorUnit: 2, categoryId: "kc_food", periodStart: t("2026-11-01 00:00:00"), periodEnd: t("2026-11-30 23:59:59"), periodType: "MONTH" },
      { id: "b_dic", amount: 35000, coupleId: "c_pareja", ownerId: null, createdAt: t("2026-12-01 08:00:00"), updatedAt: t("2026-12-01 08:00:00"), currency: "EUR", minorUnit: 2, categoryId: "kc_food", periodStart: t("2026-12-01 00:00:00"), periodEnd: null, periodType: "MONTH" },
      { id: "b_week", amount: 5000, coupleId: null, ownerId: "u_ana", createdAt: t("2026-12-01 08:00:00"), updatedAt: t("2026-12-01 08:00:00"), currency: "EUR", minorUnit: 2, categoryId: "kc_hobby", periodStart: t("2026-12-01 00:00:00"), periodEnd: null, periodType: "WEEK" },
    ],
    RecurringSeries: [
      { id: "rs_alq", description: "Alquiler trastero", amount: 1000, categoryId: "kc_food", visibility: "SHARED", splitStrategy: "CUSTOM", notes: null, interval: "monthly", nextRunDate: t("2027-01-01 12:00:00"), coupleId: "c_pisokb", ownerId: "u_carl", paidById: "u_carl", currency: "EUR", minorUnit: 2, createdAt: t("2026-11-01 12:00:00"), updatedAt: t("2026-12-01 12:00:00"), isActive: 1, templateId: "e_alq" },
    ],
    Tag: [
      { id: "tg_cafe1", name: "Café", color: "#8b5cf6", coupleId: "c_pareja", createdAt: t("2025-02-02 10:00:00"), updatedAt: t("2025-02-02 10:00:00"), ownerId: null },
      // Personal de Ana usada en un gasto compartido: se resuelve por nombre a `tg_cafe1` (3.5). En
      // un mismo espacio killbill no admite «Café» y «CAFÉ»: su colación ignora mayúsculas y tildes.
      { id: "tg_cafe2", name: "CAFÉ ", color: "#10b981", coupleId: null, createdAt: t("2025-02-03 10:00:00"), updatedAt: t("2025-02-03 10:00:00"), ownerId: "u_ana" },
      { id: "tg_viaje1", name: "Viaje", color: "#8b5cf6", coupleId: null, createdAt: t("2025-02-02 10:00:00"), updatedAt: t("2025-02-02 10:00:00"), ownerId: "u_ana" },
      { id: "tg_viaje2", name: "viaje", color: "#8b5cf6", coupleId: null, createdAt: t("2025-02-04 10:00:00"), updatedAt: t("2025-02-04 10:00:00"), ownerId: "u_ana" },
    ],
    ExpenseTag: [
      { expenseId: "e_catpers", tagId: "tg_cafe1" },
      { expenseId: "e_catpers", tagId: "tg_cafe2" },
      { expenseId: "e_pers1", tagId: "tg_viaje1" },
      { expenseId: "e_pers1", tagId: "tg_viaje2" },
    ],
    ShoppingList: [
      { id: "sl_compra", name: "Compra semanal", description: null, sortOrder: 0, groupId: "c_pisokb", ownerId: null, createdById: "u_carl", createdAt: t("2026-03-01 10:00:00"), updatedAt: t("2026-03-01 10:00:00") },
      { id: "sl_ana", name: "Mis cosas", description: "Personal", sortOrder: 1, groupId: null, ownerId: "u_ana", createdById: "u_ana", createdAt: t("2026-03-01 10:00:00"), updatedAt: t("2026-03-01 10:00:00") },
    ],
    ShoppingListItem: [
      item("it_1", "sl_compra", "Manzanas", "fruta_verdura", { quantity: 6 }),
      item("it_2", "sl_compra", "Leche", "lacteos", { quantity: 2, unit: "l" }),
      item("it_3", "sl_compra", "Pollo", "carne_pescado"),
      item("it_4", "sl_compra", "Pan", "panaderia", { checked: 1, checkedById: "u_carl", checkedAt: t("2026-03-02 10:00:00") }),
      item("it_5", "sl_compra", "Helado", "congelados"),
      item("it_6", "sl_compra", "Arroz", "despensa"),
      item("it_7", "sl_compra", "Agua", "bebidas"),
      item("it_8", "sl_compra", "Lejía", "drogueria"),
      item("it_9", "sl_compra", "Pilas", "otros", { note: "AA" }),
      item("it_10", "sl_compra", "Sin pasillo", null),
      item("it_11", "sl_ana", "Cuerdas", "desconocido"),
      item("it_12", "sl_ana", "Púas", null, { quantity: 0 }),
    ],
  };
}

/**
 * Añade el libro mayor de killbill COHERENTE con su fórmula (`Account`, `LedgerTransaction`,
 * `LedgerEntry`), como lo escribe killbill: por gasto, pagador +importe y cada parte
 * −parte (sin partes, a partes iguales entre los activos por `(joinedAt, userId)`); por
 * liquidación confirmada de importe > 0, deudor +importe y receptor −importe.
 */
export function withKillbillLedger(data: RawDataset): RawDataset {
  const accounts = new Map<string, RawRow>();
  const transactions: RawRow[] = [];
  const entries: RawRow[] = [];
  const created = t("2026-01-01 00:00:00");
  const account = (groupId: string, userId: string) => {
    const id = `acc_${groupId}_${userId}`;
    if (!accounts.has(id)) accounts.set(id, { id, groupId, userId, createdAt: created, updatedAt: created });
    return id;
  };
  const post = (id: string, groupId: string, kind: string, amount: number, refs: Partial<RawRow>, parts: Map<string, number>) => {
    transactions.push({ id, groupId, kind, dedupeKey: id, amount, postedAt: created, expenseId: null, settlementId: null, createdAt: created, updatedAt: created, ...refs });
    for (const [userId, cents] of parts) if (cents !== 0) entries.push({ id: `${id}_${userId}`, transactionId: id, accountId: account(groupId, userId), amount: cents, createdAt: created });
  };
  const active = (groupId: string) =>
    (data["Membership"] ?? [])
      .filter((row) => row["groupId"] === groupId && row["status"] === "ACTIVE")
      .sort((a, b) => String(a["joinedAt"]).localeCompare(String(b["joinedAt"])) || String(a["userId"]).localeCompare(String(b["userId"])))
      .map((row) => String(row["userId"]));
  for (const row of data["Expense"] ?? []) {
    const groupId = row["coupleId"] as string | null;
    if (!groupId) continue;
    const amount = Number(row["amount"]);
    const parts = new Map<string, number>();
    const add = (userId: string, cents: number) => parts.set(userId, (parts.get(userId) ?? 0) + cents);
    add(String(row["paidById"]), amount);
    const splits = (data["Split"] ?? []).filter((split) => split["expenseId"] === row["id"]);
    if (splits.length > 0) {
      for (const split of splits) add(String(split["userId"]), -Number(split["amount"]));
    } else {
      const users = active(groupId);
      const base = Math.floor(amount / users.length);
      users.forEach((userId, index) => add(userId, -(base + (index < amount - base * users.length ? 1 : 0))));
    }
    post(`kx_${String(row["id"])}`, groupId, "EXPENSE", amount, { expenseId: row["id"] as string }, parts);
  }
  for (const row of data["Settlement"] ?? []) {
    const amount = Number(row["amount"]);
    if (row["status"] !== "CONFIRMED" || amount === 0 || row["fromUserId"] === row["toUserId"]) continue;
    post(`ks_${String(row["id"])}`, String(row["coupleId"]), "SETTLEMENT", amount, { settlementId: row["id"] as string }, new Map([[String(row["fromUserId"]), amount], [String(row["toUserId"]), -amount]]));
  }
  return { ...data, Account: [...accounts.values()], LedgerTransaction: transactions, LedgerEntry: entries };
}

/** Saldos del libro por (espacio, usuario), como los devuelve la consulta `LedgerBalance` del origen. */
export function ledgerBalanceRows(data: RawDataset): RawRow[] {
  const accounts = new Map((data["Account"] ?? []).map((row) => [String(row["id"]), row]));
  const totals = new Map<string, RawRow>();
  for (const account of accounts.values()) totals.set(String(account["id"]), { groupId: account["groupId"] as string, userId: account["userId"] as string, amount: 0 });
  for (const entry of data["LedgerEntry"] ?? []) {
    const row = totals.get(String(entry["accountId"]));
    if (row) row["amount"] = Number(row["amount"]) + Number(entry["amount"]);
  }
  return [...totals.values()];
}

export function testDataset(): RawDataset {
  return withKillbillLedger(baseDataset());
}
