import { PlaceholderWidget } from "@/core/components";
import type { WidgetProps } from "@/core/household";

/** Widget provisional del panel. TODO(expenses): «Liquidaciones pendientes» y «Resumen del mes» reales. */
export function ExpensesPlaceholderWidget(props: WidgetProps) {
  return <PlaceholderWidget {...props} />;
}
