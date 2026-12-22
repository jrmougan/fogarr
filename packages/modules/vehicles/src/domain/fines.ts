import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { countryProfile } from "./country-profiles/index";

/** Pronto pago que se propone al escribir una multa (RF-VEH-27 a); `null` sin regla o sin fecha de notificación. */
export function suggestReducedFine(profileKey: string, { notifiedOn, fullAmountCents }: { notifiedOn: PlainDate | null; fullAmountCents: number | null }): { reducedUntilDate: PlainDate; reducedAmountCents: number | null } | null {
  const rule = countryProfile(profileKey).reducedFine;
  if (rule === null || notifiedOn === null) return null;
  return { reducedUntilDate: addToPlainDate(notifiedOn, { days: rule.days }), reducedAmountCents: fullAmountCents === null ? null : Math.round((fullAmountCents * rule.percent) / 100) };
}

/** Lo que se propone al pagar: el importe reducido mientras dure el plazo. */
export const fineAmountOn = (fine: { fullAmountCents: number; reducedAmountCents: number | null; reducedUntilDate: PlainDate | null }, day: PlainDate): number =>
  fine.reducedAmountCents !== null && fine.reducedUntilDate !== null && day <= fine.reducedUntilDate ? fine.reducedAmountCents : fine.fullAmountCents;
