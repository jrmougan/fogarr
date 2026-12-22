import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { VEHICLE_ISSUE_SEVERITIES, type CreateIssueInput, type Issue, type UpdateIssueInput, type VehicleIssueSeverity } from "../domain/types";
import { parseKm } from "./number-text";
import { changedFields, isKmText, kmText } from "./use-service-record-form";

// Formulario de una avería (RF-VEH-18) sin interfaz, común a la web y la aplicación.

export interface IssueDraft {
  title: string;
  severity: VehicleIssueSeverity;
  occurredDate: string;
  odometer: string;
  description: string;
  /** Solo cuenta en una ya resuelta. */
  resolvedDate: string;
}

export const newIssueDraft = (today: PlainDate): IssueDraft => ({ title: "", severity: "MEDIUM", occurredDate: today, odometer: "", description: "", resolvedDate: "" });

export const issueToDraft = (issue: Issue): IssueDraft => ({
  title: issue.title,
  severity: isKnownValue(VEHICLE_ISSUE_SEVERITIES, issue.severity) ? issue.severity : "MEDIUM",
  occurredDate: issue.occurredDate,
  odometer: kmText(issue.odometerKm),
  description: issue.description ?? "",
  resolvedDate: issue.resolvedDate ?? "",
});

/** Una avería se resuelve el día en que ocurre o después, nunca en el futuro. */
export const isResolvedDate = (date: string, occurredDate: string, today: PlainDate): date is PlainDate => isPlainDate(date) && date >= occurredDate && date <= today;

export type IssueProblem = "title" | "occurredDate" | "odometer" | "resolvedDate";

export function issueProblem(draft: IssueDraft, today: PlainDate, isResolved = false): IssueProblem | null {
  if (draft.title.trim() === "") return "title";
  if (!isPlainDate(draft.occurredDate) || draft.occurredDate > today) return "occurredDate";
  if (!isKmText(draft.odometer)) return "odometer";
  return isResolved && !isResolvedDate(draft.resolvedDate, draft.occurredDate, today) ? "resolvedDate" : null;
}

const fields = (draft: IssueDraft) => ({
  title: draft.title.trim(),
  severity: draft.severity,
  occurredDate: draft.occurredDate,
  odometerKm: parseKm(draft.odometer),
  description: draft.description.trim() || null,
});

/** `id`, el mismo en cada reintento: repetir el alta no la duplica. */
export const issueCreateInput = (id: string, draft: IssueDraft): CreateIssueInput => ({ id, ...fields(draft) });

/** Solo lo que cambia. */
export const issueUpdateInput = (draft: IssueDraft, issue: Issue): UpdateIssueInput => ({
  ...changedFields(fields(draft), fields(issueToDraft(issue))),
  ...(issue.status === "RESOLVED" && draft.resolvedDate !== (issue.resolvedDate ?? "") ? { resolvedDate: draft.resolvedDate } : {}),
});

/** Con `issue`, edita. */
export function useIssueForm({ today, issue }: { today: PlainDate; issue?: Issue | undefined }) {
  const [id] = useState(createId);
  const [draft, setDraft] = useState(() => (issue ? issueToDraft(issue) : newIssueDraft(today)));
  return {
    /** El del alta. */
    id,
    draft,
    set: (patch: Partial<IssueDraft>) => setDraft((current) => ({ ...current, ...patch })),
    problem: issueProblem(draft, today, issue?.status === "RESOLVED"),
  };
}
