-- Gastos: lectura en segundo plano del ticket que llega por la cola de la aplicación
-- (docs/cambios/2026-12-10-gastos-ocr-al-volver.md). Especificación: docs/spec/02-gastos.md,
-- RF-GAS-75 CA2 y apartado 6.6.
--
-- La tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)`) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

-- expenses_receipt_scan_request
-- Una petición de leer EN SEGUNDO PLANO el ticket de un gasto: la crea `setReceipt` cuando la
-- foto se hizo sin conexión (`scanInBackground`) y la atiende el trabajo de la cola que
-- consume `expenses.receiptScan.requested`. Una por gasto y adjunto: repetir no lanza otra.
-- Estados: `PENDING` (en la cola) → `READING` (un trabajo la ha reclamado en `claimedAt`) →
-- `DONE` (con su lectura en `scanId`, también si falló) o `SKIPPED` (no se leyó: `skipReason`).
-- `reviewedAt`: quien hizo la foto guardó el gasto con esa lectura o la descartó.
-- El gasto es CASCADE: si se borra, la petición desaparece (y no se avisa). La lectura y el
-- miembro, SET NULL.
-- CHECK: `SKIPPED` lleva su motivo y nada más lo lleva; `DONE` lleva lectura o la perdió
-- (SET NULL), así que no se exige; intentos >= 0.
CREATE TABLE "expenses_receipt_scan_request" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    -- Adjunto del núcleo (sin clave foránea entre propietarios; lo valida el servicio).
    "attachmentId" TEXT NOT NULL,
    "requestedByMemberId" TEXT,
    -- 'PENDING' | 'READING' | 'DONE' | 'SKIPPED'
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    -- 'RECEIPT_REPLACED' | 'REQUESTER_GONE' | 'OCR_NOT_CONFIGURED' | 'RATE_LIMITED' |
    -- 'ATTACHMENT_MISSING' | 'HOUSEHOLD_NOT_ACTIVE'
    "skipReason" TEXT,
    "scanId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMPTZ(3),
    "reviewedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_receipt_scan_request_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_receipt_scan_request_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_receipt_scan_request_status_check" CHECK ("status" IN ('PENDING', 'READING', 'DONE', 'SKIPPED')),
    CONSTRAINT "expenses_receipt_scan_request_skip_check" CHECK (("status" = 'SKIPPED') = ("skipReason" IS NOT NULL)),
    CONSTRAINT "expenses_receipt_scan_request_attempts_check" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "expenses_receipt_scan_request_householdId_expenseId_attachmentId_key" ON "expenses_receipt_scan_request" ("householdId", "expenseId", "attachmentId");
CREATE INDEX "expenses_receipt_scan_request_householdId_scanId_idx" ON "expenses_receipt_scan_request" ("householdId", "scanId");
ALTER TABLE "expenses_receipt_scan_request" ADD CONSTRAINT "expenses_receipt_scan_request_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_scan_request" ADD CONSTRAINT "expenses_receipt_scan_request_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_scan_request" ADD CONSTRAINT "expenses_receipt_scan_request_scanId_fkey" FOREIGN KEY ("householdId", "scanId") REFERENCES "expenses_receipt_scan" ("householdId", "id") ON DELETE SET NULL ("scanId") ON UPDATE CASCADE;
ALTER TABLE "expenses_receipt_scan_request" ADD CONSTRAINT "expenses_receipt_scan_request_requestedByMemberId_fkey" FOREIGN KEY ("householdId", "requestedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("requestedByMemberId") ON UPDATE CASCADE;
CREATE POLICY "expenses_receipt_scan_request_household_isolation" ON "expenses_receipt_scan_request"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
