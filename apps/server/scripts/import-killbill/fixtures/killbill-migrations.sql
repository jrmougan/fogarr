-- Migraciones de killbill posteriores a `killbill-schema.sql`, copiadas sin sus comentarios: el SQL que ejecuta
-- cada una, precedido de su nombre. Las aplica la prueba de integración para recorrer cada versión admitida.

-- migration: 20261006100000_add_user_token_version
ALTER TABLE `User` ADD COLUMN `tokenVersion` INTEGER NOT NULL DEFAULT 0;

-- migration: 20261006110000_ledger_query_indexes_split_restrict
CREATE INDEX `Expense_coupleId_visibility_date_idx` ON `Expense`(`coupleId`, `visibility`, `date`);
CREATE INDEX `Expense_ownerId_visibility_date_idx` ON `Expense`(`ownerId`, `visibility`, `date`);
CREATE INDEX `Settlement_coupleId_status_idx` ON `Settlement`(`coupleId`, `status`);
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Expense_coupleId_idx` ON `Expense`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Expense' AND index_name = 'Expense_coupleId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Expense_ownerId_idx` ON `Expense`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Expense' AND index_name = 'Expense_ownerId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Expense_ownerId_visibility_idx` ON `Expense`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Expense' AND index_name = 'Expense_ownerId_visibility_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Settlement_coupleId_idx` ON `Settlement`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Settlement' AND index_name = 'Settlement_coupleId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Membership_groupId_idx` ON `Membership`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Membership' AND index_name = 'Membership_groupId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Split_expenseId_idx` ON `Split`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Split' AND index_name = 'Split_expenseId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `Account_groupId_idx` ON `Account`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'Account' AND index_name = 'Account_groupId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @drop_sql := (SELECT IF(COUNT(*) > 0, 'DROP INDEX `LedgerEntry_transactionId_idx` ON `LedgerEntry`', 'DO 0')
  FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'LedgerEntry' AND index_name = 'LedgerEntry_transactionId_idx');
PREPARE stmt FROM @drop_sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
ALTER TABLE `Split` DROP FOREIGN KEY `Split_userId_fkey`;
ALTER TABLE `Split` ADD CONSTRAINT `Split_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- migration: 20261006110001_scope_check_constraints
ALTER TABLE `Category` ADD COLUMN `scopeKey` VARCHAR(191) GENERATED ALWAYS AS (
  CASE
    WHEN `isSystem` = 1 AND `groupId` IS NULL AND `ownerId` IS NULL THEN '_sys'
    WHEN `isSystem` = 0 AND `groupId` IS NOT NULL AND `ownerId` IS NULL THEN `groupId`
    WHEN `isSystem` = 0 AND `groupId` IS NULL AND `ownerId` IS NOT NULL THEN `ownerId`
  END) VIRTUAL;
ALTER TABLE `Category` ADD CONSTRAINT `chk_category_scope` CHECK (`scopeKey` IS NOT NULL);
CREATE UNIQUE INDEX `Category_scopeKey_key_key` ON `Category`(`scopeKey`, `key`);
ALTER TABLE `Tag` ADD COLUMN `scopeKey` VARCHAR(191) GENERATED ALWAYS AS (
  CASE
    WHEN `coupleId` IS NOT NULL AND `ownerId` IS NULL THEN `coupleId`
    WHEN `coupleId` IS NULL AND `ownerId` IS NOT NULL THEN `ownerId`
  END) VIRTUAL;
ALTER TABLE `Tag` ADD CONSTRAINT `chk_tag_scope` CHECK (`scopeKey` IS NOT NULL);
CREATE UNIQUE INDEX `Tag_scopeKey_name_key` ON `Tag`(`scopeKey`, `name`);
ALTER TABLE `Budget` ADD COLUMN `scopeKey` VARCHAR(191) GENERATED ALWAYS AS (
  CASE
    WHEN `coupleId` IS NOT NULL AND `ownerId` IS NULL THEN `coupleId`
    WHEN `coupleId` IS NULL AND `ownerId` IS NOT NULL THEN `ownerId`
  END) VIRTUAL;
ALTER TABLE `Budget` ADD CONSTRAINT `chk_budget_scope` CHECK (`scopeKey` IS NOT NULL);
ALTER TABLE `ShoppingList` ADD COLUMN `scopeKey` VARCHAR(191) GENERATED ALWAYS AS (
  CASE
    WHEN `groupId` IS NOT NULL AND `ownerId` IS NULL THEN `groupId`
    WHEN `groupId` IS NULL AND `ownerId` IS NOT NULL THEN `ownerId`
  END) VIRTUAL;
ALTER TABLE `ShoppingList` ADD CONSTRAINT `chk_shoppinglist_scope` CHECK (`scopeKey` IS NOT NULL);
ALTER TABLE `Expense` ADD COLUMN `scopeKey` VARCHAR(191) GENERATED ALWAYS AS (
  CASE
    WHEN `visibility` = 'SHARED' AND `coupleId` IS NOT NULL THEN `coupleId`
    WHEN `visibility` = 'PERSONAL' AND `coupleId` IS NULL THEN `ownerId`
  END) VIRTUAL;
ALTER TABLE `Expense` ADD CONSTRAINT `chk_expense_scope` CHECK (`scopeKey` IS NOT NULL);
ALTER TABLE `Split` ADD CONSTRAINT `chk_split_amount_nonneg` CHECK (`amount` >= 0);

-- migration: 20261006120000_shopping_item_decimal_quantity
ALTER TABLE `ShoppingListItem` MODIFY `quantity` DOUBLE NULL;

-- migration: 20261103120000_add_ai_provider_config
CREATE TABLE `AiProviderConfig` (
    `provider` ENUM('GEMINI', 'OPENROUTER') NOT NULL,
    `encryptedApiKey` TEXT NULL,
    `model` VARCHAR(128) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- migration: 20261124100000_add_access_tokens
CREATE TABLE `AccessToken` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `tokenPrefix` VARCHAR(16) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastUsedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    UNIQUE INDEX `AccessToken_tokenHash_key`(`tokenHash`),
    INDEX `AccessToken_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `AccessToken` ADD CONSTRAINT `AccessToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
