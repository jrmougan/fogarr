// SPDX-License-Identifier: AGPL-3.0-or-later
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { AppProviders } from "@/core/components";
import { moduleMessages } from "@/modules/messages";
import { mobileRegistry } from "@/modules/registry";

// Proveedores: conexión, API, consultas, i18n y registro de módulos (que el núcleo recibe de aquí).
export default function RootLayout() {
  return (
    <AppProviders registry={mobileRegistry} moduleMessages={moduleMessages}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </AppProviders>
  );
}
