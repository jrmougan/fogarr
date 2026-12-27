// API pública de `@fogarr/core/client`: hooks y funciones sin interfaz, comunes a web y aplicación.
export { ApiProvider, useApiContext, type ApiContextValue, type ApiProviderProps } from "./api-provider";
export { useApiSlice, useCoreApi, type ApiSlice } from "./use-api-slice";
export {
  useAccountRemovalCheck,
  useAccountSecurity,
  useChangeEmail,
  useChangePassword,
  useConfirmEmail,
  useSendEmailVerification,
  useCompletePasswordReset,
  useConfirmTwoFactor,
  useDisableTwoFactor,
  useRegenerateRecoveryCodes,
  useRemoveAccount,
  useRemoveOtherSessions,
  useRemoveSession,
  useSecurityEvents,
  useSessions,
  useRequestPasswordReset,
  useStartTwoFactor,
  useUnlinkSso,
  useUpdateMe,
} from "./use-account";
export {
  ADMIN_BACKUP_POLL_MS,
  useAdminBackups,
  useAdminDevices,
  useAdminHouseholds,
  useAdminSettings,
  useAdminUser,
  useAdminUsers,
  useConfirmAdmin,
  useCreateAdminResetLink,
  useCreateAdminUser,
  useInstanceStatus,
  useRevokeAdminDevice,
  useRunAdminBackup,
  useSendTestChat,
  useSendTestMail,
  useSetAdminSettings,
  useUpdateAdminHousehold,
  useUpdateAdminUser,
} from "./use-admin";
export { useApiKeys, useCreateApiKey, useRemoveApiKey } from "./use-api-keys";
export { attachmentContentPath, useAttachments, useRemoveAttachment, useUploadAttachment, type AttachmentEntityRef } from "./use-attachments";
export { useAllocateExpense, useCostField, useCosts, useCostTargets, useDeallocateExpense, useExpenseOffer, useFindSimilarCosts, useInvalidateCostProvider, useInvalidateCosts, useInvalidateCostTargets, useLinkCosts, type CostFieldOptions, type CostFieldState, type CostSubject } from "./use-costs";
export { canAllocateTo, checkCostField, isLinkableCost, type CostFieldOutput, type CostFieldProblem, type CostFieldValues } from "../lib/cost-field";
export {
  useContact,
  useContacts,
  useContactUsages,
  useCreateContact,
  useRemoveContact,
  useUpdateContact,
  type ContactFilters,
} from "./use-contacts";
export { useCreatePairing, useDevices, useRemoveDevice, useTestPush } from "./use-devices";
export { useCalendar, type CalendarFilters } from "./use-calendar";
export { useHouseholdSearch } from "./use-search";
export { useCreateDocument, useDocument, useDocuments, useRemoveDocument, useUpdateDocument, type DocumentFilters } from "./use-documents";
export { useResolvedEntities } from "./use-entities";
export {
  exportPollInterval,
  HOUSEHOLD_EXPORT_POLL_MS,
  householdExportPath,
  isExportInProgress,
  useHouseholdExport,
  useRequestHouseholdExport,
} from "./use-household-export";
export { isOwnDecision, useAcceptListProposal, useDismissListProposal, useListProposals, type AcceptListProposalResult } from "./use-list-proposals";
export { useCloseFirstSteps, useFirstSteps } from "./use-first-steps";
export { NOTIFICATION_POLL_MS, useMarkNotificationsRead, useNotifications, useUnreadNotificationCount } from "./use-notifications";
export { applyPreferenceChange, useNotificationPreferences, useSetNotificationPreferences } from "./use-notification-preferences";
export {
  useCompleteReminder,
  useCreateReminder,
  useReminder,
  useReminders,
  useRemoveReminder,
  useSkipReminder,
  useSnoozeReminder,
  useUpdateReminder,
  type ReminderFilters,
} from "./use-reminders";
export { useServerMeta } from "./use-server-meta";
export { procedureSince, serverSupports, useServerSupports } from "./use-server-supports";
export {
  useActivity,
  useActivityPages,
  useCan,
  useClaimInvite,
  useCreateHousehold,
  useSetMemberPreferences,
  useCreateInvite,
  useCreateMember,
  useHousehold,
  useHouseholdModules,
  useHouseholds,
  useInvitePreview,
  useInvites,
  useMembers,
  useRegister,
  useHouseholdRemovals,
  useRemoveHousehold,
  useRestoreHousehold,
  useRemoveMember,
  useRevokeInvite,
  useSetHouseholdStatus,
  useSetHouseholdType,
  useSetModule,
  useTransferOwnership,
  useUpdateHousehold,
  useUpdateMember,
} from "./use-households";
