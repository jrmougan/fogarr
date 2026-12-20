import { createFileRoute } from "@tanstack/react-router";
import { RemindersPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Recordatorios del hogar (RF-NUC-82 a RF-NUC-86).
export const Route = createFileRoute("/_app/h/$householdId/reminders/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.calendar.read"),
  component: RemindersRoute,
});

function RemindersRoute() {
  const { household } = Route.useRouteContext();
  return <RemindersPage household={household} />;
}
