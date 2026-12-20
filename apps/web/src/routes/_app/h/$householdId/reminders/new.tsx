import { createFileRoute } from "@tanstack/react-router";
import { ReminderNewPage } from "@/core/components";
import { requirePermission } from "@/core/household";

export const Route = createFileRoute("/_app/h/$householdId/reminders/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.reminder.create"),
  component: ReminderNewRoute,
});

function ReminderNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return <ReminderNewPage household={household} onDone={() => void navigate({ to: "/h/$householdId/reminders", params: { householdId: household.id } })} />;
}
