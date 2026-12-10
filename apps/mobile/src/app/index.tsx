import { Redirect } from "expo-router";
import { useConnection } from "@/core/auth";

// Redirige según el estado: leyendo el almacén seguro → nada; sin emparejar → conexión;
// emparejado → hogares (las pantallas de `(app)` se ocupan del bloqueo por versión).
export default function Index() {
  const { status } = useConnection();
  if (status === "loading") return null;
  return <Redirect href={status === "paired" ? "/households" : "/server"} />;
}
