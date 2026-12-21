import { isPlainDate, toPlainDate, toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import { MAINTENANCE_ISSUE_SEVERITIES, type CreateIssueInput, type Issue, type MaintenanceIssueSeverity, type UpdateIssueInput } from "@fogarr/module-maintenance/domain/types";
import { centsText, parseCents } from "./numbers";
import { changedFields } from "./task-draft";

// Formulario de una incidencia: del borrador a la entrada de la API.

/** Cita con el profesional, en la zona del hogar. Sin día, no hay cita. */
export interface AppointmentDraft {
  date: string;
  time: string;
}

export interface IssueDraft {
  title: string;
  severity: MaintenanceIssueSeverity;
  description: string;
  propertyId: string;
  assetId: string;
  /** Solo sin elemento: con él, la estancia es la suya. */
  roomId: string;
  assignedToMemberId: string;
  contactId: string | null;
  appointment: AppointmentDraft;
  isUnderWarranty: boolean;
  estimateText: string;
}

export interface IssueFieldOptions {
  timeZone: string;
  /** Con `maintenance.issue.update`: responsable, contacto, cita y presupuesto. */
  manage: boolean;
  /** Con permiso para ver importes; sin él, el servidor rechaza escribirlos. */
  withCosts: boolean;
}

export const newIssueDraft = (preset: { propertyId?: string | undefined; assetId?: string | undefined } = {}): IssueDraft => ({
  title: "",
  severity: "NORMAL",
  description: "",
  propertyId: preset.propertyId ?? "",
  assetId: preset.assetId ?? "",
  roomId: "",
  assignedToMemberId: "",
  contactId: null,
  appointment: { date: "", time: "" },
  isUnderWarranty: false,
  estimateText: "",
});

export const appointmentToDraft = (appointmentAt: string | null, timeZone: string): AppointmentDraft => {
  if (!appointmentAt) return { date: "", time: "" };
  const instant = new Date(appointmentAt);
  return { date: toPlainDate(instant, timeZone), time: toPlainTime(instant, timeZone) };
};

/** ¿Se puede guardar? Vacía (sin cita) o con día y hora. */
export const appointmentValid = ({ date, time }: AppointmentDraft): boolean => (date === "" && time === "") || (isPlainDate(date) && /^\d{2}:\d{2}$/.test(time));

/** Instante que se envía; `null`, sin cita. */
export const appointmentInstant = ({ date, time }: AppointmentDraft, timeZone: string): string | null => (date === "" ? null : zonedInstant(date, time, timeZone).toISOString());

export const issueToDraft = (issue: Issue, options: { timeZone: string; decimal: string }): IssueDraft => ({
  title: issue.title,
  severity: MAINTENANCE_ISSUE_SEVERITIES.find((severity) => severity === issue.severity) ?? "NORMAL",
  description: issue.description ?? "",
  propertyId: issue.propertyId,
  assetId: issue.assetId ?? "",
  roomId: issue.assetId ? "" : (issue.roomId ?? ""),
  assignedToMemberId: issue.assignedToMemberId ?? "",
  contactId: issue.contactId,
  appointment: appointmentToDraft(issue.appointmentAt, options.timeZone),
  isUnderWarranty: issue.isUnderWarranty,
  estimateText: centsText(issue.estimatedCostCents, options.decimal),
});

export type IssueDraftError = "title" | "appointment" | "estimate";

export function issueDraftError(draft: IssueDraft): IssueDraftError | null {
  if (draft.title.trim() === "") return "title";
  if (!appointmentValid(draft.appointment)) return "appointment";
  return draft.estimateText.trim() !== "" && parseCents(draft.estimateText) === null ? "estimate" : null;
}

function fields(draft: IssueDraft, { timeZone, manage, withCosts }: IssueFieldOptions) {
  return {
    title: draft.title.trim(),
    severity: draft.severity,
    description: draft.description.trim() || null,
    ...(draft.propertyId ? { propertyId: draft.propertyId } : {}),
    assetId: draft.assetId || null,
    ...(draft.assetId ? {} : { roomId: draft.roomId || null }),
    isUnderWarranty: draft.isUnderWarranty,
    ...(manage
      ? {
          assignedToMemberId: draft.assignedToMemberId || null,
          contactId: draft.contactId,
          appointmentAt: appointmentInstant(draft.appointment, timeZone),
          ...(withCosts ? { estimatedCostCents: draft.estimateText.trim() === "" ? null : parseCents(draft.estimateText) } : {}),
        }
      : {}),
  };
}

/** Entrada de `issues.create`: solo lo que se ha rellenado, con el `id` del formulario (un reintento no la duplica). */
export function issueCreateInput(id: string, draft: IssueDraft, options: IssueFieldOptions): CreateIssueInput {
  const { title, isUnderWarranty, ...rest } = fields(draft, options);
  const filled = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null));
  return { id, title, ...filled, ...(isUnderWarranty ? { isUnderWarranty } : {}) };
}

export const issueUpdateInput = (draft: IssueDraft, original: IssueDraft, options: IssueFieldOptions): UpdateIssueInput => changedFields(fields(draft, options), fields(original, options));
