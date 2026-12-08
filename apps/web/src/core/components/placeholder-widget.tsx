import { useTranslations } from "use-intl";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";

/** Widget provisional del panel: título del widget y aviso de que está en construcción. */
export function PlaceholderWidget({ title }: WidgetProps) {
  const t = useTranslations();
  return (
    <Card title={title}>
      <p className="text-sm text-muted">{t("core.module.placeholderBody")}</p>
    </Card>
  );
}
