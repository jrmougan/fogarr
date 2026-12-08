import type { WidgetProps } from "@/core/household";
import { Card, Text } from "@/ui";

/** Widget provisional del panel: título e identificador. */
export function PlaceholderWidget({ title, widgetId }: WidgetProps) {
  return (
    <Card title={title}>
      <Text variant="muted">{widgetId}</Text>
    </Card>
  );
}
