import { useTranslations } from "use-intl";
import { parseAmount } from "@fogarr/module-pets/client/amount-text";
import { TextField } from "@/ui";
import { useCurrency } from "./shared";

/** Importe en la moneda del hogar. Vacío no es un error: si hace falta, lo dice el formulario al guardar. */
export function AmountField({ householdId, label, hint, value, onChange }: { householdId: string; label: string; hint?: string; value: string; onChange(text: string): void }) {
  const t = useTranslations();
  const currency = useCurrency(householdId);
  const invalid = value.trim() !== "" && parseAmount(value) === null;
  const help = invalid ? t("core.costs.problem.INVALID_AMOUNT") : hint;
  return <TextField label={currency ? `${label} (${currency})` : label} value={value} inputMode="decimal" autoComplete="off" onChange={(event) => onChange(event.target.value)} {...(help ? { hint: help } : {})} {...(invalid ? { "aria-invalid": true as const } : {})} />;
}
