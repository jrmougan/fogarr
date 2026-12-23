import { BYTES_PER_MB } from "@fogarr/core/kernel";

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** Tamaño legible, con las mismas unidades que las cuotas: 1 MB = 1024 × 1024 bytes. */
export function formatBytes(locale: string, bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(locale, { style: "unit", unit: UNITS[unit] ?? "byte", maximumFractionDigits: unit === 0 ? 0 : 1 }).format(value);
}

export const formatMegabytes = (locale: string, megabytes: number): string => formatBytes(locale, megabytes * BYTES_PER_MB);
