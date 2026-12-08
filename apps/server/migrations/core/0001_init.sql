-- Migración inicial de «core».
-- Núcleo: tablas `core_*`. Modelo normativo en docs/arquitectura/03-tenancy-y-seguridad.md
-- (apartados 1 y 5.2), docs/arquitectura/02-arquitectura-modular.md (apartado 6) y
-- docs/spec/01-nucleo.md (apartado 4).
--
-- Las tablas del núcleo SIN `householdId` son las de identidad, las de dispositivos y
-- las de instancia. Todas las demás lo llevan NOT NULL con `ON DELETE CASCADE` hacia `core_household`.
--
-- TODO(core): tablas pendientes de su servicio: `core_api_key` y `core_two_factor`
-- (plugins de Better Auth; su SQL entra como migración del núcleo al montar la autenticación) y
-- `core_household_export` (exportación asíncrona).
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "core_household_type" AS ENUM ('PERSONAL', 'HOME', 'GROUP', 'EPHEMERAL');
CREATE TYPE "core_household_status" AS ENUM ('ACTIVE', 'SETTLING', 'ARCHIVED');
CREATE TYPE "core_member_role" AS ENUM ('OWNER', 'ADMIN', 'MEMBER', 'LIMITED', 'GUEST');
CREATE TYPE "core_member_status" AS ENUM ('ACTIVE', 'LEFT', 'REMOVED');
CREATE TYPE "core_invite_kind" AS ENUM ('MEMBER', 'GUEST');
CREATE TYPE "core_module_access" AS ENUM ('NONE', 'READ', 'WRITE');
CREATE TYPE "core_reminder_status" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'CANCELLED');
CREATE TYPE "core_delivery_status" AS ENUM ('SKIPPED', 'PENDING', 'SENT', 'FAILED');
CREATE TYPE "core_notification_channel" AS ENUM ('IN_APP', 'PUSH', 'EMAIL');
CREATE TYPE "core_device_platform" AS ENUM ('IOS', 'ANDROID');
-- UNIFIED_PUSH y RELAY se añadirán al final.
CREATE TYPE "core_device_push_provider" AS ENUM ('EXPO');
CREATE TYPE "core_sync_op" AS ENUM ('UPSERT', 'DELETE');
CREATE TYPE "core_cost_status" AS ENUM ('UNLINKED', 'LINKED', 'DETACHED');

-- core_user
-- Identidad para iniciar sesión (global en la instancia). `email` es NULL solo si `isGuest`.
CREATE TABLE "core_user" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "locale" TEXT,
    "isInstanceAdmin" BOOLEAN NOT NULL DEFAULT false,
    "isGuest" BOOLEAN NOT NULL DEFAULT false,
    "upgradedAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),
    "lastSeenAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_user_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_user_email_key" ON "core_user" ("email");

-- core_session
-- Sesión web en base de datos (esquema de Better Auth).
CREATE TABLE "core_session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_session_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_session_token_key" ON "core_session" ("token");
CREATE INDEX "core_session_userId_idx" ON "core_session" ("userId");
ALTER TABLE "core_session" ADD CONSTRAINT "core_session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_account
-- Cuenta de acceso (esquema de Better Auth). `password` guarda el hash scrypt o el
-- bcrypt heredado de killbill (prefijo `$2`), que se re-hashea al iniciar sesión.
CREATE TABLE "core_account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ(3),
    "refreshTokenExpiresAt" TIMESTAMPTZ(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_account_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_account_userId_idx" ON "core_account" ("userId");
CREATE UNIQUE INDEX "core_account_providerId_accountId_key" ON "core_account" ("providerId", "accountId");
ALTER TABLE "core_account" ADD CONSTRAINT "core_account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_verification
-- Enlaces de un solo uso: restablecer y fijar contraseña (esquema de Better Auth).
CREATE TABLE "core_verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_verification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_verification_identifier_idx" ON "core_verification" ("identifier");

-- core_device
-- Instalación emparejada de la aplicación. Es del usuario, no del hogar.
-- Solo se guardan los sha256 de los tokens. `pushToken` es secreto.
CREATE TABLE "core_device" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" "core_device_platform" NOT NULL,
    "appVersion" TEXT NOT NULL,
    "appBuild" TEXT,
    "osVersion" TEXT,
    -- Revisión del contrato con la que se compiló la aplicación.
    "apiRevision" INTEGER NOT NULL,
    "accessTokenHash" TEXT NOT NULL,
    "accessTokenExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    -- Rota en cada renovación.
    "refreshTokenHash" TEXT NOT NULL,
    -- Aceptado hasta `prevRefreshValidUntil` (tolerancia a respuestas perdidas).
    "prevRefreshTokenHash" TEXT,
    "prevRefreshValidUntil" TIMESTAMPTZ(3),
    "pushProvider" "core_device_push_provider",
    "pushToken" TEXT,
    "pushTokenUpdatedAt" TIMESTAMPTZ(3),
    "locale" TEXT,
    "lastSeenAt" TIMESTAMPTZ(3),
    "lastIp" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    -- USER | ADMIN | REUSE_DETECTED | EXPIRED | USER_DELETED
    "revokedReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_device_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_device_accessTokenHash_key" ON "core_device" ("accessTokenHash");
CREATE UNIQUE INDEX "core_device_refreshTokenHash_key" ON "core_device" ("refreshTokenHash");
CREATE UNIQUE INDEX "core_device_prevRefreshTokenHash_key" ON "core_device" ("prevRefreshTokenHash");
CREATE INDEX "core_device_userId_revokedAt_idx" ON "core_device" ("userId", "revokedAt");
ALTER TABLE "core_device" ADD CONSTRAINT "core_device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_device_pairing
-- Código de emparejamiento de un solo uso (caduca a los 5 minutos).
CREATE TABLE "core_device_pairing" (
    "id" TEXT NOT NULL,
    -- sha256 del código.
    "codeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    -- PKCE S256 (solo flujo A).
    "codeChallenge" TEXT,
    "deviceName" TEXT,
    "platform" "core_device_platform",
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_device_pairing_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_device_pairing_codeHash_key" ON "core_device_pairing" ("codeHash");
CREATE INDEX "core_device_pairing_expiresAt_idx" ON "core_device_pairing" ("expiresAt");
CREATE INDEX "core_device_pairing_userId_idx" ON "core_device_pairing" ("userId");
ALTER TABLE "core_device_pairing" ADD CONSTRAINT "core_device_pairing_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_security_event
-- Historial de seguridad del usuario: device.paired, device.revoked, device.reuseDetected.
CREATE TABLE "core_security_event" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "deviceId" TEXT,
    "ip" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_security_event_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_security_event_userId_createdAt_idx" ON "core_security_event" ("userId", "createdAt" DESC);
ALTER TABLE "core_security_event" ADD CONSTRAINT "core_security_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_household
-- INQUILINO: todo dato de negocio pertenece a un hogar.
-- CHECK: solo EPHEMERAL tiene `expiresAt`; PERSONAL siempre está ACTIVE.
CREATE TABLE "core_household" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "core_household_type" NOT NULL,
    "status" "core_household_status" NOT NULL DEFAULT 'ACTIVE',
    -- IANA, p. ej. "Europe/Madrid".
    "timezone" TEXT NOT NULL,
    -- ISO 4217.
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "locale" TEXT NOT NULL DEFAULT 'es',
    "icon" TEXT,
    -- Solo EPHEMERAL.
    "expiresAt" TIMESTAMPTZ(3),
    "archivedAt" TIMESTAMPTZ(3),
    -- Revisión de sincronización (05-clientes-y-api.md, apartado 6.3).
    "syncRevision" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_household_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_household_expires_only_ephemeral_check" CHECK ("type" = 'EPHEMERAL' OR "expiresAt" IS NULL),
    CONSTRAINT "core_household_personal_active_check" CHECK ("type" <> 'PERSONAL' OR "status" = 'ACTIVE')
);
CREATE INDEX "core_household_status_expiresAt_idx" ON "core_household" ("status", "expiresAt");

-- core_member
-- Pertenencia de una persona a un hogar (con o sin cuenta). Los módulos referencian
-- siempre `memberId`, nunca `userId`.
-- CHECK: un miembro ACTIVO sin cuenta solo puede ser MEMBER o LIMITED.
CREATE TABLE "core_member" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- NULL = miembro sin cuenta.
    "userId" TEXT,
    "displayName" TEXT NOT NULL,
    -- Emoji o id de adjunto.
    "avatar" TEXT,
    "color" TEXT,
    "role" "core_member_role" NOT NULL DEFAULT 'MEMBER',
    "status" "core_member_status" NOT NULL DEFAULT 'ACTIVE',
    "preferences" JSONB,
    "joinedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMPTZ(3),
    -- Enlace personal de recuperación del invitado.
    "guestTokenHash" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_member_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_member_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "core_member_accountless_role_check" CHECK ("status" <> 'ACTIVE' OR "userId" IS NOT NULL OR "role" IN ('MEMBER', 'LIMITED'))
);
CREATE UNIQUE INDEX "core_member_guestTokenHash_key" ON "core_member" ("guestTokenHash");
CREATE INDEX "core_member_householdId_status_idx" ON "core_member" ("householdId", "status");
CREATE INDEX "core_member_userId_idx" ON "core_member" ("userId");
CREATE UNIQUE INDEX "core_member_householdId_userId_key" ON "core_member" ("householdId", "userId");
ALTER TABLE "core_member" ADD CONSTRAINT "core_member_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_member" ADD CONSTRAINT "core_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- core_household_invite
-- Invitación por enlace. El token en claro se muestra una sola vez.
-- CHECK: maxUses entre 1 y 50; usedCount <= maxUses.
CREATE TABLE "core_household_invite" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- sha256 hex.
    "tokenHash" TEXT NOT NULL,
    -- 8 primeros caracteres.
    "tokenPrefix" TEXT NOT NULL,
    "kind" "core_invite_kind" NOT NULL,
    -- Rol a conceder. GUEST si y solo si kind = GUEST; nunca OWNER.
    "role" "core_member_role" NOT NULL,
    "claimMemberId" TEXT,
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "sentToEmail" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_household_invite_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_household_invite_max_uses_check" CHECK ("maxUses" BETWEEN 1 AND 50),
    CONSTRAINT "core_household_invite_used_count_check" CHECK ("usedCount" <= "maxUses")
);
CREATE UNIQUE INDEX "core_household_invite_tokenHash_key" ON "core_household_invite" ("tokenHash");
CREATE INDEX "core_household_invite_householdId_createdAt_idx" ON "core_household_invite" ("householdId", "createdAt");
CREATE INDEX "core_household_invite_claimMemberId_idx" ON "core_household_invite" ("claimMemberId");
CREATE INDEX "core_household_invite_createdByMemberId_idx" ON "core_household_invite" ("createdByMemberId");
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_claimMemberId_fkey" FOREIGN KEY ("householdId", "claimMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("claimMemberId") ON UPDATE CASCADE;
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- core_household_module
-- Activación de módulos por hogar. Desactivar nunca borra datos.
CREATE TABLE "core_household_module" (
    "householdId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "enabledAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),

    CONSTRAINT "core_household_module_pkey" PRIMARY KEY ("householdId","moduleId")
);
ALTER TABLE "core_household_module" ADD CONSTRAINT "core_household_module_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_member_module_access
-- Acceso por miembro y módulo (pensado para el rol LIMITED). Sin fila = sin restricción.
CREATE TABLE "core_member_module_access" (
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "access" "core_module_access" NOT NULL,

    CONSTRAINT "core_member_module_access_pkey" PRIMARY KEY ("memberId","moduleId")
);
CREATE INDEX "core_member_module_access_householdId_memberId_idx" ON "core_member_module_access" ("householdId", "memberId");
ALTER TABLE "core_member_module_access" ADD CONSTRAINT "core_member_module_access_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_member_module_access" ADD CONSTRAINT "core_member_module_access_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_attachment
-- Fichero subido. Los módulos no guardan rutas ni URL: guardan enlaces.
CREATE TABLE "core_attachment" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "uploadedByMemberId" TEXT,
    "storageKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "title" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Borrado lógico; un trabajo purga a los 30 días.
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "core_attachment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_attachment_householdId_id_key" UNIQUE ("householdId", "id")
);
CREATE INDEX "core_attachment_householdId_sha256_idx" ON "core_attachment" ("householdId", "sha256");
CREATE INDEX "core_attachment_householdId_createdAt_idx" ON "core_attachment" ("householdId", "createdAt");
CREATE INDEX "core_attachment_uploadedByMemberId_idx" ON "core_attachment" ("uploadedByMemberId");
ALTER TABLE "core_attachment" ADD CONSTRAINT "core_attachment_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_attachment" ADD CONSTRAINT "core_attachment_uploadedByMemberId_fkey" FOREIGN KEY ("householdId", "uploadedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("uploadedByMemberId") ON UPDATE CASCADE;

-- core_attachment_link
-- Enlace adjunto ↔ entidad (`EntityRef`).
-- CHECK: role IN ('receipt','photo','document','invoice','avatar').
CREATE TABLE "core_attachment_link" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "refModule" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'photo',
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "core_attachment_link_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_attachment_link_role_check" CHECK ("role" IN ('receipt', 'photo', 'document', 'invoice', 'avatar'))
);
CREATE INDEX "core_attachment_link_householdId_refModule_refType_refId_idx" ON "core_attachment_link" ("householdId", "refModule", "refType", "refId");
CREATE UNIQUE INDEX "core_attachment_link_attachmentId_refModule_refType_refId_r_key" ON "core_attachment_link" ("attachmentId", "refModule", "refType", "refId", "role");
ALTER TABLE "core_attachment_link" ADD CONSTRAINT "core_attachment_link_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_attachment_link" ADD CONSTRAINT "core_attachment_link_attachmentId_fkey" FOREIGN KEY ("householdId", "attachmentId") REFERENCES "core_attachment" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_reminder
-- «Algo con fecha que alguien tiene que hacer o saber».
-- CHECK: exactamente uno de `dueDate` / `dueAt`; ref: los tres o ninguno.
-- Único parcial: (householdId, dedupeKey) WHERE dedupeKey IS NOT NULL.
CREATE TABLE "core_reminder" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    -- "<ownerId>.<clave>"; "core.manual" para los manuales.
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT,
    "dueDate" DATE,
    "dueAt" TIMESTAMPTZ(3),
    -- { unit, every, anchor, until? } validado con zod.
    "recurrence" JSONB,
    -- Minutos de antelación; por defecto 7 días y 1 día.
    "leadTimes" INTEGER[] DEFAULT ARRAY[10080, 1440]::INTEGER[],
    "status" "core_reminder_status" NOT NULL DEFAULT 'PENDING',
    "snoozedUntil" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "completedByMemberId" TEXT,
    "createdByMemberId" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_reminder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_reminder_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "core_reminder_due_check" CHECK (("dueDate" IS NULL) <> ("dueAt" IS NULL)),
    CONSTRAINT "core_reminder_ref_check" CHECK (("refModule" IS NULL AND "refType" IS NULL AND "refId" IS NULL) OR ("refModule" IS NOT NULL AND "refType" IS NOT NULL AND "refId" IS NOT NULL))
);
CREATE INDEX "core_reminder_householdId_status_dueDate_idx" ON "core_reminder" ("householdId", "status", "dueDate");
CREATE INDEX "core_reminder_householdId_status_dueAt_idx" ON "core_reminder" ("householdId", "status", "dueAt");
CREATE INDEX "core_reminder_householdId_refModule_refType_refId_idx" ON "core_reminder" ("householdId", "refModule", "refType", "refId");
CREATE INDEX "core_reminder_completedByMemberId_idx" ON "core_reminder" ("completedByMemberId");
CREATE INDEX "core_reminder_createdByMemberId_idx" ON "core_reminder" ("createdByMemberId");
CREATE UNIQUE INDEX "core_reminder_householdId_dedupeKey_key" ON "core_reminder" ("householdId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_completedByMemberId_fkey" FOREIGN KEY ("householdId", "completedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("completedByMemberId") ON UPDATE CASCADE;
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- core_reminder_assignee
-- Sin asignados = todos los miembros con acceso al módulo.
CREATE TABLE "core_reminder_assignee" (
    "householdId" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,

    CONSTRAINT "core_reminder_assignee_pkey" PRIMARY KEY ("reminderId","memberId")
);
CREATE INDEX "core_reminder_assignee_householdId_memberId_idx" ON "core_reminder_assignee" ("householdId", "memberId");
CREATE INDEX "core_reminder_assignee_memberId_idx" ON "core_reminder_assignee" ("memberId");
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_reminderId_fkey" FOREIGN KEY ("householdId", "reminderId") REFERENCES "core_reminder" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_notification
-- Notificación dentro de la aplicación. Se guardan clave y parámetros; el servidor los
-- resuelve al idioma del destinatario al servir la API y al enviar push o correo.
-- Único parcial: (householdId, recipientMemberId, dedupeKey) WHERE dedupeKey IS NOT NULL.
CREATE TABLE "core_notification" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "recipientMemberId" TEXT NOT NULL,
    -- "<ownerId>.<suceso>".
    "type" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "bodyKey" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "dedupeKey" TEXT,
    "readAt" TIMESTAMPTZ(3),
    "pushStatus" "core_delivery_status" NOT NULL DEFAULT 'SKIPPED',
    "emailStatus" "core_delivery_status" NOT NULL DEFAULT 'SKIPPED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_notification_householdId_recipientMemberId_readAt_crea_idx" ON "core_notification" ("householdId", "recipientMemberId", "readAt", "createdAt" DESC);
CREATE INDEX "core_notification_recipientMemberId_idx" ON "core_notification" ("recipientMemberId");
CREATE UNIQUE INDEX "core_notification_recipient_dedupeKey_key" ON "core_notification" ("householdId", "recipientMemberId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
ALTER TABLE "core_notification" ADD CONSTRAINT "core_notification_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_notification" ADD CONSTRAINT "core_notification_recipientMemberId_fkey" FOREIGN KEY ("householdId", "recipientMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_notification_preference
-- Preferencias por usuario, hogar, ámbito y canal. Sin fila = valor por defecto.
CREATE TABLE "core_notification_preference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- "reminders", un moduleId o "*" (todo el hogar).
    "scope" TEXT NOT NULL,
    "channel" "core_notification_channel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,

    CONSTRAINT "core_notification_preference_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_notification_preference_householdId_userId_idx" ON "core_notification_preference" ("householdId", "userId");
CREATE UNIQUE INDEX "core_notification_preference_userId_householdId_scope_chann_key" ON "core_notification_preference" ("userId", "householdId", "scope", "channel");
ALTER TABLE "core_notification_preference" ADD CONSTRAINT "core_notification_preference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_notification_preference" ADD CONSTRAINT "core_notification_preference_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_calendar_feed
-- Suscripción ICS de solo lectura; el token se guarda como hash y es revocable.
CREATE TABLE "core_calendar_feed" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- { modules?: string[], onlyMine?: boolean, includeAmounts?: boolean }
    "filters" JSONB NOT NULL DEFAULT '{}',
    "lastAccessedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_calendar_feed_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_calendar_feed_tokenHash_key" ON "core_calendar_feed" ("tokenHash");
CREATE INDEX "core_calendar_feed_householdId_memberId_idx" ON "core_calendar_feed" ("householdId", "memberId");
CREATE INDEX "core_calendar_feed_memberId_idx" ON "core_calendar_feed" ("memberId");
ALTER TABLE "core_calendar_feed" ADD CONSTRAINT "core_calendar_feed_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_calendar_feed" ADD CONSTRAINT "core_calendar_feed_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_activity
-- Registro de actividad. Solo inserciones; nunca se edita. Lo escribe el bus de eventos
-- para todo evento declarado con `audit: true`.
CREATE TABLE "core_activity" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "actorMemberId" TEXT,
    -- user | guest | api | system
    "actorKind" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "summaryKey" TEXT NOT NULL,
    "summaryParams" JSONB NOT NULL DEFAULT '{}',
    -- { campo: { from, to } }
    "changes" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_activity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_activity_householdId_createdAt_id_idx" ON "core_activity" ("householdId", "createdAt" DESC, "id" DESC);
CREATE INDEX "core_activity_householdId_refModule_refType_refId_createdAt_idx" ON "core_activity" ("householdId", "refModule", "refType", "refId", "createdAt" DESC);
CREATE INDEX "core_activity_actorMemberId_idx" ON "core_activity" ("actorMemberId");
ALTER TABLE "core_activity" ADD CONSTRAINT "core_activity_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_activity" ADD CONSTRAINT "core_activity_actorMemberId_fkey" FOREIGN KEY ("householdId", "actorMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("actorMemberId") ON UPDATE CASCADE;

-- core_cost
-- Enlace «gasto asociado»: el núcleo es dueño del concepto «coste» y Gastos se enchufa
-- como proveedor (02-arquitectura-modular.md, apartado 6.8).
-- CHECK: amountCents >= 0.
CREATE TABLE "core_cost" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- Entidad concreta que origina el coste.
    "sourceModule" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    -- Entidad a la que se imputa para totalizar.
    "subjectModule" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "categoryHint" TEXT,
    "paidByMemberId" TEXT,
    -- "expenses" + id del gasto cuando está enlazado.
    "providerModule" TEXT,
    "providerRefId" TEXT,
    "status" "core_cost_status" NOT NULL DEFAULT 'UNLINKED',
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_cost_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_cost_amount_check" CHECK ("amountCents" >= 0)
);
CREATE INDEX "core_cost_householdId_subjectModule_subjectType_subjectId_d_idx" ON "core_cost" ("householdId", "subjectModule", "subjectType", "subjectId", "date");
CREATE INDEX "core_cost_householdId_providerModule_providerRefId_idx" ON "core_cost" ("householdId", "providerModule", "providerRefId");
CREATE INDEX "core_cost_paidByMemberId_idx" ON "core_cost" ("paidByMemberId");
CREATE INDEX "core_cost_createdByMemberId_idx" ON "core_cost" ("createdByMemberId");
CREATE UNIQUE INDEX "core_cost_householdId_sourceModule_sourceType_sourceId_key" ON "core_cost" ("householdId", "sourceModule", "sourceType", "sourceId");
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_paidByMemberId_fkey" FOREIGN KEY ("householdId", "paidByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("paidByMemberId") ON UPDATE CASCADE;
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- core_sync_change
-- Registro de cambios para la sincronización incremental. Solo lo escribe `recordChange`.
CREATE TABLE "core_sync_change" (
    "householdId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    -- = id del módulo.
    "scope" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "op" "core_sync_op" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_sync_change_pkey" PRIMARY KEY ("householdId","revision")
);
CREATE INDEX "core_sync_change_householdId_scope_revision_idx" ON "core_sync_change" ("householdId", "scope", "revision");
ALTER TABLE "core_sync_change" ADD CONSTRAINT "core_sync_change_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_idempotency_key
-- Respalda la cabecera `Idempotency-Key`. Se purga a los 30 días.
CREATE TABLE "core_idempotency_key" (
    "householdId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    -- Nombre del procedimiento del contrato.
    "route" TEXT NOT NULL,
    "actorUserId" TEXT,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_idempotency_key_pkey" PRIMARY KEY ("householdId","key","route")
);
CREATE INDEX "core_idempotency_key_createdAt_idx" ON "core_idempotency_key" ("createdAt");
ALTER TABLE "core_idempotency_key" ADD CONSTRAINT "core_idempotency_key_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- core_rate_limit
-- Contadores de límite de peticiones (en BD para que funcionen con varias réplicas).
CREATE TABLE "core_rate_limit" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "core_rate_limit_pkey" PRIMARY KEY ("key","windowStart")
);
CREATE INDEX "core_rate_limit_windowStart_idx" ON "core_rate_limit" ("windowStart");

-- core_instance_setting
-- Ajustes de la instancia: `version`, `householdCreation`, `lastBackup`, `import.killbill`…
CREATE TABLE "core_instance_setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "isEncrypted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_instance_setting_pkey" PRIMARY KEY ("key")
);
