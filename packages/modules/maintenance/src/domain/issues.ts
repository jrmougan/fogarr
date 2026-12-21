import type { MaintenanceIssueSeverity, MaintenanceIssueStatus } from "./types";

// Incidencias (docs/spec/06-mantenimiento.md, apartado 4.6).

const TRANSITIONS: Record<MaintenanceIssueStatus, readonly MaintenanceIssueStatus[]> = {
  OPEN: ["IN_PROGRESS", "WAITING", "RESOLVED", "DISCARDED"],
  IN_PROGRESS: ["OPEN", "WAITING", "RESOLVED", "DISCARDED"],
  WAITING: ["OPEN", "IN_PROGRESS", "RESOLVED", "DISCARDED"],
  RESOLVED: ["OPEN"],
  DISCARDED: ["OPEN"],
};

export const nextIssueStatuses = (from: MaintenanceIssueStatus): readonly MaintenanceIssueStatus[] => TRANSITIONS[from];
export const canTransitionIssue = (from: MaintenanceIssueStatus, to: MaintenanceIssueStatus): boolean => TRANSITIONS[from].includes(to);

/** Las que siguen pendientes de arreglar. */
export const UNRESOLVED_ISSUE_STATUSES = ["OPEN", "IN_PROGRESS", "WAITING"] as const satisfies readonly MaintenanceIssueStatus[];
export const isUnresolvedIssue = (status: string): boolean => (UNRESOLVED_ISSUE_STATUSES as readonly string[]).includes(status);

/** Para ordenar: la más grave, primero. */
export const ISSUE_SEVERITY_RANK: Record<MaintenanceIssueSeverity, number> = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

export const ISSUE_APPOINTMENT_REMINDER = {
  kind: "maintenance.issue.appointment",
  dedupeKey: (issueId: string) => `maintenance:issue:${issueId}:appointment`,
  /** Un día y dos horas antes. */
  leadTimes: [1_440, 120],
} as const;
