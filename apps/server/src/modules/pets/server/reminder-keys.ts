// Tipos y claves de los recordatorios del módulo (docs/spec/04-mascotas.md, apartado 8.1). Único sitio
// donde se escriben: la clave ES el recordatorio, y de ella se vuelve a saber de qué rutina o toma habla.

export const REMINDER = {
  carePlan: "pets.carePlan",
  dose: "pets.medication.dose",
  visit: "pets.vetVisit",
  followUp: "pets.vetVisit.followUp",
  routine: "pets.care.routine",
  policy: "pets.insurance.renewal",
  supply: "pets.supply.restock",
} as const;

export const carePlanKey = (carePlanId: string) => `pets:carePlan:${carePlanId}`;
export const visitKey = (visitId: string) => `pets:vetVisit:${visitId}`;
export const followUpKey = (visitId: string) => `pets:vetVisit:${visitId}:followUp`;
export const policyKey = (policyId: string) => `pets:insurancePolicy:${policyId}`;
/** También es la clave de su propuesta a la lista de la compra. */
export const supplyKey = (supplyId: string) => `pets:supply:${supplyId}`;
/** `slot`: la hora "HH:mm" de una serie de horas fijas, o `next` en una pauta de una en una. */
export const doseKey = (medicationId: string, slot: string) => `pets:medication:${medicationId}:${slot}`;
export const routineKey = (careTaskId: string, slot: string) => `pets:care:${careTaskId}:${slot}`;

/** La rutina y la hora de una clave de rutina; `null` si no lo es. */
export function parseRoutineKey(key: string | null | undefined): { careTaskId: string; slot: string } | null {
  const match = /^pets:care:([^:]+):(\d{2}:\d{2})$/.exec(key ?? "");
  return match ? { careTaskId: match[1] as string, slot: match[2] as string } : null;
}
