import type { PlainDate } from "@fogarr/core/lib/dates";

// Coste total de propiedad (docs/spec/05-vehiculos.md, apartado 3.14). Céntimos enteros; solo se
// redondea al dividir.

export interface TcoInput {
  purchasePriceCents: number | null;
  /** Solo si está vendido. */
  salePriceCents: number | null;
  estimatedValueCents: number | null;
  /** Suma exacta de los costes desde la compra. */
  usageCents: number;
  purchaseDate: PlainDate | null;
  /** Hoy, o el día en que se vendió o se dio de baja. */
  until: PlainDate;
  /** Kilómetros hechos desde la compra, contando los cambios de cuentakilómetros. */
  distanceKm: number | null;
}
export interface Tco {
  /** `null`: falta el precio de compra, o saber cuánto vale ahora. Negativa si ha ganado valor. */
  depreciationCents: number | null;
  depreciationBasis: "SALE" | "ESTIMATE" | null;
  /** Depreciación más costes de uso; sin depreciación, solo los costes de uso. */
  totalCents: number;
  months: number | null;
  costCentsPerMonth: number | null;
  /** Milésimas de moneda por kilómetro: 0,324 €/km → 324. */
  costMillisPerKm: number | null;
}

/** Meses completos entre dos fechas; como mínimo, 1. */
export function monthsOwned(from: PlainDate, until: PlainDate): number {
  const [y1 = 0, m1 = 0, d1 = 0] = from.split("-").map(Number);
  const [y2 = 0, m2 = 0, d2 = 0] = until.split("-").map(Number);
  // El último día del mes completa el que empezó un día que este mes no tiene (31 de enero → 28 de febrero).
  const lastDay = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  const complete = d2 >= d1 || d2 === lastDay;
  return Math.max(1, (y2 - y1) * 12 + (m2 - m1) - (complete ? 0 : 1));
}

/** Al entero más próximo, con los negativos simétricos. */
const divide = (value: number, by: number): number => Math.sign(value) * Math.round(Math.abs(value) / by) || 0;

export function computeTco(input: TcoInput): Tco {
  const { purchasePriceCents, salePriceCents, estimatedValueCents, usageCents, purchaseDate, until, distanceKm } = input;
  const basis = purchasePriceCents === null ? null : salePriceCents !== null ? "SALE" : estimatedValueCents !== null ? "ESTIMATE" : null;
  const depreciationCents = basis === null || purchasePriceCents === null ? null : purchasePriceCents - (basis === "SALE" ? (salePriceCents ?? 0) : (estimatedValueCents ?? 0));
  const totalCents = usageCents + (depreciationCents ?? 0);
  const months = purchaseDate === null || purchaseDate > until ? null : monthsOwned(purchaseDate, until);
  return {
    depreciationCents,
    depreciationBasis: basis,
    totalCents,
    months,
    costCentsPerMonth: months === null ? null : divide(totalCents, months),
    costMillisPerKm: distanceKm === null || distanceKm <= 0 ? null : divide(totalCents * 10, distanceKm),
  };
}
