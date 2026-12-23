import { createFileRoute, notFound } from "@tanstack/react-router";
import { SetupPage } from "@/core/components";
import { ensureMessages } from "@/core/i18n";

// Asistente de instalación: solo existe mientras no hay ningún usuario (RF-NUC-02).
export const Route = createFileRoute("/_public/setup")({
  beforeLoad: ({ context }) => {
    if (!context.setupRequired) throw notFound();
  },
  // El paso de módulos enseña sus nombres: hacen falta los textos de todos.
  loader: ({ context }) => ensureMessages(context.registry.manifests.map((manifest) => manifest.messages)),
  component: SetupRoute,
});

function SetupRoute() {
  const { registry, setupTokenRequired } = Route.useRouteContext();
  return <SetupPage descriptors={registry.descriptors} tokenRequired={setupTokenRequired} />;
}
