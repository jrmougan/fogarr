import type { PlainDate } from "@fogarr/core/lib/dates";

/** Lo que depende del país (RF-VEH-26). Los nombres (ITV, IVTM) son textos: `vehicles.profile.<key>.*`. */
export interface CountryProfile {
  key: "ES" | "GENERIC";
  /** Distintivos ambientales que se ofrecen; vacío, no se pregunta. Textos en `vehicles.profile.<key>.label.<valor>`. */
  environmentalLabels: readonly string[];
  /** ¿La matrícula normalizada tiene la forma habitual? Sin patrón, siempre. */
  isUsualPlate(plate: string): boolean;
  /** Próxima inspección orientativa; `null` si no hay regla o faltan datos. */
  suggestInspection(input: InspectionSuggestionInput): PlainDate | null;
  /** Meses para repetir una inspección no favorable; `null`, a mano. */
  recheckMonths: number | null;
  /** Distintivo orientativo (RF-VEH-26b). */
  suggestEnvironmentalLabel(input: { fuelType: string; firstRegistrationDate: PlainDate | null }): string | null;
}

export interface InspectionSuggestionInput {
  type: string;
  firstRegistrationDate: PlainDate | null;
  /** Última inspección favorable, si la hay. */
  lastInspectionDate: PlainDate | null;
  today: PlainDate;
}
