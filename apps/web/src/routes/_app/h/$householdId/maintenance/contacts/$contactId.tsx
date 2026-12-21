import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ContactHistoryPage } from "@/modules/maintenance/pages/contact-history-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/contacts/$contactId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.intervention.read"),
  component: ContactHistoryRoute,
});

function ContactHistoryRoute() {
  const { household } = Route.useRouteContext();
  const { contactId } = Route.useParams();
  return <ContactHistoryPage household={household} contactId={contactId} />;
}
