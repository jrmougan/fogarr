import { addToPlainDate, comparePlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { WarrantyStatus } from "./types";

// Garantías (RF-MAN-13 y RF-MAN-14). Puro.

/** Estado con la garantía que termina más tarde, y su fecha. Sin garantías, `NONE`. */
export function warrantyStatus(warranties: ReadonlyArray<{ endDate: PlainDate }>, today: PlainDate, soonDays: number): { status: WarrantyStatus; endDate: PlainDate | null } {
  let endDate: PlainDate | null = null;
  for (const warranty of warranties) if (endDate === null || comparePlainDate(warranty.endDate, endDate) > 0) endDate = warranty.endDate;
  if (endDate === null) return { status: "NONE", endDate: null };
  if (comparePlainDate(endDate, today) < 0) return { status: "EXPIRED", endDate };
  const soon = comparePlainDate(endDate, addToPlainDate(today, { days: soonDays })) <= 0;
  return { status: soon ? "EXPIRING" : "ACTIVE", endDate };
}

/** Garantía legal propuesta al indicar la fecha de compra; con 0 meses no se propone ninguna. */
export function proposeLegalWarranty(purchaseDate: PlainDate, months: number): { startDate: PlainDate; endDate: PlainDate } | null {
  return months > 0 ? { startDate: purchaseDate, endDate: addToPlainDate(purchaseDate, { months }) } : null;
}
