import { createFileRoute } from "@tanstack/react-router";
import { ContactDetailPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Ficha de un contacto: datos, dónde se usa, editar, archivar y borrar (RF-NUC-165 y RF-NUC-166).
export const Route = createFileRoute("/_app/h/$householdId/contacts/$contactId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "core.contact.read"),
  component: ContactDetailRoute,
});

function ContactDetailRoute() {
  const { household, registry } = Route.useRouteContext();
  const { contactId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ContactDetailPage
      key={contactId}
      household={household}
      registry={registry}
      contactId={contactId}
      onDeleted={() => void navigate({ to: "/h/$householdId/contacts", params: { householdId: household.id } })}
    />
  );
}
