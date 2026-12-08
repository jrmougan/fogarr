import { Redirect } from "expo-router";
import { useConnection } from "@/core/auth";

// Redirige según el estado: sin servidor → conexión; con servidor → hogares.
// TODO(mobile/auth): tercer estado «conectado pero sin emparejar» → (connect)/pair.
export default function Index() {
  const { serverUrl } = useConnection();
  return <Redirect href={serverUrl ? "/households" : "/server"} />;
}
