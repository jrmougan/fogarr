import { useLocale } from "use-intl";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";

/** Formato de importes (céntimos enteros) y fechas civiles en el idioma de la interfaz. */
export function useMoney() {
  const locale = useLocale();
  return {
    locale,
    /** Separador decimal del idioma: los campos de importe se rellenan con él. */
    decimal: new Intl.NumberFormat(locale).format(1.1).replace(/\d/g, "") || ",",
    money: (cents: number, currency: string) => formatMoney(cents, currency, locale),
    date: (plainDate: string) => formatPlainDate(plainDate, locale),
  };
}
