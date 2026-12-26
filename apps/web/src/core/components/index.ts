// Componentes transversales de la carcasa web (usan datos; las primitivas viven en `@/ui`).
export { AccountApiKeysPage } from "./account-api-keys-page";
export { AccountDeletePage } from "./account-delete-page";
export { AccountDevicesPage } from "./account-devices-page";
export { AccountHistoryPage } from "./account-history-page";
export { AccountLayout } from "./account-layout";
export { AccountNotificationsPage } from "./account-notifications-page";
export { AccountProfilePage } from "./account-profile-page";
export { AccountSecurityPage } from "./account-security-page";
export { AdminBackupsPage } from "./admin-backups-page";
export { AdminHouseholdsPage } from "./admin-households-page";
export { AdminLayout } from "./admin-layout";
export { AdminSettingsPage } from "./admin-settings-page";
export { AdminStatusPage } from "./admin-status-page";
export { AdminUserPage } from "./admin-user-page";
export { AdminUsersPage } from "./admin-users-page";
export { AllocatedCosts, type AllocatedCostsProps } from "./allocated-costs";
export { AppProviders } from "./app-providers";
export { AttachmentGallery, AttachmentGrid, type AttachmentGalleryProps, type AttachmentGridProps } from "./attachment-gallery";
export { AttachmentImage, type AttachmentImageProps } from "./attachment-image";
export { MoreSheet } from "./more-sheet";
export { AttachmentUploader, type AttachmentUploaderProps } from "./attachment-uploader";
export { CalendarPage } from "./calendar-page";
export { ActivityPage } from "./activity-page";
export { ActivityTimeline, type ActivityTimelineProps } from "./activity-timeline";
export { parseActivitySearch, type ActivitySearch } from "./activity-view";
export { ActivityWidget } from "./activity-widget";
export { ConfirmEmailPage } from "./confirm-email-page";
export { ContactDetailPage } from "./contact-detail-page";
export { ContactForm, type ContactFormProps } from "./contact-form";
export { ContactPicker, type ContactPickerProps } from "./contact-picker";
export { ContactsPage } from "./contacts-page";
export { CostBadge } from "./cost-badge";
export { CostField } from "./cost-field";
export { documentsLostWith, ExpenseDocumentsNotice } from "./expense-documents-notice";
export { CORE_WIDGETS } from "./core-widgets";
export { telHref } from "./contact-draft";
export { CustomizePage } from "./customize-page";
export { DashboardPage } from "./dashboard-page";
export { DocumentForm, type DocumentFormProps } from "./document-form";
export { DocumentList, type DocumentListProps } from "./document-list";
export { DocumentsPage } from "./documents-page";
export { ErrorPage } from "./error-page";
export { ForgotPasswordPage } from "./forgot-password-page";
export { HouseholdCreatePage } from "./household-create-page";
export { HouseholdShell } from "./household-shell";
export { HouseholdsPage } from "./households-page";
export { ImageViewer, type ImageViewerProps } from "./image-viewer";
export { InternalLink } from "./internal-link";
export { InvitePage } from "./invite-page";
export { LoginPage } from "./login-page";
export { ModulePlaceholderPage } from "./module-placeholder-page";
export { NotFoundPage } from "./not-found-page";
export { NotificationBell } from "./notification-bell";
export { NotificationsPage } from "./notifications-page";
export { OfflineBanner } from "./offline-banner";
export { PairPage } from "./pair-page";
export { PlaceholderWidget } from "./placeholder-widget";
export { RegisterPage } from "./register-page";
export { ReminderEditPage, ReminderNewPage } from "./reminder-form-page";
export {
  draftToCreateInput,
  draftToUpdateInput,
  newReminderDraft,
  reminderDraftError,
  reminderToDraft,
  type ReminderDraft,
  type ReminderDraftError,
} from "./reminder-draft";
export {
  LeadTimesField,
  MemberOrderField,
  ReminderAssignFields,
  ReminderDueFields,
  ReminderMissedField,
  ReminderRepeatFields,
  toggled,
  type ReminderPerson,
} from "./reminder-fields";
export { ReminderRow, useAssigneeText } from "./reminder-row";
export { formatReminderDay } from "./reminder-view";
export { RemindersPage } from "./reminders-page";
export { ResetPasswordPage } from "./reset-password-page";
export { ServerStatusCard } from "./server-status-card";
export { SettingsDangerPage } from "./settings-danger-page";
export { SettingsExportPage } from "./settings-export-page";
export { SettingsGeneralPage } from "./settings-general-page";
export { canSeeInvites, SettingsInvitesPage } from "./settings-invites-page";
export { SettingsLayout } from "./settings-layout";
export { SettingsMembersPage } from "./settings-members-page";
export { SettingsModulesPage } from "./settings-modules-page";
export { SetupPage } from "./setup-page";
export { TextAreaField } from "./textarea-field";
export { ThemeSelect } from "./theme-select";
export { useReminderActions, type ReminderActions } from "./use-reminder-actions";
export { parseTextSearch } from "./use-url-text";
export { useToday } from "./use-today";
export { WidgetBoundary, WidgetError, WidgetLoading } from "./widget-frame";
