import { useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { chooseTheme, getThemePreference, isThemePreference, subscribeTheme, THEME_PREFERENCES } from "@/core/theme";
import { SelectField } from "@/ui";

/**
 * Conmutador de tema (RF-NUC-69): «Según el sistema», «Claro» u «Oscuro». Se aplica al
 * momento y se recuerda en este navegador; vale también sin sesión.
 */
export function ThemeSelect() {
  const t = useTranslations();
  const preference = useSyncExternalStore(subscribeTheme, getThemePreference);
  return (
    <SelectField
      label={t("core.theme.label")}
      hint={t("core.theme.hint")}
      value={preference}
      onChange={(event) => {
        if (isThemePreference(event.target.value)) chooseTheme(event.target.value);
      }}
      options={THEME_PREFERENCES.map((value) => ({ value, label: t(`core.theme.${value}`) }))}
      data-testid="theme-select"
    />
  );
}
