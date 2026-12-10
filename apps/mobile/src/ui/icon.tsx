import type { ColorValue } from "react-native";
import { Bell, Box, Car, ChevronRight, ExternalLink, House, ListChecks, PawPrint, Receipt, Smartphone, Wrench, type LucideIcon } from "lucide-react-native";

// Registro de iconos de la aplicación: los mismos NOMBRES lucide que la web
// (`apps/web/src/ui`), que es como se guardan en los descriptores.
const ICONS: Record<string, LucideIcon> = { Bell, Box, Car, ChevronRight, ExternalLink, House, ListChecks, PawPrint, Receipt, Smartphone, Wrench };

export function Icon({ name, size = 24, color }: { name: string; size?: number; color: ColorValue }) {
  const Component = ICONS[name] ?? Box;
  return <Component size={size} color={color as string} />;
}
