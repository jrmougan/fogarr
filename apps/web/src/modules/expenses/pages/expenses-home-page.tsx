import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { ModulePlaceholderPage } from "@/core/components";

/** Pantalla provisional de «Gastos». TODO(expenses): pantallas reales (docs/spec/02-gastos.md). */
export function ExpensesHomePage() {
  return <ModulePlaceholderPage descriptor={expensesDescriptor} specFile="02-gastos.md" />;
}
