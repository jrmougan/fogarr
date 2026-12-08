import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** docs/spec/04-mascotas.md, apartado 4.1. */
export const PET_SEXES = ["MALE", "FEMALE", "UNKNOWN"] as const;
export type PetSex = (typeof PET_SEXES)[number];

export const PET_STATUSES = ["ACTIVE", "DECEASED", "REHOMED", "LOST"] as const;
export type PetStatus = (typeof PET_STATUSES)[number];

/** Ficha resumida de una mascota. */
export const petSchema = z.object({
  id: z.string(),
  name: z.string(),
  speciesKey: z.string(),
  breed: z.string().nullable(),
  sex: openEnum(PET_SEXES),
  status: openEnum(PET_STATUSES),
  /** Fecha civil "YYYY-MM-DD". */
  birthDate: z.string().nullable(),
  isBirthDateApproximate: z.boolean(),
});
export type Pet = z.infer<typeof petSchema>;

// TODO(pets): createPetSchema y el resto de entidades (peso, pautas, vacunas, medicación,
// visitas, contactos, documentos…) de docs/spec/04-mascotas.md, apartados 4 y 5.
