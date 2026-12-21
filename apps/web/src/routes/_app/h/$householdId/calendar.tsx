import { createFileRoute } from "@tanstack/react-router";
import { parseCalendarSearch } from "@fogarr/core/kernel";
import { CalendarPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Agenda del hogar (RF-NUC-100 a RF-NUC-104). Vista, mes, día y filtros van en la URL (RF-NUC-102).
export const Route = createFileRoute("/_app/h/$householdId/calendar")({
  validateSearch: (search) => parseCalendarSearch(search),
  beforeLoad: ({ context }) => requirePermission(context.household, "core.calendar.read"),
  component: CalendarRoute,
});

function CalendarRoute() {
  const { household, registry } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <CalendarPage household={household} registry={registry} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
