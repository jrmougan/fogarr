import type { PetCarePlanKind, PetIntervalUnit } from "./enums";
import type { PetSpecies } from "./species";

// Plantillas de pautas (RF-MAS-32). Ningún conjunto se publica sin que alguien lo haya revisado
// (RF-MAS-32 e): hoy solo existe `none`, vacío, y cada hogar crea sus pautas. NO se añade aquí ningún
// calendario de vacunas ni de desparasitaciones sin esa revisión.

export const PET_TEMPLATE_SETS = ["none"] as const;
export type PetTemplateSet = (typeof PET_TEMPLATE_SETS)[number];

export interface CarePlanTemplate {
  /** Estable. El nombre es `pets.template.<key>`. */
  key: string;
  kind: PetCarePlanKind;
  species: readonly PetSpecies[];
  intervalValue: number;
  intervalUnit: PetIntervalUnit;
}

const TEMPLATES: Readonly<Record<PetTemplateSet, readonly CarePlanTemplate[]>> = { none: [] };

export const carePlanTemplates = (set: PetTemplateSet, speciesKey: string): CarePlanTemplate[] => TEMPLATES[set].filter((template) => (template.species as readonly string[]).includes(speciesKey));
