import type { TaskRecurrence } from "./types";

// Plantillas de sistema (docs/spec/06-mantenimiento.md, apartado 4.5). Las siembra el servidor;
// aquí solo van claves: los textos son `maintenance.systemTemplate.<key>.title`, `.step.<id>` y
// `.supply.<n>`. Las periodicidades son ORIENTATIVAS y la interfaz lo dice (RF-MAN-23 d).

export interface SystemTemplate {
  key: string;
  recurrence: TaskRecurrence;
  assetCategoryKeys: readonly string[];
  requiresProfessional: boolean;
  suggestedMonth: number | null;
  icon: string;
  /** Cuántos pasos tiene: `s1`, `s2`… */
  steps: number;
  /** Cuántos consumibles tiene: `1`, `2`… */
  supplies: number;
}

const template = (
  key: string,
  recurrence: TaskRecurrence,
  assetCategoryKeys: readonly string[],
  icon: string,
  options: Partial<Pick<SystemTemplate, "requiresProfessional" | "suggestedMonth" | "steps" | "supplies">> = {},
): SystemTemplate => ({ key, recurrence, assetCategoryKeys, icon, requiresProfessional: false, suggestedMonth: null, steps: 0, supplies: 0, ...options });

const due = (every: number, unit: TaskRecurrence["unit"]): TaskRecurrence => ({ unit, every, anchor: "DUE" });
const done = (every: number, unit: TaskRecurrence["unit"]): TaskRecurrence => ({ unit, every, anchor: "COMPLETION" });

/** En el orden en que se ofrecen. */
export const SYSTEM_TEMPLATES: readonly SystemTemplate[] = [
  template("boilerService", due(1, "YEAR"), ["boiler"], "Flame", { requiresProfessional: true, suggestedMonth: 9, steps: 3 }),
  template("gasInspection", due(5, "YEAR"), ["boiler", "hob"], "Flame", { requiresProfessional: true, steps: 2 }),
  template("radiatorBleed", due(1, "YEAR"), ["radiator", "boiler"], "Flame", { suggestedMonth: 10, steps: 3 }),
  template("acFilterClean", done(3, "MONTH"), ["airConditioner", "heatPump"], "Snowflake", { steps: 3 }),
  template("acService", due(1, "YEAR"), ["airConditioner", "heatPump"], "Snowflake", { requiresProfessional: true, suggestedMonth: 5 }),
  template("softenerSalt", done(1, "MONTH"), ["waterSoftener"], "Droplets", { supplies: 1 }),
  template("softenerService", due(1, "YEAR"), ["waterSoftener"], "Droplets", { requiresProfessional: true }),
  template("osmosisFilters", done(6, "MONTH"), ["osmosis"], "Droplets", { steps: 3, supplies: 1 }),
  template("waterHeaterService", due(1, "YEAR"), ["waterHeater"], "Droplets", { steps: 3 }),
  template("gutterCleaning", due(1, "YEAR"), ["gutter", "roof"], "House", { suggestedMonth: 10 }),
  template("roofInspection", due(1, "YEAR"), ["roof"], "House", { suggestedMonth: 9 }),
  template("chimneySweep", due(1, "YEAR"), ["fireplace"], "Flame", { requiresProfessional: true, suggestedMonth: 9 }),
  template("smokeDetectorTest", due(6, "MONTH"), ["smokeDetector"], "Bell", { steps: 2, supplies: 1 }),
  template("rcdTest", due(6, "MONTH"), ["electricalPanel"], "Zap", { steps: 2 }),
  template("extractorFilter", done(3, "MONTH"), ["extractorHood"], "Repeat"),
  template("dishwasherFilter", done(1, "MONTH"), ["dishwasher"], "WashingMachine"),
  template("washingMachineClean", done(3, "MONTH"), ["washingMachine"], "WashingMachine", { steps: 4 }),
  template("dryerLintDuct", done(6, "MONTH"), ["dryer"], "WashingMachine"),
  template("fridgeCoils", done(1, "YEAR"), ["fridge", "freezer"], "Refrigerator"),
  template("drainCleaning", done(6, "MONTH"), ["plumbing"], "Droplets"),
  template("sealantCheck", due(1, "YEAR"), [], "Droplets"),
  template("septicTankEmpty", due(2, "YEAR"), ["septicTank"], "Droplets", { requiresProfessional: true }),
  template("solarPanelClean", due(1, "YEAR"), ["solarPanels"], "Sun", { suggestedMonth: 4 }),
  template("irrigationCheck", due(1, "YEAR"), ["irrigation"], "Droplets", { suggestedMonth: 4 }),
  template("poolWinterize", due(1, "YEAR"), ["pool"], "Droplets", { suggestedMonth: 10 }),
  template("pestControl", due(1, "YEAR"), [], "House", { requiresProfessional: true }),
  template("mattressRotate", done(6, "MONTH"), ["mattress"], "Repeat"),
  template("seasonOpen", due(1, "YEAR"), [], "House", { suggestedMonth: 6, steps: 3 }),
  template("seasonClose", due(1, "YEAR"), [], "House", { suggestedMonth: 9, steps: 4 }),
];
