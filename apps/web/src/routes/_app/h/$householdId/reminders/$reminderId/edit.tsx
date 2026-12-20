import { createFileRoute } from "@tanstack/react-router";
import { ReminderEditPage } from "@/core/components";
import { requirePermission } from "@/core/household";

export const Route = createFileRoute("/_app/h/$householdId/reminders/$reminderId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.reminder.update"),
  component: ReminderEditRoute,
});

function ReminderEditRoute() {
  const { household } = Route.useRouteContext();
  const { reminderId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ReminderEditPage
      key={reminderId}
      household={household}
      reminderId={reminderId}
      onDone={() => void navigate({ to: "/h/$householdId/reminders", params: { householdId: household.id } })}
    />
  );
}
