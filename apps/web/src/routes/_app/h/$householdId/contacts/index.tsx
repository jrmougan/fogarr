import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ContactsPage, parseTextSearch } from "@/core/components";
import { requirePermission } from "@/core/household";

// Agenda de contactos del hogar (RF-NUC-165). `?q=` la abre buscando: es a donde lleva «Ver más» del buscador.
export const Route = createFileRoute("/_app/h/$householdId/contacts/")({
  validateSearch: (search): { q?: string } => {
    const q = parseTextSearch(search["q"]);
    return q ? { q } : {};
  },
  beforeLoad: ({ context }) => requirePermission(context.household, "core.contact.read"),
  component: ContactsRoute,
});

function ContactsRoute() {
  const { household } = Route.useRouteContext();
  const { q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  return (
    <ContactsPage
      household={household}
      query={q}
      onQuery={(next) => {
        // Se escribe un momento después de teclear: si ya se va a otra página, no la cancela.
        if (router.history.location.pathname.endsWith("/contacts")) void navigate({ search: next ? { q: next } : {}, replace: true });
      }}
      onOpen={(contactId) => void navigate({ to: "/h/$householdId/contacts/$contactId", params: { householdId: household.id, contactId } })}
    />
  );
}
