import { Redirect, Stack } from "expo-router";
import { useConnection } from "@/core/auth";

// Conexión y emparejamiento: `server`, `scan`, `pair` (QR y enlaces `fogarr://pair`) e
// `incompatible`. Con el dispositivo ya emparejado (y compatible) no hay nada que hacer aquí.
export default function ConnectLayout() {
  const { status, blocked } = useConnection();
  if (status === "loading") return null;
  if (status === "paired" && !blocked) return <Redirect href="/households" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
