import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { ModulePlaceholderScreen } from "@/core/components";

// Pantalla provisional del módulo en la aplicación (ruta /h/{householdId}/expenses).
// TODO(expenses): pantallas reales con los hooks compartidos de `@fogarr/module-expenses/client/*`.
export default function ExpensesHomeScreen() {
  return <ModulePlaceholderScreen descriptor={expensesDescriptor} specFile="02-gastos.md" />;
}
