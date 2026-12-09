import {
  Archive,
  ArrowLeftRight,
  Bell,
  Car,
  ChartPie,
  Check,
  Circle,
  CircleUser,
  Contact,
  Ellipsis,
  FileText,
  Fuel,
  HandCoins,
  House,
  ListChecks,
  LogOut,
  Package,
  PawPrint,
  PiggyBank,
  Plus,
  Receipt,
  Repeat,
  Scale,
  Settings,
  Stethoscope,
  Tags,
  TriangleAlert,
  Upload,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/**
 * Iconos que pueden nombrar los descriptores de los módulos (`icon: "Receipt"`). Mapa
 * explícito y no `import *`: así el empaquetado solo incluye los que se usan.
 */
const ICONS: Record<string, LucideIcon> = {
  Archive,
  ArrowLeftRight,
  Bell,
  Car,
  ChartPie,
  Check,
  CircleUser,
  Contact,
  Ellipsis,
  FileText,
  Fuel,
  HandCoins,
  House,
  ListChecks,
  LogOut,
  Package,
  PawPrint,
  PiggyBank,
  Plus,
  Receipt,
  Repeat,
  Scale,
  Settings,
  Stethoscope,
  Tags,
  TriangleAlert,
  Upload,
  Users,
  Wrench,
};

export const ICON_NAMES: readonly string[] = Object.keys(ICONS);

/** Icono decorativo por nombre; uno desconocido se pinta como un círculo. */
export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  const Component = ICONS[name] ?? Circle;
  return <Component size={size} className={className} aria-hidden="true" />;
}
