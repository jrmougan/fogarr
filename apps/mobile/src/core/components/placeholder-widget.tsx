import { useTranslations } from "use-intl";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Text } from "@/ui";

/**
 * Widget provisional del panel de un módulo que aún no lo tiene en la aplicación: su título,
 * «Disponible en la web» y el enlace al módulo en la web (`/h/{id}/<módulo>`; el prefijo del
 * identificador del widget es el del módulo, y su `basePath` es `/<módulo>`).
 */
export function PlaceholderWidget({ householdId, title, widgetId }: WidgetProps) {
  const t = useTranslations();
  const { server } = useConnection();
  const moduleId = widgetId.split(".")[0] ?? "";
  return (
    <Card title={title}>
      <Text variant="muted">{t("core.app.widgetWebOnly")}</Text>
      {server ? (
        <Button
          label={t("core.app.openInWeb")}
          variant="secondary"
          onPress={() => void openInBrowser(webUrl(server.url, `/h/${householdId}/${moduleId}`))}
        />
      ) : null}
    </Card>
  );
}
