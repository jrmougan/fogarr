import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { CountryProfile, InspectionSuggestionInput } from "./types";

// Perfil de España. Periodicidades de ITV para uso particular: Real Decreto 920/2017, artículo 6.1 y 6.5
// (BOE-A-2017-12841; docs/spec/05-vehiculos.md, apartado 3.13). ORIENTATIVAS: la fecha que manda es la
// que confirma la persona o la del informe.

interface Rule {
  firstYears: number;
  /** De la edad más alta a la más baja: a partir de esos años, cada tantos meses. */
  steps: ReadonlyArray<{ fromYears: number; months: number }>;
}
const every2Years = (firstYears: number): Rule => ({ firstYears, steps: [{ fromYears: 0, months: 24 }] });
// M1; una autocaravana lo es.
const CAR: Rule = { firstYears: 4, steps: [{ fromYears: 10, months: 12 }, { fromYears: 0, months: 24 }] };
const RULES: Readonly<Record<string, Rule>> = {
  CAR,
  MOTORHOME: CAR,
  // Resto de la categoría L.
  MOTORCYCLE: every2Years(4),
  // L1e.
  MOPED: every2Years(3),
  // N1, también los vehículos mixtos (6.3).
  VAN: { firstYears: 2, steps: [{ fromYears: 10, months: 6 }, { fromYears: 6, months: 12 }, { fromYears: 0, months: 24 }] },
};
// Sin regla, a propósito: un remolque puede ser una caravana (exenta seis años y luego cada dos), uno
// de carga de más de 750 kg (cada año desde el primero) o uno ligero, y el tipo no lo distingue.

/** Pasarla en los treinta días naturales anteriores al vencimiento conserva la fecha (6.5). */
const EARLY_DAYS = 30;

/** La siguiente a una inspección hecha ese día, según la edad que tenía entonces. El día justo del aniversario cuenta ya como la edad mayor: avisa antes, nunca después. */
function nextAfter(rule: Rule, registered: PlainDate, inspected: PlainDate): PlainDate {
  const step = rule.steps.find(({ fromYears }) => inspected >= addToPlainDate(registered, { years: fromYears }));
  return addToPlainDate(inspected, { months: step?.months ?? 24 });
}

function suggestInspection({ type, firstRegistrationDate, lastInspectionDate, previousValidUntil = null, today }: InspectionSuggestionInput): PlainDate | null {
  const rule = RULES[type];
  if (!rule || firstRegistrationDate === null) return null;
  if (lastInspectionDate !== null && lastInspectionDate >= firstRegistrationDate) {
    const first = addToPlainDate(firstRegistrationDate, { years: rule.firstYears });
    // La norma habla del vencimiento de una inspección ANTERIOR: la primera cuenta desde que se pasa.
    const early = previousValidUntil !== null && previousValidUntil > first && lastInspectionDate <= previousValidUntil && lastInspectionDate >= addToPlainDate(previousValidUntil, { days: -EARLY_DAYS });
    const next = nextAfter(rule, firstRegistrationDate, early ? previousValidUntil : lastInspectionDate);
    // Una inspección voluntaria antes de la primera obligatoria no la adelanta.
    return next < first ? first : next;
  }
  // Sin inspecciones apuntadas: la primera de la serie que no haya pasado ya.
  let due = addToPlainDate(firstRegistrationDate, { years: rule.firstYears });
  while (due < today) due = nextAfter(rule, firstRegistrationDate, due);
  return due;
}

const HYBRIDS = new Set(["HYBRID_GASOLINE", "HYBRID_DIESEL", "LPG_BIFUEL", "CNG_BIFUEL"]);
function suggestEnvironmentalLabel({ fuelType, firstRegistrationDate: date }: { fuelType: string; firstRegistrationDate: PlainDate | null }): string | null {
  if (fuelType === "ELECTRIC" || fuelType === "HYDROGEN") return "0";
  if (HYBRIDS.has(fuelType)) return "ECO";
  if (date === null) return null;
  if (fuelType === "GASOLINE") return date >= "2006-01-01" ? "C" : date >= "2001-01-01" ? "B" : "NONE";
  if (fuelType === "DIESEL") return date >= "2015-09-01" ? "C" : date >= "2006-01-01" ? "B" : "NONE";
  return null;
}

/** Actual (0000BBB), ciclomotores (C0000BBB), remolques (R0000BBB) y las provinciales. */
const PLATES = [/^\d{4}[BCDFGHJKLMNPRSTVWXYZ]{3}$/, /^[CR]\d{4}[BCDFGHJKLMNPRSTVWXYZ]{3}$/, /^[A-Z]{1,2}\d{4}[A-Z]{1,2}$/, /^[A-Z]{1,2}\d{1,6}$/];

export const spainProfile: CountryProfile = {
  key: "ES",
  environmentalLabels: ["0", "ECO", "C", "B", "NONE"],
  isUsualPlate: (plate) => PLATES.some((pattern) => pattern.test(plate)),
  suggestInspection,
  recheckMonths: 2,
  reducedFine: { days: 20, percent: 50 },
  suggestEnvironmentalLabel,
};
