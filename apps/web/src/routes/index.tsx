import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { defaultHouseholdId, loadSession } from "@/core/auth";
import { lastHouseholdId } from "@/core/household";

// `/` no tiene página: lleva al último hogar del usuario (RF-NUC-23) o, sin sesión, a `/login`.
export const Route = createFileRoute("/")({
  beforeLoad: async ({ context }) => {
    const session = await loadSession(context);
    if (!session) throw redirect({ to: "/login", replace: true });
    const householdId = defaultHouseholdId(session, lastHouseholdId());
    if (!householdId) throw notFound();
    throw redirect({ to: "/h/$householdId", params: { householdId }, replace: true });
  },
});
