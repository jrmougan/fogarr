// Enumerados de «Vehículos» (docs/spec/05-vehiculos.md, apartado 4.1). Los valores nuevos, al final.

export const VEHICLE_TYPES = ["CAR", "VAN", "MOTORHOME", "MOTORCYCLE", "MOPED", "BICYCLE", "EBIKE", "KICK_SCOOTER", "TRAILER", "OTHER"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
export const VEHICLE_FUEL_TYPES = [
  "GASOLINE", "DIESEL", "ELECTRIC", "HYBRID_GASOLINE", "HYBRID_DIESEL", "PLUGIN_HYBRID_GASOLINE",
  "PLUGIN_HYBRID_DIESEL", "LPG_BIFUEL", "CNG_BIFUEL", "HYDROGEN", "NONE", "OTHER",
] as const;
export type VehicleFuelType = (typeof VEHICLE_FUEL_TYPES)[number];
export const VEHICLE_ENERGY_KINDS = ["GASOLINE", "DIESEL", "LPG", "CNG", "HYDROGEN", "ELECTRICITY"] as const;
export type VehicleEnergyKind = (typeof VEHICLE_ENERGY_KINDS)[number];
export const VEHICLE_CHARGE_KINDS = ["HOME", "PUBLIC_AC", "PUBLIC_DC"] as const;
export type VehicleChargeKind = (typeof VEHICLE_CHARGE_KINDS)[number];
export const VEHICLE_OWNERSHIP_KINDS = ["OWNED", "FINANCED", "LEASED", "COMPANY"] as const;
export type VehicleOwnershipKind = (typeof VEHICLE_OWNERSHIP_KINDS)[number];
export const VEHICLE_ARCHIVE_REASONS = ["SOLD", "SCRAPPED", "OTHER"] as const;
export type VehicleArchiveReason = (typeof VEHICLE_ARCHIVE_REASONS)[number];
/** `REPLACEMENT`: cambio de cuentakilómetros (RF-VEH-50). */
export const VEHICLE_ODOMETER_SOURCES = ["MANUAL", "REFUEL", "SERVICE", "INSPECTION", "ISSUE", "PURCHASE", "SALE", "REPLACEMENT"] as const;
export type VehicleOdometerSource = (typeof VEHICLE_ODOMETER_SOURCES)[number];
export const VEHICLE_SERVICE_KINDS = ["MAINTENANCE", "REPAIR", "TYRES", "BODYWORK", "OTHER"] as const;
export type VehicleServiceKind = (typeof VEHICLE_SERVICE_KINDS)[number];
export const VEHICLE_INSPECTION_RESULTS = ["FAVORABLE", "FAVORABLE_WITH_DEFECTS", "UNFAVORABLE", "NEGATIVE"] as const;
export type VehicleInspectionResult = (typeof VEHICLE_INSPECTION_RESULTS)[number];
export const VEHICLE_INSPECTION_DATE_SOURCES = ["SUGGESTED", "FROM_INSPECTION", "MANUAL"] as const;
export type VehicleInspectionDateSource = (typeof VEHICLE_INSPECTION_DATE_SOURCES)[number];
export const VEHICLE_INSURANCE_COVERAGES = ["THIRD_PARTY", "THIRD_PARTY_PLUS", "COMPREHENSIVE_EXCESS", "COMPREHENSIVE", "OTHER"] as const;
export type VehicleInsuranceCoverage = (typeof VEHICLE_INSURANCE_COVERAGES)[number];
export const VEHICLE_PAYMENT_FREQUENCIES = ["ANNUAL", "SEMIANNUAL", "QUARTERLY", "MONTHLY"] as const;
export type VehiclePaymentFrequency = (typeof VEHICLE_PAYMENT_FREQUENCIES)[number];
export const VEHICLE_ISSUE_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "IMMOBILIZED"] as const;
export type VehicleIssueSeverity = (typeof VEHICLE_ISSUE_SEVERITIES)[number];
export const VEHICLE_ISSUE_STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"] as const;
export type VehicleIssueStatus = (typeof VEHICLE_ISSUE_STATUSES)[number];
/** Sigue pendiente de arreglar. */
export const isOpenIssue = (status: string): boolean => status === "OPEN" || status === "IN_PROGRESS";
export const VEHICLE_FINE_STATUSES = ["PENDING", "PAID", "APPEALED", "CANCELLED"] as const;
export type VehicleFineStatus = (typeof VEHICLE_FINE_STATUSES)[number];
export const VEHICLE_OTHER_COST_KINDS = ["PARKING", "TOLL", "WASH", "ACCESSORY", "FINANCING", "RENTAL", "ROADSIDE", "OTHER"] as const;
export type VehicleOtherCostKind = (typeof VEHICLE_OTHER_COST_KINDS)[number];

/** Estado calculado de un vencimiento, de menos a más urgente. */
export const DUE_STATUSES = ["OK", "DUE_SOON", "OVERDUE"] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
/** Qué vence. */
export const DUE_KINDS = ["INSPECTION", "INSPECTION_RECHECK", "INSURANCE", "SERVICE", "DOCUMENT", "TAX", "FINE"] as const;
export type DueKind = (typeof DUE_KINDS)[number];
/** Categorías del desglose de costes (RF-VEH-41). */
export const VEHICLE_COST_CATEGORIES = ["FUEL", "SERVICE", "REPAIR", "TYRES", "INSPECTION", "INSURANCE", "TAX", "FINE", "OTHER", "ALLOCATED"] as const;
export type VehicleCostCategory = (typeof VEHICLE_COST_CATEGORIES)[number];
/** Qué es cada entrada del historial unificado. */
export const TIMELINE_KINDS = ["REFUEL", "SERVICE", "INSPECTION", "INSURANCE", "TAX", "FINE", "OTHER_COST", "ISSUE", "ODOMETER"] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
/** Avisos que no impiden guardar. */
export const VEHICLE_WARNINGS = ["ODOMETER_JUMP", "VIN_SUSPICIOUS", "PLATE_FORMAT_UNUSUAL", "POLICY_OVERLAP"] as const;
export type VehicleWarning = (typeof VEHICLE_WARNINGS)[number];
