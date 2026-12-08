import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import { useTranslations } from "use-intl";
import { can, webWidgetIds, type HouseholdView, type WebRegistry, type WidgetProps } from "@/core/household";
import { Card } from "@/ui";

type WidgetLoader = () => Promise<ComponentType<WidgetProps>>;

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

/** Clave i18n del título de un widget: "vehicles.upcoming" → "vehicles.widget.upcoming". */
export function widgetTitleKey(moduleId: string, widgetId: string): string {
  return `${moduleId}.widget.${widgetId.slice(moduleId.length + 1)}`;
}

/**
 * Panel del hogar: los widgets que declaran los descriptores de los módulos activos, en
 * su orden, con los componentes que aporta el registro web.
 */
export function DashboardPage({ household, registry }: { household: HouseholdView; registry: WebRegistry }) {
  const t = useTranslations();
  const widgets = registry.manifests
    .filter((manifest) => household.modules.includes(manifest.descriptor.id))
    .flatMap((manifest) => {
      const declared = new Set(webWidgetIds(manifest.descriptor));
      return (manifest.descriptor.dashboard ?? [])
        .filter((widget) => declared.has(widget.id) && can(household, widget.permission))
        .map((widget) => ({ ...widget, moduleId: manifest.descriptor.id, load: manifest.widgets[widget.id] }));
    })
    .sort((a, b) => a.order - b.order);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-bold">{t("core.nav.home")}</h1>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="dashboard">
        {widgets.map((widget) => {
          if (!widget.load) return null;
          const Widget = lazyWidget(widget.load);
          const title = t(widgetTitleKey(widget.moduleId, widget.id));
          return (
            <div key={widget.id} className={widget.size === "wide" ? "sm:col-span-2" : undefined} data-widget={widget.id}>
              <Suspense fallback={<Card title={title}>{t("common.loading")}</Card>}>
                <Widget householdId={household.id} widgetId={widget.id} title={title} />
              </Suspense>
            </div>
          );
        })}
      </div>
    </div>
  );
}
