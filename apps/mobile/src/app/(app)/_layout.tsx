import { Redirect, Stack } from "expo-router";
import { useConnection } from "@/core/auth";

// Exige un servidor conectado. TODO(mobile/auth): exigir dispositivo emparejado.
export default function AppLayout() {
  const { serverUrl } = useConnection();
  if (!serverUrl) return <Redirect href="/server" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
