import { Redirect, Stack } from "expo-router";
import { useConnection } from "@/core/auth";

// Exige un dispositivo emparejado y un servidor compatible (RF-NUC-157 y RF-NUC-158).
export default function AppLayout() {
  const { status, blocked } = useConnection();
  if (status === "loading") return null;
  if (status !== "paired") return <Redirect href="/server" />;
  if (blocked) return <Redirect href="/incompatible" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
