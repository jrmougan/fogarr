import type { ContactKind } from "@fogarr/core/kernel";
import { normalizeText } from "@fogarr/core/lib/text";
import type { MaintenanceAssetKind } from "./types";

// Catálogos cerrados del módulo (docs/spec/06-mantenimiento.md, apartado 4.3): las claves son
// cadenas, no enumerados de base de datos, y se traducen con `maintenance.assetCategory.<key>` y
// `maintenance.roomKind.<key>`. Una clave desconocida se pinta como `other`.

export interface AssetCategory {
  key: string;
  kind: MaintenanceAssetKind;
  /** Icono lucide. */
  icon: string;
  /** Tipos de contacto que se proponen primero (`<ContactPicker kinds>`). */
  contactKinds: readonly ContactKind[];
}

const category = (key: string, kind: MaintenanceAssetKind, icon: string, ...contactKinds: ContactKind[]): AssetCategory => ({ key, kind, icon, contactKinds });

export const ASSET_CATEGORIES: readonly AssetCategory[] = [
  category("boiler", "INSTALLATION", "Flame", "hvac", "gasTechnician"),
  category("waterHeater", "INSTALLATION", "Droplets", "plumber", "hvac"),
  category("airConditioner", "INSTALLATION", "Snowflake", "hvac"),
  category("heatPump", "INSTALLATION", "Snowflake", "hvac"),
  category("radiator", "INSTALLATION", "Flame", "hvac", "plumber"),
  category("fireplace", "INSTALLATION", "Flame", "cleaning", "builder"),
  category("waterSoftener", "INSTALLATION", "Droplets", "plumber"),
  category("osmosis", "INSTALLATION", "Droplets", "plumber"),
  category("washingMachine", "APPLIANCE", "WashingMachine", "applianceService"),
  category("dryer", "APPLIANCE", "WashingMachine", "applianceService"),
  category("dishwasher", "APPLIANCE", "WashingMachine", "applianceService"),
  category("fridge", "APPLIANCE", "Refrigerator", "applianceService"),
  category("freezer", "APPLIANCE", "Refrigerator", "applianceService"),
  category("oven", "APPLIANCE", "Flame", "applianceService"),
  category("hob", "APPLIANCE", "Flame", "applianceService", "gasTechnician"),
  category("extractorHood", "APPLIANCE", "Package", "applianceService"),
  category("microwave", "APPLIANCE", "Package", "applianceService"),
  category("smallAppliance", "APPLIANCE", "Package", "applianceService"),
  category("tv", "ELECTRONICS", "Tv", "shop"),
  category("router", "ELECTRONICS", "Router", "utility"),
  category("alarm", "INSTALLATION", "Bell", "electrician"),
  category("smokeDetector", "INSTALLATION", "Bell", "electrician"),
  category("electricalPanel", "INSTALLATION", "Zap", "electrician"),
  category("plumbing", "INSTALLATION", "Droplets", "plumber"),
  category("solarPanels", "INSTALLATION", "Sun", "electrician"),
  category("evCharger", "INSTALLATION", "Zap", "electrician"),
  category("septicTank", "INSTALLATION", "Droplets", "plumber"),
  category("pool", "INSTALLATION", "Droplets", "plumber"),
  category("irrigation", "INSTALLATION", "Droplets", "gardener"),
  category("gutter", "STRUCTURE", "House", "builder"),
  category("roof", "STRUCTURE", "House", "builder"),
  category("window", "STRUCTURE", "House", "carpenter"),
  category("blind", "STRUCTURE", "House", "carpenter"),
  category("garageDoor", "STRUCTURE", "House", "locksmith"),
  category("furniture", "FURNITURE", "Package", "carpenter"),
  category("mattress", "FURNITURE", "Package", "shop"),
  category("other", "OTHER", "Package"),
];

export const ASSET_CATEGORY_KEYS: readonly string[] = ASSET_CATEGORIES.map((item) => item.key);
const OTHER_CATEGORY = ASSET_CATEGORIES.at(-1) as AssetCategory;

/** Categoría de una clave; una desconocida, `other`. */
export const assetCategory = (key: string): AssetCategory => ASSET_CATEGORIES.find((item) => item.key === key) ?? OTHER_CATEGORY;

export const ROOM_KINDS = ["kitchen", "livingRoom", "bedroom", "bathroom", "hallway", "office", "laundry", "garage", "storage", "terrace", "garden", "exterior", "other"] as const;
/** Conjunto que se ofrece al crear una vivienda (RF-MAN-03 a). */
export const SUGGESTED_ROOM_KINDS = ["kitchen", "livingRoom", "bathroom", "bedroom", "exterior"] as const;

/** Categoría que se preselecciona al escribir el nombre (F-01): la primera cuya etiqueta empieza por alguna palabra escrita de 3 letras o más. */
export function suggestCategory(name: string, labels: ReadonlyArray<{ key: string; label: string }>): string | null {
  const words = normalizeText(name).split(" ").filter((word) => word.length >= 3);
  if (words.length === 0) return null;
  const full = words.join(" ");
  const candidates = labels.filter((item) => item.key !== "other").map((item) => ({ key: item.key, label: normalizeText(item.label) }));
  const whole = candidates.find((item) => item.label.startsWith(full));
  if (whole) return whole.key;
  return candidates.find((item) => words.some((word) => item.label.split(" ")[0]?.startsWith(word)))?.key ?? null;
}
