import type { CountryProfile } from "./types";

/** Términos neutros y ninguna regla nacional (RF-VEH-26 b). */
export const genericProfile: CountryProfile = {
  key: "GENERIC",
  environmentalLabels: [],
  isUsualPlate: () => true,
  suggestInspection: () => null,
  recheckMonths: null,
  reducedFine: null,
  suggestEnvironmentalLabel: () => null,
};
