import type { ColorValue } from "react-native";
import { Box, Car, House, ListChecks, PawPrint, Receipt, Wrench, type LucideIcon } from "lucide-react-native";

// Registro de iconos de la aplicación: los mismos NOMBRES lucide que la web
// (`apps/server/src/ui/icon.tsx`), que es como se guardan en los descriptores.
const ICONS: Record<string, LucideIcon> = { Box, Car, House, ListChecks, PawPrint, Receipt, Wrench };

export function Icon({ name, size = 24, color }: { name: string; size?: number; color: ColorValue }) {
  const Component = ICONS[name] ?? Box;
  return <Component size={size} color={color as string} />;
}
