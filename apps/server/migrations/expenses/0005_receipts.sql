-- Gastos, tercera rebanada (docs/cambios/2026-12-10-gastos-ticket-ocr.md): desglose del
-- ticket, asignación de líneas a personas y lecturas de OCR.
-- Especificación: docs/spec/02-gastos.md, apartados 3.3 y 4.2.
--
-- Cada tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)`) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

-- expenses_expense: imagen del ticket
-- Identificador del adjunto del núcleo enlazado al gasto con `role: "receipt"`. Sin clave
-- foránea (es de otro propietario): el servicio lo valida con `@/core/attachments` y lo
-- escribe en la misma transacción que el enlace. Sirve al filtro «con ticket» (RF-GAS-07)
-- sin leer tablas del núcleo.
ALTER TABLE "expenses_expense" ADD COLUMN "receiptAttachmentId" TEXT;

-- expenses_receipt_line_item
-- Una línea del desglose de un ticket (RF-GAS-25). Importes en céntimos CON SIGNO (los
-- descuentos son líneas negativas); no se impone total = cantidad × precio. `quantity` no
-- interviene en cálculos de dinero. Al editar, las líneas se reemplazan enteras.
-- CHECK: position >= 0; quantity > 0; importes dentro de ±99 999 999 céntimos.
CREATE TABLE "expenses_receipt_line_item" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    -- Orden en el ticket, desde 0.
    "position" INTEGER NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "quantity" NUMERIC(10, 3) NOT NULL DEFAULT 1,
    "unitPriceCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_receipt_line_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_receipt_line_item_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_receipt_line_item_position_check" CHECK ("position" >= 0),
    CONSTRAINT "expenses_receipt_line_item_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "expenses_receipt_line_item_amounts_check" CHECK ("unitPriceCents" BETWEEN -99999999 AND 99999999 AND "totalCents" BETWEEN -99999999 AND 99999999)
);
CREATE INDEX "expenses_receipt_line_item_householdId_expenseId_position_idx" ON "expenses_receipt_line_item" ("householdId", "expenseId", "position");
ALTER TABLE "expenses_receipt_line_item" ADD CONSTRAINT "expenses_receipt_line_item_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_line_item" ADD CONSTRAINT "expenses_receipt_line_item_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_receipt_line_item_household_isolation" ON "expenses_receipt_line_item"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_receipt_line_assignee
-- A quién está asignada una línea (RF-GAS-26): un subconjunto de los participantes del
-- gasto. Sin filas = línea común. El miembro es RESTRICT: quien figura en un desglose no se
-- borra (un ex miembro conserva su fila).
CREATE TABLE "expenses_receipt_line_assignee" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_receipt_line_assignee_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expenses_receipt_line_assignee_lineItemId_memberId_key" ON "expenses_receipt_line_assignee" ("lineItemId", "memberId");
CREATE INDEX "expenses_receipt_line_assignee_householdId_lineItemId_idx" ON "expenses_receipt_line_assignee" ("householdId", "lineItemId");
CREATE INDEX "expenses_receipt_line_assignee_householdId_memberId_idx" ON "expenses_receipt_line_assignee" ("householdId", "memberId");
ALTER TABLE "expenses_receipt_line_assignee" ADD CONSTRAINT "expenses_receipt_line_assignee_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_line_assignee" ADD CONSTRAINT "expenses_receipt_line_assignee_lineItemId_fkey" FOREIGN KEY ("householdId", "lineItemId") REFERENCES "expenses_receipt_line_item" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_line_assignee" ADD CONSTRAINT "expenses_receipt_line_assignee_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_receipt_line_assignee_household_isolation" ON "expenses_receipt_line_assignee"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

CREATE TYPE "expenses_receipt_scan_status" AS ENUM ('SUCCEEDED', 'PARTIAL', 'EMPTY', 'FAILED');

-- expenses_receipt_scan
-- Una lectura de ticket por OCR (RF-GAS-30): qué proveedor y modelo respondieron, los
-- intentos fallidos, la duración, el estado y el resultado validado (en céntimos).
-- `attachmentId` es un adjunto del núcleo (sin clave foránea entre propietarios; lo valida
-- el servicio). `expenseId` se rellena al guardar el gasto y se anula si se borra.
-- `rawResponse` es el texto original del modelo: contiene el ticket, no sale por la API y
-- se anula a los 30 días. `attempts` no lleva nada del ticket: solo proveedor, modelo,
-- resultado, código y duración.
-- CHECK: una lectura fallida lleva su código y no tiene proveedor; una correcta, al revés.
CREATE TABLE "expenses_receipt_scan" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "expenseId" TEXT,
    "status" "expenses_receipt_scan_status" NOT NULL,
    -- 'PROVIDER_ERROR' | 'TIMEOUT' | 'INVALID_RESPONSE'
    "failureCode" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "attempts" JSONB NOT NULL DEFAULT '[]',
    "durationMs" INTEGER NOT NULL,
    "result" JSONB,
    "rawResponse" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_receipt_scan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_receipt_scan_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_receipt_scan_duration_check" CHECK ("durationMs" >= 0),
    CONSTRAINT "expenses_receipt_scan_failure_check" CHECK (("status" = 'FAILED') = ("failureCode" IS NOT NULL) AND ("status" = 'FAILED') = ("provider" IS NULL))
);
CREATE INDEX "expenses_receipt_scan_householdId_createdAt_idx" ON "expenses_receipt_scan" ("householdId", "createdAt" DESC);
CREATE INDEX "expenses_receipt_scan_householdId_expenseId_idx" ON "expenses_receipt_scan" ("householdId", "expenseId");
CREATE INDEX "expenses_receipt_scan_householdId_createdByMemberId_idx" ON "expenses_receipt_scan" ("householdId", "createdByMemberId");
ALTER TABLE "expenses_receipt_scan" ADD CONSTRAINT "expenses_receipt_scan_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_scan" ADD CONSTRAINT "expenses_receipt_scan_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE SET NULL ("expenseId") ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_scan" ADD CONSTRAINT "expenses_receipt_scan_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "expenses_receipt_scan_household_isolation" ON "expenses_receipt_scan"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
