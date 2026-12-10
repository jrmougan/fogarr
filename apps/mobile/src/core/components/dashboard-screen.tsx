import { useEffect, useState, type ComponentType } from "react";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import { dashboardWidgets, useMobileRegistry, webOnlyModules, widgetTitleKey, type WidgetProps, useHouseholdId } from "@/core/household";
import { Button, Card, Screen, Text } from "@/ui";

interface LoadedWidget {
  id: string;
  title: string;
  Component: ComponentType<WidgetProps>;
}

/**
 * Panel del hogar (`/h/{id}`, mínimo): widgets de los módulos ACTIVOS en el hogar, módulos
 * activos que la aplicación no tiene («En la web») y «Abrir este hogar en la web».
 */
export default function DashboardScreen() {
  const t = useTranslations();
  const router = useRouter();
  const householdId = useHouseholdId();
  const { server } = useConnection();
  const registry = useMobileRegistry();
  const { data, isPending, isError, error, refetch } = useHousehold(householdId);
  const [widgets, setWidgets] = useState<LoadedWidget[]>([]);

  useEffect(() => {
    let cancelled = false;
    const declared = dashboardWidgets(registry, data ?? null);
    void Promise.all(
      declared.map(async ({ widget, manifest }) => {
        const load = manifest.widgets[widget.id];
        if (!load) return null;
        return { id: widget.id, title: widgetTitleKey(manifest.descriptor.id, widget.id), Component: await load() };
      }),
    ).then((loaded) => {
      if (!cancelled) setWidgets(loaded.filter((item): item is LoadedWidget => item !== null));
    });
    return () => {
      cancelled = true;
    };
  }, [data, registry]);

  const openWeb = (path: string) => {
    if (server) void openInBrowser(webUrl(server.url, path));
  };
  const notFound = isError && typeof error === "object" && error !== null && "status" in error && error.status === 404;

  return (
    <Screen>
      {isPending ? <Text variant="muted">{t("common.loading")}</Text> : null}
      {isError ? (
        <Card>
          <Text variant="danger">{notFound ? t("errors.NOT_FOUND") : t("core.server.unreachable")}</Text>
          {notFound ? null : <Button label={t("common.retry")} variant="secondary" onPress={() => void refetch()} />}
        </Card>
      ) : null}
      {data ? (
        <>
          <Text variant="title" testID="household-name">
            {data.name}
          </Text>
          {data.status === "ARCHIVED" ? <Text variant="muted">{t("core.household.archivedNotice")}</Text> : null}
          {data.status === "SETTLING" ? (
            <Text variant="muted" testID="household-settling-notice">
              {t("core.household.settlingNotice")}
            </Text>
          ) : null}
          {widgets.map(({ id, title, Component }) => (
            <Component key={id} householdId={householdId} widgetId={id} title={t(title)} />
          ))}
          {webOnlyModules(registry, data).length > 0 ? (
            <Card title={t("core.app.webOnlyModules")}>
              <Text variant="muted">{t("core.app.webOnlyModulesHint")}</Text>
              {webOnlyModules(registry, data).map((module) => (
                <Button key={module.id} label={module.name} variant="secondary" onPress={() => openWeb(`/h/${householdId}/${module.id}`)} />
              ))}
            </Card>
          ) : null}
          <Button label={t("core.app.openHouseholdWeb")} variant="secondary" onPress={() => openWeb(`/h/${householdId}`)} />
        </>
      ) : null}
      <Button label={t("core.household.switch")} variant="secondary" onPress={() => router.replace("/households")} testID="switch-household" />
    </Screen>
  );
}
