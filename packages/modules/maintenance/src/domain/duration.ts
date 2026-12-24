/**
 * Una duración en minutos, legible: «45 min», «2 h», «1 h 30 min» (RF-MAN-27 b). Las unidades las
 * escribe `Intl` en el idioma que se pide.
 */
export function formatDuration(minutes: number, locale: string): string {
  const unit = (value: number, name: "hour" | "minute") => new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [...(hours > 0 ? [unit(hours, "hour")] : []), ...(rest > 0 || hours === 0 ? [unit(rest, "minute")] : [])].join(" ");
}
