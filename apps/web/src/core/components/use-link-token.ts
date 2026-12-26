import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/** Token de un enlace `…#token=…`, o `null` si el fragmento no lo lleva. */
function tokenOf(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token && token.length <= 200 ? token : null;
}

/**
 * Token de un enlace de un solo uso. Va en el FRAGMENTO, que el navegador no envía al servidor. Se
 * guarda en memoria y se quita de la barra de direcciones (sin dejar entrada en el historial), también
 * si el enlace se pega con la página ya abierta. `incoming` solo vale mientras sigue en la dirección.
 */
export function useLinkToken(page: "/reset-password" | "/confirm-email"): { token: string | null; incoming: string | null } {
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const incoming = tokenOf(hash);
  const [token, setToken] = useState(incoming);
  if (incoming && incoming !== token) setToken(incoming);
  useEffect(() => {
    if (incoming) void navigate({ to: page, replace: true });
  }, [incoming, navigate, page]);
  return { token, incoming };
}
