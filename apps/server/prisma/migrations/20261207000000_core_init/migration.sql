-- Migración inicial de «core». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "core_household_type" AS ENUM ('PERSONAL', 'HOME', 'GROUP', 'EPHEMERAL');

-- CreateEnum
CREATE TYPE "core_household_status" AS ENUM ('ACTIVE', 'SETTLING', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "core_member_role" AS ENUM ('OWNER', 'ADMIN', 'MEMBER', 'LIMITED', 'GUEST');

-- CreateEnum
CREATE TYPE "core_member_status" AS ENUM ('ACTIVE', 'LEFT', 'REMOVED');

-- CreateEnum
CREATE TYPE "core_invite_kind" AS ENUM ('MEMBER', 'GUEST');

-- CreateEnum
CREATE TYPE "core_module_access" AS ENUM ('NONE', 'READ', 'WRITE');

-- CreateEnum
CREATE TYPE "core_reminder_status" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "core_delivery_status" AS ENUM ('SKIPPED', 'PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "core_notification_channel" AS ENUM ('IN_APP', 'PUSH', 'EMAIL');

-- CreateEnum
CREATE TYPE "core_device_platform" AS ENUM ('IOS', 'ANDROID');

-- CreateEnum
CREATE TYPE "core_device_push_provider" AS ENUM ('EXPO');

-- CreateEnum
CREATE TYPE "core_sync_op" AS ENUM ('UPSERT', 'DELETE');

-- CreateEnum
CREATE TYPE "core_cost_status" AS ENUM ('UNLINKED', 'LINKED', 'DETACHED');

-- CreateTable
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
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_device" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" "core_device_platform" NOT NULL,
    "appVersion" TEXT NOT NULL,
    "appBuild" TEXT,
    "osVersion" TEXT,
    "apiRevision" INTEGER NOT NULL,
    "accessTokenHash" TEXT NOT NULL,
    "accessTokenExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "prevRefreshTokenHash" TEXT,
    "prevRefreshValidUntil" TIMESTAMPTZ(3),
    "pushProvider" "core_device_push_provider",
    "pushToken" TEXT,
    "pushTokenUpdatedAt" TIMESTAMPTZ(3),
    "locale" TEXT,
    "lastSeenAt" TIMESTAMPTZ(3),
    "lastIp" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_device_pairing" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeChallenge" TEXT,
    "deviceName" TEXT,
    "platform" "core_device_platform",
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_device_pairing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
CREATE TABLE "core_household" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "core_household_type" NOT NULL,
    "status" "core_household_status" NOT NULL DEFAULT 'ACTIVE',
    "timezone" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "locale" TEXT NOT NULL DEFAULT 'es',
    "icon" TEXT,
    "expiresAt" TIMESTAMPTZ(3),
    "archivedAt" TIMESTAMPTZ(3),
    "syncRevision" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_household_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_member" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "userId" TEXT,
    "displayName" TEXT NOT NULL,
    "avatar" TEXT,
    "color" TEXT,
    "role" "core_member_role" NOT NULL DEFAULT 'MEMBER',
    "status" "core_member_status" NOT NULL DEFAULT 'ACTIVE',
    "preferences" JSONB,
    "joinedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMPTZ(3),
    "guestTokenHash" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_household_invite" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "kind" "core_invite_kind" NOT NULL,
    "role" "core_member_role" NOT NULL,
    "claimMemberId" TEXT,
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "sentToEmail" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_household_invite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_household_module" (
    "householdId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "enabledAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),

    CONSTRAINT "core_household_module_pkey" PRIMARY KEY ("householdId","moduleId")
);

-- CreateTable
CREATE TABLE "core_member_module_access" (
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "access" "core_module_access" NOT NULL,

    CONSTRAINT "core_member_module_access_pkey" PRIMARY KEY ("memberId","moduleId")
);

-- CreateTable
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
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "core_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_attachment_link" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "refModule" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'photo',
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "core_attachment_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_reminder" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT,
    "dueDate" DATE,
    "dueAt" TIMESTAMPTZ(3),
    "recurrence" JSONB,
    "leadTimes" INTEGER[] DEFAULT ARRAY[10080, 1440]::INTEGER[],
    "status" "core_reminder_status" NOT NULL DEFAULT 'PENDING',
    "snoozedUntil" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "completedByMemberId" TEXT,
    "createdByMemberId" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_reminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_reminder_assignee" (
    "householdId" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,

    CONSTRAINT "core_reminder_assignee_pkey" PRIMARY KEY ("reminderId","memberId")
);

-- CreateTable
CREATE TABLE "core_notification" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "recipientMemberId" TEXT NOT NULL,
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

-- CreateTable
CREATE TABLE "core_notification_preference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "channel" "core_notification_channel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,

    CONSTRAINT "core_notification_preference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_calendar_feed" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "lastAccessedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_calendar_feed_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_activity" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "actorMemberId" TEXT,
    "actorKind" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "summaryKey" TEXT NOT NULL,
    "summaryParams" JSONB NOT NULL DEFAULT '{}',
    "changes" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_cost" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "sourceModule" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "subjectModule" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "categoryHint" TEXT,
    "paidByMemberId" TEXT,
    "providerModule" TEXT,
    "providerRefId" TEXT,
    "status" "core_cost_status" NOT NULL DEFAULT 'UNLINKED',
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_cost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core_sync_change" (
    "householdId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "op" "core_sync_op" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_sync_change_pkey" PRIMARY KEY ("householdId","revision")
);

-- CreateTable
CREATE TABLE "core_idempotency_key" (
    "householdId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "actorUserId" TEXT,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_idempotency_key_pkey" PRIMARY KEY ("householdId","key","route")
);

-- CreateTable
CREATE TABLE "core_rate_limit" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "core_rate_limit_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "core_instance_setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "isEncrypted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_instance_setting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "core_user_email_key" ON "core_user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "core_session_token_key" ON "core_session"("token");

-- CreateIndex
CREATE INDEX "core_session_userId_idx" ON "core_session"("userId");

-- CreateIndex
CREATE INDEX "core_account_userId_idx" ON "core_account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "core_account_providerId_accountId_key" ON "core_account"("providerId", "accountId");

-- CreateIndex
CREATE INDEX "core_verification_identifier_idx" ON "core_verification"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "core_device_accessTokenHash_key" ON "core_device"("accessTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "core_device_refreshTokenHash_key" ON "core_device"("refreshTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "core_device_prevRefreshTokenHash_key" ON "core_device"("prevRefreshTokenHash");

-- CreateIndex
CREATE INDEX "core_device_userId_revokedAt_idx" ON "core_device"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "core_device_pairing_codeHash_key" ON "core_device_pairing"("codeHash");

-- CreateIndex
CREATE INDEX "core_device_pairing_expiresAt_idx" ON "core_device_pairing"("expiresAt");

-- CreateIndex
CREATE INDEX "core_device_pairing_userId_idx" ON "core_device_pairing"("userId");

-- CreateIndex
CREATE INDEX "core_security_event_userId_createdAt_idx" ON "core_security_event"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "core_household_status_expiresAt_idx" ON "core_household"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "core_member_guestTokenHash_key" ON "core_member"("guestTokenHash");

-- CreateIndex
CREATE INDEX "core_member_householdId_status_idx" ON "core_member"("householdId", "status");

-- CreateIndex
CREATE INDEX "core_member_userId_idx" ON "core_member"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "core_member_householdId_userId_key" ON "core_member"("householdId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "core_household_invite_tokenHash_key" ON "core_household_invite"("tokenHash");

-- CreateIndex
CREATE INDEX "core_household_invite_householdId_createdAt_idx" ON "core_household_invite"("householdId", "createdAt");

-- CreateIndex
CREATE INDEX "core_household_invite_claimMemberId_idx" ON "core_household_invite"("claimMemberId");

-- CreateIndex
CREATE INDEX "core_household_invite_createdByMemberId_idx" ON "core_household_invite"("createdByMemberId");

-- CreateIndex
CREATE INDEX "core_member_module_access_householdId_memberId_idx" ON "core_member_module_access"("householdId", "memberId");

-- CreateIndex
CREATE INDEX "core_attachment_householdId_sha256_idx" ON "core_attachment"("householdId", "sha256");

-- CreateIndex
CREATE INDEX "core_attachment_householdId_createdAt_idx" ON "core_attachment"("householdId", "createdAt");

-- CreateIndex
CREATE INDEX "core_attachment_uploadedByMemberId_idx" ON "core_attachment"("uploadedByMemberId");

-- CreateIndex
CREATE INDEX "core_attachment_link_householdId_refModule_refType_refId_idx" ON "core_attachment_link"("householdId", "refModule", "refType", "refId");

-- CreateIndex
CREATE UNIQUE INDEX "core_attachment_link_attachmentId_refModule_refType_refId_r_key" ON "core_attachment_link"("attachmentId", "refModule", "refType", "refId", "role");

-- CreateIndex
CREATE INDEX "core_reminder_householdId_status_dueDate_idx" ON "core_reminder"("householdId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "core_reminder_householdId_status_dueAt_idx" ON "core_reminder"("householdId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "core_reminder_householdId_refModule_refType_refId_idx" ON "core_reminder"("householdId", "refModule", "refType", "refId");

-- CreateIndex
CREATE INDEX "core_reminder_completedByMemberId_idx" ON "core_reminder"("completedByMemberId");

-- CreateIndex
CREATE INDEX "core_reminder_createdByMemberId_idx" ON "core_reminder"("createdByMemberId");

-- CreateIndex
CREATE INDEX "core_reminder_assignee_householdId_memberId_idx" ON "core_reminder_assignee"("householdId", "memberId");

-- CreateIndex
CREATE INDEX "core_reminder_assignee_memberId_idx" ON "core_reminder_assignee"("memberId");

-- CreateIndex
CREATE INDEX "core_notification_householdId_recipientMemberId_readAt_crea_idx" ON "core_notification"("householdId", "recipientMemberId", "readAt", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "core_notification_recipientMemberId_idx" ON "core_notification"("recipientMemberId");

-- CreateIndex
CREATE INDEX "core_notification_preference_householdId_userId_idx" ON "core_notification_preference"("householdId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "core_notification_preference_userId_householdId_scope_chann_key" ON "core_notification_preference"("userId", "householdId", "scope", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "core_calendar_feed_tokenHash_key" ON "core_calendar_feed"("tokenHash");

-- CreateIndex
CREATE INDEX "core_calendar_feed_householdId_memberId_idx" ON "core_calendar_feed"("householdId", "memberId");

-- CreateIndex
CREATE INDEX "core_calendar_feed_memberId_idx" ON "core_calendar_feed"("memberId");

-- CreateIndex
CREATE INDEX "core_activity_householdId_createdAt_id_idx" ON "core_activity"("householdId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "core_activity_householdId_refModule_refType_refId_createdAt_idx" ON "core_activity"("householdId", "refModule", "refType", "refId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "core_activity_actorMemberId_idx" ON "core_activity"("actorMemberId");

-- CreateIndex
CREATE INDEX "core_cost_householdId_subjectModule_subjectType_subjectId_d_idx" ON "core_cost"("householdId", "subjectModule", "subjectType", "subjectId", "date");

-- CreateIndex
CREATE INDEX "core_cost_householdId_providerModule_providerRefId_idx" ON "core_cost"("householdId", "providerModule", "providerRefId");

-- CreateIndex
CREATE INDEX "core_cost_paidByMemberId_idx" ON "core_cost"("paidByMemberId");

-- CreateIndex
CREATE INDEX "core_cost_createdByMemberId_idx" ON "core_cost"("createdByMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "core_cost_householdId_sourceModule_sourceType_sourceId_key" ON "core_cost"("householdId", "sourceModule", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "core_sync_change_householdId_scope_revision_idx" ON "core_sync_change"("householdId", "scope", "revision");

-- CreateIndex
CREATE INDEX "core_idempotency_key_createdAt_idx" ON "core_idempotency_key"("createdAt");

-- CreateIndex
CREATE INDEX "core_rate_limit_windowStart_idx" ON "core_rate_limit"("windowStart");

-- AddForeignKey
ALTER TABLE "core_session" ADD CONSTRAINT "core_session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_account" ADD CONSTRAINT "core_account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_device" ADD CONSTRAINT "core_device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_device_pairing" ADD CONSTRAINT "core_device_pairing_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_security_event" ADD CONSTRAINT "core_security_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_member" ADD CONSTRAINT "core_member_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_member" ADD CONSTRAINT "core_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_claimMemberId_fkey" FOREIGN KEY ("claimMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_household_module" ADD CONSTRAINT "core_household_module_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_member_module_access" ADD CONSTRAINT "core_member_module_access_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_member_module_access" ADD CONSTRAINT "core_member_module_access_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "core_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_attachment" ADD CONSTRAINT "core_attachment_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_attachment" ADD CONSTRAINT "core_attachment_uploadedByMemberId_fkey" FOREIGN KEY ("uploadedByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_attachment_link" ADD CONSTRAINT "core_attachment_link_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_attachment_link" ADD CONSTRAINT "core_attachment_link_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "core_attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_completedByMemberId_fkey" FOREIGN KEY ("completedByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "core_reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_reminder_assignee" ADD CONSTRAINT "core_reminder_assignee_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "core_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_notification" ADD CONSTRAINT "core_notification_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_notification" ADD CONSTRAINT "core_notification_recipientMemberId_fkey" FOREIGN KEY ("recipientMemberId") REFERENCES "core_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_notification_preference" ADD CONSTRAINT "core_notification_preference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_notification_preference" ADD CONSTRAINT "core_notification_preference_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_calendar_feed" ADD CONSTRAINT "core_calendar_feed_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_calendar_feed" ADD CONSTRAINT "core_calendar_feed_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "core_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_activity" ADD CONSTRAINT "core_activity_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_activity" ADD CONSTRAINT "core_activity_actorMemberId_fkey" FOREIGN KEY ("actorMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_paidByMemberId_fkey" FOREIGN KEY ("paidByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_sync_change" ADD CONSTRAINT "core_sync_change_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core_idempotency_key" ADD CONSTRAINT "core_idempotency_key_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/01-nucleo.md, apartado 5.
-- ---------------------------------------------------------------------------
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_expires_only_ephemeral_check" CHECK ("type" = 'EPHEMERAL' OR "expiresAt" IS NULL);
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_personal_active_check" CHECK ("type" <> 'PERSONAL' OR "status" = 'ACTIVE');
ALTER TABLE "core_member" ADD CONSTRAINT "core_member_accountless_role_check" CHECK ("status" <> 'ACTIVE' OR "userId" IS NOT NULL OR "role" IN ('MEMBER', 'LIMITED'));
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_max_uses_check" CHECK ("maxUses" BETWEEN 1 AND 50);
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_used_count_check" CHECK ("usedCount" <= "maxUses");
ALTER TABLE "core_attachment_link" ADD CONSTRAINT "core_attachment_link_role_check" CHECK ("role" IN ('receipt', 'photo', 'document', 'invoice', 'avatar'));
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_due_check" CHECK (("dueDate" IS NULL) <> ("dueAt" IS NULL));
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_ref_check" CHECK (
  ("refModule" IS NULL AND "refType" IS NULL AND "refId" IS NULL)
  OR ("refModule" IS NOT NULL AND "refType" IS NOT NULL AND "refId" IS NOT NULL)
);
CREATE UNIQUE INDEX "core_reminder_householdId_dedupeKey_key" ON "core_reminder" ("householdId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
CREATE UNIQUE INDEX "core_notification_recipient_dedupeKey_key" ON "core_notification" ("householdId", "recipientMemberId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_amount_check" CHECK ("amountCents" >= 0);
