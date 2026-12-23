import { useState } from "react";
import { signOut, startSso } from "@/core/auth";

/** Volver a entrar por el proveedor de SSO y regresar a esta misma página: así confirma quién es una cuenta sin contraseña. */
export function useSignInAgain() {
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function start(): Promise<void> {
    setLeaving(true);
    setFailed(false);
    // La sesión de ahora se cierra cuando el proveedor ya ha respondido: ni queda abierta sin que nadie la
    // use, ni un proveedor caído deja a nadie fuera.
    const result = await startSso(window.location.pathname, (url) => void signOut().finally(() => window.location.assign(url)));
    if (!result.ok) setFailed(true);
    // También al irse: si se vuelve con «Atrás», el navegador puede enseñar esta misma página.
    setLeaving(false);
  }

  return { leaving, failed, start, reset: () => setFailed(false) };
}
