import { Redirect, Stack } from "expo-router";
import { useConnection } from "@/core/auth";
import { PushOpenHandler } from "@/core/push";

// Exige un dispositivo emparejado y un servidor compatible (RF-NUC-157 y RF-NUC-158). Aquí,
// con navegación, se atienden los avisos push tocados (RF-NUC-91 d).
export default function AppLayout() {
  const { status, blocked } = useConnection();
  if (status === "loading") return null;
  if (status !== "paired") return <Redirect href="/server" />;
  if (blocked) return <Redirect href="/incompatible" />;
  return (
    <>
      <PushOpenHandler />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
