-- Agenda de contactos y archivador de documentos del hogar (docs/spec/01-nucleo.md,
-- RF-NUC-75, RF-NUC-76, RF-NUC-165 a RF-NUC-167 y apartado 4.5;
-- docs/cambios/2026-12-20-contactos-y-archivador.md).
--
-- Dos tablas de hogar. Un módulo que enlaza un contacto guarda `<papel>ContactId` con clave
-- compuesta hacia `core_contact ("householdId", "id")` y `ON DELETE SET NULL (<columna>)`: borrar
-- un contacto deja vacías sus referencias sin romper ninguna. Los ficheros de un documento son
-- adjuntos del núcleo (`core_attachment_link` hacia `core`/`document`, rol `document`): aquí no
-- se guarda ninguna ruta ni copia de fichero.
--
-- `searchText` es el texto en minúsculas y sin diacríticos (`normalizeText` de
-- `@fogarr/core/lib/text`) que escribe el servicio: la búsqueda es una subcadena sobre él, sin
-- extensiones de PostgreSQL.

-- core_contact
CREATE TABLE "core_contact" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- Catálogo cerrado de `packages/core/src/kernel/contact-kinds.ts`; lo valida el servicio.
    "kinds" TEXT[] NOT NULL,
    "contactName" TEXT,
    "phone" TEXT,
    "phoneAlt" TEXT,
    "emergencyPhone" TEXT,
    "email" TEXT,
    "website" TEXT,
    "address" TEXT,
    "taxId" TEXT,
    "openingHours" TEXT,
    "notes" TEXT,
    "rating" INTEGER,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    -- Nombre y persona de contacto normalizados, para buscar.
    "searchText" TEXT NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_contact_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_contact_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "core_contact_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "core_contact_kinds_check" CHECK (cardinality("kinds") >= 1),
    CONSTRAINT "core_contact_rating_check" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5)
);
CREATE INDEX "core_contact_householdId_archivedAt_name_idx" ON "core_contact" ("householdId", "archivedAt", "name");
CREATE INDEX "core_contact_kinds_idx" ON "core_contact" USING GIN ("kinds");
ALTER TABLE "core_contact" ADD CONSTRAINT "core_contact_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_contact" ADD CONSTRAINT "core_contact_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

CREATE POLICY "core_contact_household_isolation" ON "core_contact"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_document
CREATE TABLE "core_document" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    -- Del catálogo del núcleo o `<moduleId>.<clave>` de `descriptor.documentKinds`.
    "kind" TEXT NOT NULL,
    -- Entidad de origen: las tres o ninguna. Sin ella, documento general del hogar.
    "subjectModule" TEXT,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "documentNumber" TEXT,
    "issuerName" TEXT,
    "issuerContactId" TEXT,
    "issuedOn" DATE,
    "expiresOn" DATE,
    "notes" TEXT,
    -- Título, número y emisor (el nombre escrito) normalizados, para buscar.
    "searchText" TEXT NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),
    -- Lo archivó el módulo junto con su entidad: al recuperarla, vuelve. Archivar o
    -- desarchivar a mano lo deja en `false`.
    "archivedWithSubject" BOOLEAN NOT NULL DEFAULT false,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_document_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_document_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "core_document_title_check" CHECK (char_length("title") BETWEEN 1 AND 160),
    CONSTRAINT "core_document_kind_check" CHECK (char_length("kind") BETWEEN 1 AND 80),
    CONSTRAINT "core_document_subject_check" CHECK (
        ("subjectModule" IS NULL AND "subjectType" IS NULL AND "subjectId" IS NULL)
        OR ("subjectModule" IS NOT NULL AND "subjectType" IS NOT NULL AND "subjectId" IS NOT NULL)
    ),
    CONSTRAINT "core_document_dates_check" CHECK ("issuedOn" IS NULL OR "expiresOn" IS NULL OR "expiresOn" >= "issuedOn"),
    CONSTRAINT "core_document_archived_with_subject_check" CHECK (
        NOT "archivedWithSubject" OR ("archivedAt" IS NOT NULL AND "subjectId" IS NOT NULL)
    )
);
CREATE INDEX "core_document_householdId_subject_idx" ON "core_document" ("householdId", "subjectModule", "subjectType", "subjectId");
CREATE INDEX "core_document_householdId_expiresOn_idx" ON "core_document" ("householdId", "expiresOn");
CREATE INDEX "core_document_householdId_kind_idx" ON "core_document" ("householdId", "kind");
CREATE INDEX "core_document_householdId_issuerContactId_idx" ON "core_document" ("householdId", "issuerContactId");
ALTER TABLE "core_document" ADD CONSTRAINT "core_document_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_document" ADD CONSTRAINT "core_document_issuerContactId_fkey" FOREIGN KEY ("householdId", "issuerContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("issuerContactId") ON UPDATE CASCADE;
ALTER TABLE "core_document" ADD CONSTRAINT "core_document_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

CREATE POLICY "core_document_household_isolation" ON "core_document"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
