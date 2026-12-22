import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { isValidMicrochip, normalizeMicrochip } from "../domain/microchip";
import { isPetSpecies, type PetSpecies } from "../domain/species";
import { PET_SEXES, type CreatePetInput, type PetDetail, type PetSex, type UpdatePetInput } from "../domain/types";
import { changedValues, presentValues, textOrNull } from "./form-values";

// Formulario de la ficha (RF-MAS-01 a 05 y 08) sin interfaz, común a la web y la aplicación.

/** Textos que se guardan tal cual; vacíos, `null`. */
const TEXT_KEYS = ["breed", "description", "microchipLocation", "passportNumber", "registryName", "registryNumber", "allergies", "chronicConditions", "notes"] as const;
const DATE_KEYS = ["birthDate", "arrivalDate", "microchipDate"] as const;

export interface PetDraft extends Record<(typeof TEXT_KEYS)[number] | (typeof DATE_KEYS)[number], string> {
  name: string;
  speciesKey: PetSpecies;
  speciesCustom: string;
  sex: PetSex;
  /** `""`: no se sabe. */
  neutered: "" | "yes" | "no";
  isBirthDateApproximate: boolean;
  microchipNumber: string;
  primaryCarerMemberId: string | null;
  primaryVetContactId: string | null;
  photoAttachmentId: string | null;
}
export type PetProblem = "name" | "speciesCustom" | "microchipNumber" | (typeof DATE_KEYS)[number];

export const newPetDraft = (): PetDraft => ({
  name: "",
  speciesKey: "dog",
  speciesCustom: "",
  sex: "UNKNOWN",
  neutered: "",
  birthDate: "",
  isBirthDateApproximate: false,
  arrivalDate: "",
  breed: "",
  description: "",
  microchipNumber: "",
  microchipDate: "",
  microchipLocation: "",
  passportNumber: "",
  registryName: "",
  registryNumber: "",
  allergies: "",
  chronicConditions: "",
  notes: "",
  primaryCarerMemberId: null,
  primaryVetContactId: null,
  photoAttachmentId: null,
});

export const petToDraft = (pet: PetDetail): PetDraft => ({
  ...newPetDraft(),
  ...(Object.fromEntries([...TEXT_KEYS, ...DATE_KEYS].map((key) => [key, pet[key] ?? ""])) as Pick<PetDraft, (typeof TEXT_KEYS)[number] | (typeof DATE_KEYS)[number]>),
  name: pet.name,
  speciesKey: isPetSpecies(pet.speciesKey) ? pet.speciesKey : "other",
  speciesCustom: pet.speciesCustom ?? "",
  sex: isKnownValue(PET_SEXES, pet.sex) ? pet.sex : "UNKNOWN",
  neutered: pet.isNeutered === null ? "" : pet.isNeutered ? "yes" : "no",
  isBirthDateApproximate: pet.isBirthDateApproximate,
  microchipNumber: pet.microchipNumber ?? "",
  primaryCarerMemberId: pet.primaryCarerMemberId,
  primaryVetContactId: pet.primaryVetContactId,
  photoAttachmentId: pet.photoAttachmentId,
});

/** El primer campo que no vale, en el orden del formulario. */
export function petProblem(draft: PetDraft, today: PlainDate): PetProblem | null {
  if (draft.name.trim() === "") return "name";
  if (draft.speciesKey === "other" && draft.speciesCustom.trim() === "") return "speciesCustom";
  const badDate = DATE_KEYS.find((key) => draft[key] !== "" && (!isPlainDate(draft[key]) || draft[key] > today));
  if (badDate === "birthDate") return badDate;
  const microchip = normalizeMicrochip(draft.microchipNumber);
  if (microchip !== null && !isValidMicrochip(microchip)) return "microchipNumber";
  return badDate ?? null;
}

const fields = (draft: PetDraft) => ({
  ...(Object.fromEntries(TEXT_KEYS.map((key) => [key, textOrNull(draft[key])])) as Record<(typeof TEXT_KEYS)[number], string | null>),
  ...(Object.fromEntries(DATE_KEYS.map((key) => [key, draft[key] || null])) as Record<(typeof DATE_KEYS)[number], string | null>),
  name: draft.name.trim(),
  speciesKey: draft.speciesKey,
  speciesCustom: draft.speciesKey === "other" ? textOrNull(draft.speciesCustom) : null,
  sex: draft.sex,
  isNeutered: draft.neutered === "" ? null : draft.neutered === "yes",
  isBirthDateApproximate: draft.birthDate !== "" && draft.isBirthDateApproximate,
  microchipNumber: normalizeMicrochip(draft.microchipNumber),
  primaryCarerMemberId: draft.primaryCarerMemberId,
  primaryVetContactId: draft.primaryVetContactId,
  photoAttachmentId: draft.photoAttachmentId,
});

/** El alta: solo lo que tiene valor. */
export const petCreateInput = (draft: PetDraft): CreatePetInput => ({ ...presentValues(fields(draft)), name: draft.name.trim(), speciesKey: draft.speciesKey });
/** La edición: solo lo que cambia. */
export const petUpdateInput = (draft: PetDraft, pet: PetDetail): UpdatePetInput => changedValues(fields(draft), fields(petToDraft(pet)));

/** Con `pet`, edita. */
export function usePetForm({ today, pet }: { today: PlainDate; pet?: PetDetail | undefined }) {
  const [draft, setDraft] = useState(() => (pet ? petToDraft(pet) : newPetDraft()));
  return {
    draft,
    set: (patch: Partial<PetDraft>) => setDraft((current) => ({ ...current, ...patch })),
    problem: petProblem(draft, today),
  };
}
export type PetFormState = ReturnType<typeof usePetForm>;
