import { Link } from "@tanstack/react-router";
import { createElement, lazy, Suspense, useState, type ComponentType, type LazyExoticComponent } from "react";
import { useTranslations } from "use-intl";
import {
  can,
  personalDashboard,
  type CoreWidget,
  type DashboardWidget,
  type HouseholdView,
  type WebRegistry,
  type WidgetLoader,
  type WidgetProps,
} from "@/core/household";
import { Button, Card } from "@/ui";
import { CORE_WIDGETS } from "./core-widgets";
import { InternalLink } from "./internal-link";
import { WidgetBoundary, WidgetError, WidgetLoading } from "./widget-frame";

// Un componente perezoso por cargador: `lazy()` no puede crearse en cada render.
const lazyWidgets = new WeakMap<WidgetLoader, LazyExoticComponent<ComponentType<WidgetProps>>>();

function lazyWidget(load: WidgetLoader) {
  let component = lazyWidgets.get(load);
  if (!component) {
    component = lazy(async () => ({ default: await load() }));
    lazyWidgets.set(load, component);
  }
  return component;
}

/**
 * Hueco de UN widget: su propio límite de error y su propio estado de carga (RF-NUC-64 b).
 * Si falla o tarda, el resto del panel se ve. «Reintentar» lo monta de nuevo y, si lo que
 * falló fue la descarga de su fragmento, la vuelve a pedir (`lazy` recuerda el fallo).
 */
function WidgetSlot({ widget, householdId }: { widget: DashboardWidget; householdId: string }) {
  const t = useTranslations();
  const [attempt, setAttempt] = useState(0);
  const title = t(widget.titleKey);
  const retry = () => {
    lazyWidgets.delete(widget.load);
    setAttempt((value) => value + 1);
  };
  return (
    <div className={widget.size === "wide" ? "col-span-2" : "col-span-1"} data-widget={widget.id} data-size={widget.size}>
      <WidgetBoundary key={attempt} fallback={<WidgetError title={title} onRetry={retry} />}>
        <Suspense fallback={<WidgetLoading title={title} />}>
          {/* `createElement` y no JSX: el componente sale de la caché de arriba, no se crea aquí. */}
          {createElement(lazyWidget(widget.load), { householdId, widgetId: widget.id, title })}
        </Suspense>
      </WidgetBoundary>
    </div>
  );
}

/**
 * Panel del hogar (RF-NUC-64): los widgets que declaran los descriptores de los módulos
 * activos más los del núcleo, en el orden que haya elegido el miembro y sin los que haya ocultado
 * (RF-NUC-65), con los componentes que aporta el registro web.
 * `small` ocupa media anchura y `wide` la anchura completa. Sin ningún módulo activo se
 * explica y se enlaza a «Módulos» (a quien puede activarlos).
 */
export function DashboardPage({
  household,
  registry,
  coreWidgets = CORE_WIDGETS,
}: {
  household: HouseholdView;
  registry: WebRegistry;
  /** Solo para pruebas: por defecto, los widgets del núcleo. */
  coreWidgets?: readonly CoreWidget[];
}) {
  const t = useTranslations();
  const available = personalDashboard(household, registry, coreWidgets);
  const widgets = available.filter((widget) => !widget.hidden);
  const customize = (
    <Button asChild variant="secondary" className="self-start">
      <InternalLink href={`/h/${household.id}/customize`}>{t("core.dashboard.customize")}</InternalLink>
    </Button>
  );
  const allHidden = available.length > 0 && widgets.length === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.nav.home")}</h1>
        {/* Con todo oculto, el enlace va en la tarjeta que lo explica: uno solo en la página. */}
        {allHidden ? null : customize}
      </div>
      {household.modules.length === 0 ? (
        <Card title={t("core.dashboard.noModules")}>
          <p className="text-sm text-muted" data-testid="dashboard-empty">
            {can(household, "core.household.manageModules") ? t("core.dashboard.noModulesHint") : t("core.dashboard.noModulesAsk")}
          </p>
          {can(household, "core.household.manageModules") ? (
            <Button asChild variant="secondary" className="self-start">
              <Link to="/h/$householdId/settings/modules" params={{ householdId: household.id }}>
                {t("core.settings.modules")}
              </Link>
            </Button>
          ) : null}
        </Card>
      ) : null}
      {allHidden ? (
        <Card>
          <p data-testid="dashboard-all-hidden">{t("core.dashboard.allHidden")}</p>
          {customize}
        </Card>
      ) : null}
      <div className="grid grid-cols-2 gap-3" data-testid="dashboard">
        {widgets.map((widget) => (
          <WidgetSlot key={widget.id} widget={widget} householdId={household.id} />
        ))}
      </div>
    </div>
  );
}
