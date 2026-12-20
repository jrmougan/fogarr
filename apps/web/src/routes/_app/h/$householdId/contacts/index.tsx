import { createFileRoute } from "@tanstack/react-router";
import { ContactsPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Agenda de contactos del hogar (RF-NUC-165).
export const Route = createFileRoute("/_app/h/$householdId/contacts/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.contact.read"),
  component: ContactsRoute,
});

function ContactsRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return (
    <ContactsPage
      household={household}
      onOpen={(contactId) => void navigate({ to: "/h/$householdId/contacts/$contactId", params: { householdId: household.id, contactId } })}
    />
  );
}
