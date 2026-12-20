/**
 * Catálogo CERRADO de tipos de contacto de la agenda del hogar (docs/spec/01-nucleo.md,
 * RF-NUC-165 y apartado 4.5). En la API va como `openEnum`: un cliente antiguo que reciba un
 * tipo nuevo lo pinta como «Otro». Añadir uno es un cambio aditivo; quitarlo, no.
 */
export const CONTACT_KIND_GROUPS = {
  pets: ["vetClinic", "vetEmergency", "groomer", "petBoarding", "petSitter", "petTrainer", "petShop", "breederShelter"],
  vehicles: ["workshop", "tyreShop", "inspectionStation", "dealer", "roadsideAssistance"],
  home: [
    "plumber",
    "electrician",
    "hvac",
    "gasTechnician",
    "locksmith",
    "painter",
    "carpenter",
    "builder",
    "applianceService",
    "cleaning",
    "gardener",
    "pestControl",
    "propertyManager",
  ],
  general: ["insurer", "utility", "administrative", "shop", "other"],
} as const;

export type ContactKindGroup = keyof typeof CONTACT_KIND_GROUPS;
export type ContactKind = (typeof CONTACT_KIND_GROUPS)[ContactKindGroup][number];

export const CONTACT_KINDS = [
  ...CONTACT_KIND_GROUPS.pets,
  ...CONTACT_KIND_GROUPS.vehicles,
  ...CONTACT_KIND_GROUPS.home,
  ...CONTACT_KIND_GROUPS.general,
] as const;

export function isContactKind(value: string): value is ContactKind {
  return (CONTACT_KINDS as readonly string[]).includes(value);
}

/** Grupo de un tipo (para pintar el filtro agrupado). */
export function contactKindGroup(kind: ContactKind): ContactKindGroup {
  for (const [group, kinds] of Object.entries(CONTACT_KIND_GROUPS) as Array<[ContactKindGroup, readonly string[]]>) {
    if (kinds.includes(kind)) return group;
  }
  return "general";
}

/** Longitudes máximas de los campos de un contacto (el nombre, 1 a 120, lo fija la especificación). */
export const CONTACT_LIMITS = {
  name: 120,
  contactName: 120,
  phone: 40,
  email: 254,
  website: 500,
  address: 500,
  taxId: 40,
  openingHours: 500,
  notes: 2000,
  kinds: 10,
} as const;
