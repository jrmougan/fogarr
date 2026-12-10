import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// CE-05 (docs/spec/00-vision-y-alcance.md): un hogar de CINCO miembros, cuatro de ellos sin
// cuenta, con gastos repartidos de todas las formas del alta (`EQUAL` entre todos y entre
// algunos, `SHARES`, `PERCENT`, `EXCLUSIVE` y `CUSTOM`) y pagados por personas distintas. La
// pantalla de saldos debe dar el saldo exacto de cada uno y el plan de pagos del anexo A.6.
// Hogar NUEVO por prueba y proyecto (`chromium` y `mobile`). Necesita `pnpm db:seed`.

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Importe con el formato del idioma: «63,66 €» (con espacio duro) y signo menos en cualquiera de sus formas. */
const eur = (text: string) => new RegExp(`^${text.replace("-", "[-−]")}\\s€$`);

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

const EVERYONE = ["Ana", "Bea", "Ciro", "Dani", "Eva"] as const;
type Name = (typeof EVERYONE)[number];

interface Draft {
  description: string;
  amount: string;
  paidBy: Name;
  strategy: "EQUAL" | "SHARES" | "PERCENT" | "EXCLUSIVE" | "CUSTOM";
  /** Participantes y, si la estrategia lo pide, su valor tal como se teclea. */
  participants: Partial<Record<Name, string>>;
  /** Parte que la vista previa del formulario debe enseñar a cada participante. */
  parts: Partial<Record<Name, string>>;
}

/** Valor tecleado por estrategia: etiqueta del campo de cada participante. */
const VALUE_LABEL = { SHARES: "Peso de", PERCENT: "Porcentaje de", CUSTOM: "Importe de" } as const;

async function addExpense(page: Page, home: string, draft: Draft): Promise<void> {
  await page.goto(`${home}/expenses/new`);
  const form = page.getByTestId("expense-form");
  const row = (name: Name): Locator => form.getByTestId("split-editor").locator(`[data-member="${name}"]`);
  await form.getByLabel("Descripción", { exact: true }).fill(draft.description);
  await form.getByLabel(/^Importe \(/).fill(draft.amount);
  await form.getByLabel("¿Quién pagó?").selectOption({ label: draft.paidBy === "Ana" ? "Ana (Tú)" : draft.paidBy });
  await form.getByLabel("Cómo se reparte").selectOption(draft.strategy);
  if (draft.strategy === "EXCLUSIVE") {
    const [beneficiary] = Object.keys(draft.participants) as Name[];
    await row(beneficiary as Name).getByRole("radio").check();
  } else {
    for (const name of EVERYONE) await row(name).getByRole("checkbox").setChecked(name in draft.participants);
  }
  if (draft.strategy === "SHARES" || draft.strategy === "PERCENT" || draft.strategy === "CUSTOM") {
    for (const [name, value] of Object.entries(draft.participants)) await form.getByLabel(`${VALUE_LABEL[draft.strategy]} ${name}`, { exact: true }).fill(value);
  }
  // La vista previa enseña la parte de cada uno antes de guardar (RF-GAS-11).
  for (const name of EVERYONE) {
    const expected = draft.parts[name];
    await expect(row(name).getByTestId("split-part"), `${draft.description}: parte de ${name}`).toHaveText(expected ? eur(expected) : "—");
  }
  await form.getByRole("button", { name: "Guardar gasto" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
}

test("CE-05, RF-GAS-18 CA2, RF-GAS-35, RF-GAS-36 (web): cinco miembros, cuatro sin cuenta, con repartos distintos; los saldos y el plan de pagos son los exactos", async ({ page }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Cinco ${testInfo.project.name} ${testInfo.retry}`);
  // Por este orden: es el orden canónico, que decide a quién va el céntimo sobrante.
  for (const name of ["Bea", "Ciro", "Dani", "Eva"] as const) await addManagedMember(page, home, name);

  await test.step("seis gastos, cada uno con una estrategia y un pagador", async () => {
    // Cena 100,00 € de Ana entre los cinco: 20,00 € cada uno.
    await addExpense(page, home, {
      description: "Cena de cinco",
      amount: "100",
      paidBy: "Ana",
      strategy: "EQUAL",
      participants: { Ana: "", Bea: "", Ciro: "", Dani: "", Eva: "" },
      parts: { Ana: "20,00", Bea: "20,00", Ciro: "20,00", Dani: "20,00", Eva: "20,00" },
    });
    // Luz 40,00 € de Bea entre tres: el céntimo sobrante, al primero (Ana).
    await addExpense(page, home, {
      description: "Luz",
      amount: "40",
      paidBy: "Bea",
      strategy: "EQUAL",
      participants: { Ana: "", Bea: "", Ciro: "" },
      parts: { Ana: "13,34", Bea: "13,33", Ciro: "13,33" },
    });
    // Compra 60,00 € de Ciro, que no participa: Dani pesa 2 y Eva 1.
    await addExpense(page, home, {
      description: "Compra grande",
      amount: "60",
      paidBy: "Ciro",
      strategy: "SHARES",
      participants: { Dani: "2", Eva: "1" },
      parts: { Dani: "40,00", Eva: "20,00" },
    });
    // Gasolina 30,00 € de Dani, a medias con Ana por porcentajes.
    await addExpense(page, home, {
      description: "Gasolina",
      amount: "30",
      paidBy: "Dani",
      strategy: "PERCENT",
      participants: { Ana: "50", Dani: "50" },
      parts: { Ana: "15,00", Dani: "15,00" },
    });
    // Regalo 25,00 € que paga Eva y es entero para Bea.
    await addExpense(page, home, {
      description: "Regalo",
      amount: "25",
      paidBy: "Eva",
      strategy: "EXCLUSIVE",
      participants: { Bea: "" },
      parts: { Bea: "25,00" },
    });
    // Farmacia 12,00 € de Ana con importes exactos para Bea y Eva.
    await addExpense(page, home, {
      description: "Farmacia",
      amount: "12",
      paidBy: "Ana",
      strategy: "CUSTOM",
      participants: { Bea: "4", Eva: "8" },
      parts: { Bea: "4,00", Eva: "8,00" },
    });
    await expect(page.getByTestId("expenses-list").locator("[data-expense]")).toHaveCount(6);
  });

  await test.step("RF-GAS-35: saldo de cada uno = pagado − su parte, y suman cero", async () => {
    await page.goto(`${home}/expenses/balances`);
    const balance = (name: Name) => page.getByTestId("balance-list").locator(`[data-member="${name}"]`).getByTestId("balance-amount");
    // Ana: 112,00 − 48,34; Bea: 40,00 − 62,33; Ciro: 60,00 − 33,33; Dani: 30,00 − 75,00; Eva: 25,00 − 48,00.
    await expect(balance("Ana")).toHaveText(eur("63,66"));
    await expect(balance("Bea")).toHaveText(eur("-22,33"));
    await expect(balance("Ciro")).toHaveText(eur("26,67"));
    await expect(balance("Dani")).toHaveText(eur("-45,00"));
    await expect(balance("Eva")).toHaveText(eur("-23,00"));
  });

  await test.step("RF-GAS-36: el plan tiene N − 1 = 4 pagos, en el orden del anexo A.6, y deja a todos en paz", async () => {
    // Sin parejas exactas; voraz: el mayor deudor paga al mayor acreedor.
    const plan = page.getByTestId("payment-plan").locator("li");
    await expect(plan).toHaveCount(4);
    const expected = [
      ["Dani paga a Ana", "45,00"],
      ["Eva paga a Ciro", "23,00"],
      ["Bea paga a Ana", "18,66"],
      ["Bea paga a Ciro", "3,67"],
    ] as const;
    for (const [index, [text, amount]] of expected.entries()) {
      await expect(plan.nth(index)).toContainText(text);
      await expect(plan.nth(index)).toContainText(new RegExp(`${amount}\\s€`));
    }
  });

  expect(problems).toEqual([]);
});
