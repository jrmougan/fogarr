import { comparePlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/**
 * Edad de una mascota en meses completos, a partir de dos fechas civiles. La fecha de
 * «hoy» entra por parámetro (zona del hogar); nunca se lee el reloj aquí.
 */
export function ageInMonths(birthDate: PlainDate, today: PlainDate): number {
  if (comparePlainDate(birthDate, today) > 0) {
    throw new RangeError("ageInMonths: la fecha de nacimiento no puede ser futura");
  }
  const [birthYear = 0, birthMonth = 0, birthDay = 0] = birthDate.split("-").map(Number);
  const [year = 0, month = 0, day = 0] = today.split("-").map(Number);
  const months = (year - birthYear) * 12 + (month - birthMonth);
  return day < birthDay ? months - 1 : months;
}

/** Edad desglosada en años y meses, para pintarla («3 años y 2 meses»). */
export function ageParts(birthDate: PlainDate, today: PlainDate): { years: number; months: number } {
  const total = ageInMonths(birthDate, today);
  return { years: Math.floor(total / 12), months: total % 12 };
}
