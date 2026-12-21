import { ASSET_CATEGORY_KEYS } from "@fogarr/module-maintenance/domain/catalogs";
import { isPlainDate } from "@fogarr/core/lib/dates";
import {
  COST_REPORT_GROUPS,
  ISSUE_LIST_STATUSES,
  MAINTENANCE_ASSET_STATUSES,
  MAINTENANCE_CONTRACT_KINDS,
  MAINTENANCE_INTERVENTION_KINDS,
  MAINTENANCE_ISSUE_SEVERITIES,
  type CostReportGroup,
  type MaintenanceAssetStatus,
  type MaintenanceContractKind,
  type MaintenanceInterventionKind,
  type MaintenanceIssueSeverity,
} from "@fogarr/module-maintenance/domain/types";

// Parámetros de la URL de las pantallas de Mantenimiento: lo que no vale se ignora, para que un
// enlace antiguo o mal copiado abra la pantalla sin filtro en lugar de fallar.

type Raw = Record<string, unknown>;

const text = (raw: Raw, key: string): string | undefined => {
  const value = raw[key];
  return typeof value === "string" && value.trim() !== "" && value.length <= 100 ? value : undefined;
};
const oneOf = <T extends string>(raw: Raw, key: string, values: readonly T[]): T | undefined => values.find((value) => value === raw[key]);
const day = (raw: Raw, key: string): string | undefined => {
  const value = text(raw, key);
  return value && isPlainDate(value) ? value : undefined;
};

/** Quita las claves sin valor: con `exactOptionalPropertyTypes`, ausente no es `undefined`. */
export function compact<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== "")) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export interface PropertySearch {
  propertyId?: string;
}
export const parsePropertySearch = (raw: Raw): PropertySearch => compact({ propertyId: text(raw, "propertyId") });

export const TASK_VIEWS = ["pending", "mine", "all"] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export interface TaskSearch extends PropertySearch {
  view?: TaskView;
  memberId?: string;
  roomId?: string;
  assetId?: string;
}
export const parseTaskSearch = (raw: Raw): TaskSearch =>
  compact({ ...parsePropertySearch(raw), view: oneOf(raw, "view", TASK_VIEWS), memberId: text(raw, "memberId"), roomId: text(raw, "roomId"), assetId: text(raw, "assetId") });

export const ASSET_GROUPS = ["room", "category"] as const;
export type AssetGroup = (typeof ASSET_GROUPS)[number];
export interface AssetSearch extends PropertySearch {
  q?: string;
  group?: AssetGroup;
  status?: MaintenanceAssetStatus;
  categoryKey?: string;
  roomId?: string;
}
export const parseAssetSearch = (raw: Raw): AssetSearch =>
  compact({
    ...parsePropertySearch(raw),
    q: text(raw, "q"),
    group: oneOf(raw, "group", ASSET_GROUPS),
    status: oneOf(raw, "status", MAINTENANCE_ASSET_STATUSES),
    categoryKey: oneOf(raw, "categoryKey", ASSET_CATEGORY_KEYS),
    roomId: text(raw, "roomId"),
  });

export const ASSET_TABS = ["summary", "history", "tasks", "documents"] as const;
export type AssetTab = (typeof ASSET_TABS)[number];
export const parseAssetTab = (raw: Raw): { tab?: AssetTab } => compact({ tab: oneOf(raw, "tab", ASSET_TABS) });

export interface HistorySearch extends PropertySearch {
  assetId?: string;
  kind?: MaintenanceInterventionKind;
  from?: string;
  to?: string;
}
export const parseHistorySearch = (raw: Raw): HistorySearch =>
  compact({ ...parsePropertySearch(raw), assetId: text(raw, "assetId"), kind: oneOf(raw, "kind", MAINTENANCE_INTERVENTION_KINDS), from: day(raw, "from"), to: day(raw, "to") });

export type IssueStatusFilter = (typeof ISSUE_LIST_STATUSES)[number];
export interface IssueSearch extends PropertySearch {
  /** Sin él, las que siguen sin resolver. */
  status?: IssueStatusFilter;
  severity?: MaintenanceIssueSeverity;
  /** Responsable. */
  memberId?: string;
}
export const parseIssueSearch = (raw: Raw): IssueSearch =>
  compact({ ...parsePropertySearch(raw), status: oneOf(raw, "status", ISSUE_LIST_STATUSES), severity: oneOf(raw, "severity", MAINTENANCE_ISSUE_SEVERITIES), memberId: text(raw, "memberId") });

const flag = (raw: Raw, key: string): true | undefined => (raw[key] === true || raw[key] === 1 || raw[key] === "1" ? true : undefined);

export interface ContractSearch extends PropertySearch {
  kind?: MaintenanceContractKind;
  /** También los dados de baja. */
  ended?: true;
}
export const parseContractSearch = (raw: Raw): ContractSearch => compact({ ...parsePropertySearch(raw), kind: oneOf(raw, "kind", MAINTENANCE_CONTRACT_KINDS), ended: flag(raw, "ended") });

export interface ReportSearch extends PropertySearch {
  /** Sin él, por elemento. */
  groupBy?: CostReportGroup;
  from?: string;
  to?: string;
}
export const parseReportSearch = (raw: Raw): ReportSearch => compact({ ...parsePropertySearch(raw), groupBy: oneOf(raw, "groupBy", COST_REPORT_GROUPS), from: day(raw, "from"), to: day(raw, "to") });

/** Alta de una tarea o de un trabajo desde una ficha, una plantilla o una incidencia. */
export interface PresetSearch extends PropertySearch {
  assetId?: string;
  template?: string;
  issueId?: string;
}
export const parsePresetSearch = (raw: Raw): PresetSearch => compact({ ...parsePropertySearch(raw), assetId: text(raw, "assetId"), template: text(raw, "template"), issueId: text(raw, "issueId") });
/** `?edit=1`: la ficha de un trabajo se abre ya en edición («Añadir detalles»). */
export const parseEditSearch = (raw: Raw): { edit?: true } => compact({ edit: flag(raw, "edit") });
