import { createFileRoute } from "@tanstack/react-router";
import { NotificationsPage } from "@/core/components";

// Bandeja de notificaciones del hogar (RF-NUC-90).
export const Route = createFileRoute("/_app/h/$householdId/notifications")({
  component: HouseholdNotifications,
});

function HouseholdNotifications() {
  const { household } = Route.useRouteContext();
  return <NotificationsPage household={household} />;
}
