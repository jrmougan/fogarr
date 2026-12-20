import { createFileRoute } from "@tanstack/react-router";
import { SettingsCalendarPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Calendarios suscritos (feeds ICS, RF-NUC-105): solo web. Sin `core.calendar.read` la sección no existe.
export const Route = createFileRoute("/_app/h/$householdId/settings/calendar")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.calendar.read"),
  component: SettingsCalendarRoute,
});

function SettingsCalendarRoute() {
  const { household, registry } = Route.useRouteContext();
  return <SettingsCalendarPage household={household} registry={registry} />;
}
