import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { errorStatus, failureText } from "@/core/api";

/** Una lista que no existe o no se ve (`error` nulo o 404: el mismo mensaje), o que no se ha podido cargar. */
export function ListNotFound({ householdId, error }: { householdId: string; error: unknown }) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-3" data-testid="list-not-found">
      <p role="alert" className="text-sm text-danger">
        {error === null || errorStatus(error) === 404 ? t("lists.errors.LIST_NOT_FOUND") : failureText(error, t)}
      </p>
      <Link to="/h/$householdId/lists" params={{ householdId }} className="text-sm text-primary hover:underline">
        {t("lists.detail.back")}
      </Link>
    </div>
  );
}
