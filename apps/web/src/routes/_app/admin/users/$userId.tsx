import { createFileRoute } from "@tanstack/react-router";
import { AdminUserPage } from "@/core/components";

// Una cuenta de la instancia (RF-NUC-18).
export const Route = createFileRoute("/_app/admin/users/$userId")({
  component: AdminUserRoute,
});

function AdminUserRoute() {
  const { userId } = Route.useParams();
  // Con `key`, un enlace de un solo uso a la vista no pasa a la ficha de otra persona.
  return <AdminUserPage key={userId} userId={userId} />;
}
