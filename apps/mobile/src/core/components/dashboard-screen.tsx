import { useEffect, useState, type ComponentType } from "react";
import { useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";
import { useMobileRegistry, type WidgetProps } from "@/core/household";
import { Screen, Text } from "@/ui";
import { ServerStatusCard } from "./server-status-card";

interface LoadedWidget {
  id: string;
  title: string;
  Component: ComponentType<WidgetProps>;
}

/**
 * Panel del hogar: widgets declarados por los módulos (`descriptor.dashboard`) con el
 * componente nativo que registra cada uno.
 * TODO(mobile): solo los de módulos activos y con permiso (`useHousehold`), tras el emparejamiento.
 */
export default function DashboardScreen() {
  const t = useTranslations();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const registry = useMobileRegistry();
  const [widgets, setWidgets] = useState<LoadedWidget[]>([]);

  useEffect(() => {
    let cancelled = false;
    const declared = registry.manifests
      .flatMap((manifest) =>
        (manifest.descriptor.dashboard ?? [])
          .filter((widget) => !widget.clients || widget.clients.includes("app"))
          .map((widget) => ({ widget, manifest })),
      )
      .sort((a, b) => a.widget.order - b.widget.order);
    void Promise.all(
      declared.map(async ({ widget, manifest }) => {
        const load = manifest.widgets[widget.id];
        if (!load) return null;
        const moduleId = manifest.descriptor.id;
        return {
          id: widget.id,
          title: `${moduleId}.widget.${widget.id.slice(moduleId.length + 1)}`,
          Component: await load(),
        };
      }),
    ).then((loaded) => {
      if (!cancelled) setWidgets(loaded.filter((item): item is LoadedWidget => item !== null));
    });
    return () => {
      cancelled = true;
    };
  }, [registry]);

  return (
    <Screen>
      <Text variant="muted">
        {t("core.household.preview")} · {t("core.household.previewNotice")}
      </Text>
      <ServerStatusCard />
      {widgets.map(({ id, title, Component }) => (
        <Component key={id} householdId={householdId} widgetId={id} title={t(title)} />
      ))}
    </Screen>
  );
}
