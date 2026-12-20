// API pública de `@fogarr/core/client`: hooks y funciones sin interfaz, comunes a web y aplicación.
export { ApiProvider, useApiContext, type ApiContextValue, type ApiProviderProps } from "./api-provider";
export { useApiSlice, useCoreApi, type ApiSlice } from "./use-api-slice";
export { useChangePassword, useCompletePasswordReset, useUpdateMe } from "./use-account";
export { useApiKeys, useCreateApiKey, useRemoveApiKey } from "./use-api-keys";
export { attachmentContentPath, useAttachments, useRemoveAttachment, useUploadAttachment, type AttachmentEntityRef } from "./use-attachments";
export { useCreatePairing, useDevices, useRemoveDevice, useTestPush } from "./use-devices";
export { useResolvedEntities } from "./use-entities";
export {
  exportPollInterval,
  HOUSEHOLD_EXPORT_POLL_MS,
  householdExportPath,
  isExportInProgress,
  useHouseholdExport,
  useRequestHouseholdExport,
} from "./use-household-export";
export { NOTIFICATION_POLL_MS, useMarkNotificationsRead, useNotifications, useUnreadNotificationCount } from "./use-notifications";
export { useServerMeta } from "./use-server-meta";
export { procedureSince, serverSupports, useServerSupports } from "./use-server-supports";
export {
  useActivity,
  useCan,
  useClaimInvite,
  useCreateHousehold,
  useCreateInvite,
  useCreateMember,
  useHousehold,
  useHouseholdModules,
  useHouseholds,
  useInvitePreview,
  useInvites,
  useMembers,
  useRegister,
  useRemoveMember,
  useRevokeInvite,
  useSetHouseholdStatus,
  useSetModule,
  useUpdateHousehold,
  useUpdateMember,
} from "./use-households";
