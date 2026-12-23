import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { AdminLayout } from "@/core/components";

// Administración de la instancia (RF-NUC-67). A quien no administra, lo mismo que una ruta que no
// existe, sin pedir nada a `/admin`. La protección REAL está en la API.
export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    if (!context.session.isInstanceAdmin) throw notFound();
  },
  component: AdminRoute,
});

function AdminRoute() {
  return (
    <AdminLayout>
      <Outlet />
    </AdminLayout>
  );
}
