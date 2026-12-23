import { useTranslations } from "use-intl";
import { COST_NOT_LINKED_REASONS } from "@fogarr/core/contract";
import { isKnownValue } from "@fogarr/core/lib/open-enum";

/** «Guardado», al volver de un formulario, y por qué el coste no llegó a Gastos. */
export function SavedNotice({ reason }: { reason?: string | undefined }) {
  const t = useTranslations();
  return (
    <output className="block rounded-card border border-primary p-3 text-sm" data-testid="pets-saved">
      {t("pets.common.saved")}
      {reason ? `. ${t(`core.costs.reason.${isKnownValue(COST_NOT_LINKED_REASONS, reason) ? reason : "unknown"}`)}` : null}
    </output>
  );
}
