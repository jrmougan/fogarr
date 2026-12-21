import { useTranslations } from "use-intl";
import { errorText } from "@/core/api";
import { Button } from "@/ui";

/** Pie de un formulario: el primer problema (o el error del servidor), guardar y cancelar. */
export function FormActions({ problem, error, pending, label, onCancel }: { problem?: string | null; error?: unknown; pending: boolean; label?: string; onCancel(): void }) {
  const t = useTranslations();
  const message = problem ?? (error ? (errorText(error) ?? t("core.server.unreachable")) : null);
  return (
    <>
      {message ? (
        <p role="alert" className="text-sm text-danger" data-testid="maintenance-form-error">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {label ?? t("common.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {t("common.cancel")}
        </Button>
      </div>
    </>
  );
}
