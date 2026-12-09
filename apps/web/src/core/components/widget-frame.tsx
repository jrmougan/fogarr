import { Component, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Button, Card } from "@/ui";

/**
 * Estado de error de un widget del panel (RF-NUC-64 b): su tarjeta, con su título, «No se
 * ha podido cargar» y «Reintentar». Lo pinta el límite de error del panel y también el
 * propio widget cuando falla su consulta.
 */
export function WidgetError({ title, onRetry }: { title: string; onRetry(): void }) {
  const t = useTranslations();
  return (
    <Card title={title}>
      <p role="alert" className="text-sm text-muted" data-testid="widget-error">
        {t("core.dashboard.widgetError")}
      </p>
      <Button variant="secondary" className="self-start" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </Card>
  );
}

/** Estado de carga de un widget: su tarjeta con «Cargando…». */
export function WidgetLoading({ title }: { title: string }) {
  const t = useTranslations();
  return (
    <Card title={title}>
      <p className="text-sm text-muted" data-testid="widget-loading">
        {t("common.loading")}
      </p>
    </Card>
  );
}

/**
 * Límite de error de UN widget: si su componente lanza (al pintarse o al descargarse su
 * fragmento), se pinta `fallback` en su hueco y el resto del panel sigue en pie. Para
 * reintentar se vuelve a montar con otra `key`.
 */
export class WidgetBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
