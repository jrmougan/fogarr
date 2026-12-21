import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { CountryProfile, InspectionSuggestionInput } from "./types";

// Perfil de España. Periodicidades de ITV para uso particular (docs/spec/05-vehiculos.md, apartado
// 3.13), ORIENTATIVAS y pendientes de contrastar con la normativa: la fecha que manda es la que
// confirma la persona o la del informe.

interface Rule {
  firstYears: number;
  /** De la edad más alta a la más baja: a partir de esos años, cada tantos meses. */
  steps: ReadonlyArray<{ fromYears: number; months: number }>;
}
const every2Years = (firstYears: number): Rule => ({ firstYears, steps: [{ fromYears: 0, months: 24 }] });
const CAR: Rule = { firstYears: 4, steps: [{ fromYears: 10, months: 12 }, { fromYears: 0, months: 24 }] };
const RULES: Readonly<Record<string, Rule>> = {
  CAR,
  MOTORHOME: CAR,
  MOTORCYCLE: every2Years(4),
  MOPED: every2Years(3),
  VAN: { firstYears: 2, steps: [{ fromYears: 10, months: 6 }, { fromYears: 6, months: 12 }, { fromYears: 0, months: 24 }] },
  TRAILER: every2Years(6),
};

/** La siguiente a una inspección hecha ese día, según la edad que tenía entonces. */
function nextAfter(rule: Rule, registered: PlainDate, inspected: PlainDate): PlainDate {
  const step = rule.steps.find(({ fromYears }) => inspected >= addToPlainDate(registered, { years: fromYears }));
  return addToPlainDate(inspected, { months: step?.months ?? 24 });
}

function suggestInspection({ type, firstRegistrationDate, lastInspectionDate, today }: InspectionSuggestionInput): PlainDate | null {
  const rule = RULES[type];
  if (!rule || firstRegistrationDate === null) return null;
  if (lastInspectionDate !== null && lastInspectionDate >= firstRegistrationDate) {
    const first = addToPlainDate(firstRegistrationDate, { years: rule.firstYears });
    const next = nextAfter(rule, firstRegistrationDate, lastInspectionDate);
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
  suggestEnvironmentalLabel,
};
