import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { isLocale, LOCALES } from "@fogarr/core/i18n";
import { chooseLocale } from "@/core/i18n";
import { SelectField } from "@/ui";
import { localeName } from "./intl-options";

/**
 * Selector de idioma sin sesión (RF-NUC-12, RF-NUC-69): lo elegido se guarda en este
 * navegador y la página cambia sin recargar. Con sesión, el idioma es el de la cuenta.
 */
export function LocaleSelect() {
  const t = useTranslations();
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  async function change(value: string): Promise<void> {
    if (!isLocale(value)) return;
    setPending(true);
    try {
      await chooseLocale(value);
    } finally {
      setPending(false);
    }
  }
  return (
    <SelectField
      label={t("core.auth.language")}
      value={locale}
      disabled={pending}
      onChange={(event) => void change(event.target.value)}
      options={LOCALES.map((value) => ({ value, label: localeName(value) }))}
      data-testid="locale-select"
    />
  );
}
