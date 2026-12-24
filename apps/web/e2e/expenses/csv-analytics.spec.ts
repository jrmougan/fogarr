import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Importación de CSV bancario, analítica y exportación de extremo a extremo en la web. Hogar
// NUEVO por prueba y proyecto (`chromium`, escritorio; `mobile`, Pixel 7). Necesita las
// categorías de sistema (`pnpm db:seed`). El extracto es inventado.

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const tab = (page: Page, name: string) => page.getByTestId("expenses-tabs").getByRole("link", { name, exact: true });

/** Hoy en la zona del hogar, como lo escribe un banco español: dd/mm/aaaa. */
const today = () => new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());

/** Extracto inventado: `;`, decimales con coma, un ingreso, un separador entre comillas y una «fórmula». */
function statement(): { name: string; mimeType: string; buffer: Buffer } {
  const day = today();
  const lines = [
    "Fecha;Concepto;Importe;Saldo",
    `${day};MERCADO DE PRUEBA;-45,10;1.000,00`,
    `${day};"Farmacia; con punto y coma";-10,00;990,00`,
    `${day};NOMINA INVENTADA;1.500,00;2.490,00`,
    `${day};=cmd|' /C calc'!A0;-1,00;989,00`,
  ];
  // Con BOM y saltos de Windows, como lo exportan muchos bancos.
  return { name: "extracto-inventado.csv", mimeType: "text/csv", buffer: Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8") };
}

test("RF-GAS-53, RF-GAS-55, RF-GAS-56, RF-GAS-54 (web): importar un extracto con vista previa, ver la analítica y el resumen del mes, y exportar a CSV", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Extracto ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-GAS-53: el fichero se lee en el navegador, las columnas se reconocen solas y la vista previa marca lo importable", async () => {
    await page.goto(`${home}/expenses`);
    await tab(page, "Importar").click();
    await page.getByTestId("import-file").setInputFiles(statement());
    await expect(page.getByTestId("import-mapping-source")).toHaveAttribute("data-source", "detected");
    await expect(page.getByLabel("Columna de la fecha")).toHaveValue("0");
    await expect(page.getByLabel("Columna del concepto")).toHaveValue("1");
    await expect(page.getByLabel("Columna del importe")).toHaveValue("2");
    await expect(page.getByLabel("Formato de la fecha")).toHaveValue("DMY");
    await expect(page.getByLabel("Separador decimal")).toHaveValue(",");
    await expect(page.getByTestId("import-counter")).toHaveText("3 de 4 a importar");
    await expect(page.getByTestId("import-invalid-count")).toHaveText("1 fila no se puede importar");
    const preview = page.getByTestId("import-preview");
    // Las filas se numeran como en el fichero (la 1 es la cabecera). El ingreso no es un gasto: no se puede marcar.
    await expect(preview.locator('[data-row="4"]')).toHaveAttribute("data-issue", "NOT_EXPENSE");
    await expect(preview.locator('[data-row="4"]').getByRole("checkbox")).toBeDisabled();
    await expect(preview.locator('[data-row="3"]')).toContainText("Farmacia; con punto y coma");
    await expect(preview.locator('[data-row="3"]')).toContainText(/10,00\s€/);
    // La «fórmula» se pinta como texto, tal cual.
    await expect(preview.locator('[data-row="5"]')).toContainText("=cmd|' /C calc'!A0");
  });

  await test.step("RF-GAS-53 CA6: se excluye una fila con su casilla, se fija la categoría de otra y se importa", async () => {
    const preview = page.getByTestId("import-preview");
    await preview.getByRole("checkbox", { name: "Incluir la fila 3" }).uncheck();
    await expect(page.getByTestId("import-counter")).toHaveText("2 de 4 a importar");
    await preview.getByRole("checkbox", { name: "Incluir la fila 3" }).check();
    await expect(page.getByTestId("import-counter")).toHaveText("3 de 4 a importar");
    // La opción lleva el emoji delante: se elige por el nombre.
    const category = preview.getByLabel("Categoría de la fila 2");
    await category.selectOption(String(await category.locator("option", { hasText: "Comida" }).getAttribute("value")));
    await expect(page.getByTestId("import-submit")).toHaveText("Importar 3 gastos");
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("import-result")).toHaveText("3 añadidos · 0 omitidos");
  });

  await test.step("RF-GAS-53 CA2: al reimportar el mismo fichero las filas ya importadas salen desmarcadas y no cuentan, y el dispositivo recuerda las columnas", async () => {
    await page.getByTestId("import-file").setInputFiles(statement());
    await expect(page.getByTestId("import-mapping-source")).toHaveAttribute("data-source", "remembered");
    await expect(page.getByTestId("import-imported-count")).toHaveText("3 filas ya están importadas: no se volverán a importar");
    await expect(page.getByTestId("import-counter")).toHaveText("0 de 4 a importar");
    await page.getByRole("button", { name: "Marcar todas", exact: true }).click();
    await expect(page.getByTestId("import-counter")).toHaveText("0 de 4 a importar");
    await expect(page.getByTestId("import-submit")).toBeDisabled();
  });

  await test.step("RF-GAS-53 CA5: los gastos importados están en el listado del hogar", async () => {
    await page.goto(`${home}/expenses`);
    await expect(page.locator('[data-expense="MERCADO DE PRUEBA"]')).toContainText(/45,10\s€/);
    await expect(page.locator('[data-expense="Farmacia; con punto y coma"]')).toContainText(/10,00\s€/);
    await expect(page.locator("[data-expense]")).toHaveCount(3);
  });

  await test.step("RF-GAS-53: un fichero que no es un CSV se rechaza en el navegador, sin enviar nada", async () => {
    await tab(page, "Importar").click();
    await page.getByTestId("import-file").setInputFiles({ name: "foto.csv", mimeType: "text/csv", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x0d]) });
    await expect(page.getByTestId("import-read-error")).toHaveText("El fichero no parece un CSV de texto");
    await expect(page.getByTestId("import-preview")).toHaveCount(0);
  });

  await test.step("RF-GAS-55: la analítica da el total del mes, la categoría principal y el número de gastos, con el gráfico y su tabla", async () => {
    await tab(page, "Analítica").click();
    await expect(page.getByTestId("stat-month-total-value")).toHaveText(/56,10\s€/);
    await expect(page.getByTestId("stat-top-category-value")).toHaveText("Comida");
    await expect(page.getByTestId("stat-count-value")).toHaveText("3");
    // Media de 6 meses: 56,10 / 6 = 9,35.
    await expect(page.getByTestId("stat-average-value")).toHaveText(/9,35\s€/);
    const chart = page.getByTestId("chart-monthly");
    await expect(chart).toBeVisible();
    await expect(chart).toHaveAttribute("role", "img");
    await expect(chart).toHaveAttribute("aria-label", /últimos 6 meses/);
    await expect(chart.locator("[data-month]")).toHaveCount(6);
    // Ningún gráfico usa estilos en línea.
    expect(await page.getByTestId("expenses-analytics").locator("svg [style], svg[style]").count()).toBe(0);
    // La tabla alternativa dice lo mismo que el gráfico: el último mes es el actual.
    await page.getByTestId("analytics-monthly-details").locator("summary").click();
    const lastMonth = page.getByTestId("analytics-monthly-table").locator("tbody tr").last();
    await expect(lastMonth.getByTestId("month-total")).toHaveText(/56,10\s€/);
    await expect(lastMonth.getByTestId("month-share")).toHaveText(/56,10\s€/);
    const categories = page.getByTestId("analytics-categories").locator("li");
    await expect(categories).toHaveCount(2);
    await expect(categories.first()).toHaveAttribute("data-category", "Comida");
    await expect(categories.first().getByTestId("category-total")).toHaveText(/45,10\s€/);
    await expect(page.getByTestId("analytics-top-expenses").locator("li").first()).toContainText("MERCADO DE PRUEBA");
    await expect(page.getByTestId("analytics-products-empty")).toBeVisible();
  });

  await test.step("RF-GAS-56: el widget «Resumen del mes» del panel coincide con la analítica", async () => {
    await page.goto(home);
    const widget = page.locator('[data-widget="expenses.monthSummary"]');
    await expect(widget.getByTestId("widget-month-total")).toHaveText(/56,10\s€/);
    await expect(widget.getByTestId("widget-month-category")).toHaveText("Categoría principal: Comida");
    await expect(widget.getByTestId("widget-month-change")).toHaveText("Sin gastos el mes anterior para comparar");
    await widget.getByRole("link", { name: "Ver la analítica" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/analytics$`));
  });

  await test.step("RF-GAS-54: exportar descarga un CSV con nombre seguro, columnas de paridad y las fórmulas neutralizadas", async () => {
    await tab(page, "Exportar").click();
    await page.getByLabel("Compatible con Excel").check();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-download").click()]);
    expect(download.suggestedFilename()).toMatch(/^fogarr-gastos-\d{4}-\d{2}-\d{2}\.csv$/);
    const bytes = await readFile(await download.path());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    const lines = text.replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toMatch(/^fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas,etiquetas,parte_/);
    expect(lines).toHaveLength(5);
    expect(text).toMatch(/\d{4}-\d{2}-\d{2},MERCADO DE PRUEBA,45\.10,Comida,/);
    // La celda con punto y coma va entre comillas, para quien abra el fichero con ese separador.
    expect(text).toContain(',"Farmacia; con punto y coma",10.00,');
    // La celda que empezaba por «=» lleva el apóstrofo delante.
    expect(text).toContain(",'=cmd|' /C calc'!A0,1.00,");
    expect(text).not.toMatch(/(^|,)=cmd/m);
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-05 CA6, RF-GAS-53 CA2 (web): un gasto importado y borrado no vuelve al reimportar, la vista previa lo marca «Borrado antes» y se puede volver a incluir a mano", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Lápida ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("se importa el extracto y se borra uno de los gastos", async () => {
    await page.goto(`${home}/expenses/import`);
    await page.getByTestId("import-file").setInputFiles(statement());
    await expect(page.getByTestId("import-counter")).toHaveText("3 de 4 a importar");
    await expect(page.getByTestId("import-preview").locator('[data-row="2"]')).toHaveAttribute("data-status", "NEW");
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("import-result")).toHaveText("3 añadidos · 0 omitidos");
    await page.getByRole("link", { name: "Ver los gastos" }).click();
    await page.getByTestId("expenses-list").locator('[data-expense="MERCADO DE PRUEBA"]').getByRole("link").click();
    await page.getByTestId("expense-delete").click();
    await page.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await expect(page.locator("[data-expense]")).toHaveCount(2);
  });

  await test.step("RF-GAS-53 CA2: al reimportar, la fila borrada sale «Borrado antes» y desmarcada; las demás, «Ya importado», desmarcadas y sin casilla activa", async () => {
    await page.goto(`${home}/expenses/import`);
    await page.getByTestId("import-file").setInputFiles(statement());
    const preview = page.getByTestId("import-preview");
    await expect(preview.locator('[data-row="2"]')).toHaveAttribute("data-status", "DELETED");
    await expect(preview.locator('[data-row="2"]')).toContainText("Borrado antes");
    await expect(preview.getByRole("checkbox", { name: "Incluir la fila 2" })).not.toBeChecked();
    await expect(preview.locator('[data-row="3"]')).toHaveAttribute("data-status", "IMPORTED");
    await expect(preview.locator('[data-row="3"]')).toContainText("Ya importado");
    // Una fila ya importada sale desmarcada y sin casilla activa: el servidor la saltaría.
    await expect(preview.getByRole("checkbox", { name: "Incluir la fila 3" })).not.toBeChecked();
    await expect(preview.getByRole("checkbox", { name: "Incluir la fila 3" })).toBeDisabled();
    await expect(page.getByTestId("import-imported-count")).toHaveText("2 filas ya están importadas: no se volverán a importar");
    await expect(page.getByTestId("import-deleted-count")).toHaveText("1 fila ya se importó y el gasto se borró después: no se importará salvo que la marques");
    await expect(page.getByTestId("import-counter")).toHaveText("0 de 4 a importar");
    // «Marcar todas» no incluye ni la borrada ni las ya importadas: no hay nada que importar.
    await page.getByRole("button", { name: "Marcar todas", exact: true }).click();
    await expect(preview.getByRole("checkbox", { name: "Incluir la fila 2" })).not.toBeChecked();
    await expect(page.getByTestId("import-counter")).toHaveText("0 de 4 a importar");
    await expect(page.getByTestId("import-submit")).toBeDisabled();
  });

  await test.step("RF-GAS-53 CA2: marcada a mano, la fila borrada vuelve", async () => {
    await page.getByTestId("import-file").setInputFiles(statement());
    const preview = page.getByTestId("import-preview");
    await expect(preview.locator('[data-row="2"]')).toHaveAttribute("data-status", "DELETED");
    await preview.getByRole("checkbox", { name: "Incluir la fila 2" }).check();
    await expect(page.getByTestId("import-counter")).toHaveText("1 de 4 a importar");
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("import-result")).toHaveText("1 añadido · 0 omitidos");
    await expect(page.getByTestId("import-result-reincluded")).toHaveText("1 de ellos se había borrado antes y ha vuelto");
    await page.getByRole("link", { name: "Ver los gastos" }).click();
    await expect(page.locator("[data-expense]")).toHaveCount(3);
    await expect(page.locator('[data-expense="MERCADO DE PRUEBA"]')).toContainText(/45,10\s€/);
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-53 CA3 y CA4 (web): la vista previa avisa de las filas idénticas de un mismo fichero y las importa todas", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Idénticas ${testInfo.project.name} ${testInfo.retry}`);
  const day = today();
  // Dos cafés iguales el mismo día (con distinta caja y espacios: la huella los iguala) y un pan.
  const lines = ["Fecha;Concepto;Importe", `${day};CAFE DEL BARRIO;-1,50`, `${day};Pan;-1,20`, `${day};  cafe del barrio ;-1,50`];
  await page.goto(`${home}/expenses/import`);
  await page.getByTestId("import-file").setInputFiles({ name: "extracto-cafes.csv", mimeType: "text/csv", buffer: Buffer.from(`${lines.join("\n")}\n`, "utf8") });
  const preview = page.getByTestId("import-preview");
  await expect(page.getByTestId("import-counter")).toHaveText("3 de 3 a importar");
  await expect(page.getByTestId("import-repeated-count")).toContainText("2 filas son idénticas a otras de este fichero");
  await expect(preview.locator('[data-row="2"]')).toHaveAttribute("data-repeated", "true");
  await expect(preview.locator('[data-row="4"]')).toHaveAttribute("data-repeated", "true");
  await expect(preview.locator('[data-row="4"]')).toContainText("Idéntica a otra fila del fichero");
  await expect(preview.locator('[data-row="3"]')).not.toHaveAttribute("data-repeated", "true");
  // El aviso no desmarca nada: las dos se importan como gastos distintos (CA3).
  await expect(preview.getByRole("checkbox", { name: "Incluir la fila 4" })).toBeChecked();
  await page.getByTestId("import-submit").click();
  await expect(page.getByTestId("import-result")).toHaveText("3 añadidos · 0 omitidos");
  expect(problems).toEqual([]);
});

test("RF-GAS-55 CA2 (web): el periodo y la persona de la analítica van en la URL y los textos dicen de quién son; en el hogar personal no hay persona que elegir", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Periodo ${testInfo.project.name} ${testInfo.retry}`);
  const household = `/api/v1/households/${home.slice("/h/".length)}`;
  const headers = { origin: new URL(page.url()).origin };
  const added = await page.request.post(`${household}/members`, { headers, data: { displayName: "Bruno" } });
  expect(added.ok()).toBe(true);
  const { id: brunoId } = (await added.json()) as { id: string };
  // Uno de enero de 2025, entero de Bruno: fuera de los últimos 6 meses.
  const old = await page.request.post(`${household}/expenses/expenses`, {
    headers,
    data: { description: "Matrícula", amountCents: 12000, date: "2025-01-15", split: { strategy: "EXCLUSIVE", participants: [{ memberId: brunoId }] } },
  });
  expect(old.status()).toBe(201);
  const showing = page.getByTestId("analytics-showing");
  const months = page.getByTestId("chart-monthly").locator("[data-month]");

  await test.step("«Últimos 3 meses» y otra persona cambian la URL, los datos y los textos", async () => {
    await page.goto(`${home}/expenses/analytics`);
    await expect(showing).toContainText("tu parte y tu saldo");
    await expect(months).toHaveCount(6);
    await page.getByLabel("Periodo", { exact: true }).selectOption({ label: "Últimos 3 meses" });
    await expect(months).toHaveCount(3);
    await expect(page).toHaveURL(/months=3/);
    await page.getByLabel("Ver la parte de").selectOption({ label: "Bruno" });
    await expect(showing).toContainText("parte y saldo de Bruno");
    await expect(page.getByRole("heading", { name: "Evolución del saldo de Bruno" })).toBeVisible();
    await expect(page.getByTestId("expenses-analytics")).not.toContainText(/mi parte|mi saldo/i);
    await expect(page.getByText("Según los tickets de los últimos 3 meses de todo el hogar")).toBeVisible();
  });

  await test.step("dos meses elegidos: más de 24 se explica y no se pide; los que caben se ven y sobreviven a recargar", async () => {
    await page.getByLabel("Periodo", { exact: true }).selectOption({ label: "Elegir meses" });
    await page.getByLabel("Desde el mes").fill("2023-01");
    await page.getByLabel("Hasta el mes").fill("2025-01");
    await page.getByRole("button", { name: "Ver estos meses" }).click();
    await expect(page.getByRole("alert")).toContainText("caben 24 meses como mucho");
    await page.getByLabel("Desde el mes").fill("2024-12");
    await page.getByRole("button", { name: "Ver estos meses" }).click();
    await expect(showing).toHaveText("De diciembre de 2024 a enero de 2025 · parte y saldo de Bruno");
    await expect(page.getByTestId("stat-month-total-value")).toHaveText(/120,00\s€/);
    await expect(page.getByTestId("stat-month-total")).toContainText(/Parte de Bruno: 120,00\s€/);
    await page.reload();
    await expect(showing).toHaveText("De diciembre de 2024 a enero de 2025 · parte y saldo de Bruno");
    await expect(page.getByLabel("Desde el mes")).toHaveValue("2024-12");
  });

  await test.step("un enlace con un periodo que no vale lo explica y ofrece volver a los últimos 6 meses", async () => {
    await page.goto(`${home}/expenses/analytics?from=2020-01&to=2025-01`);
    await expect(page.getByTestId("analytics-error")).toContainText("Ese periodo no vale");
    await page.getByRole("button", { name: "Ver los últimos 6 meses" }).click();
    await expect(months).toHaveCount(6);
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/analytics$`));
  });

  await test.step("en el hogar personal la página está, con periodo y sin persona", async () => {
    const { items } = (await (await page.request.get("/api/v1/households")).json()) as { items: { id: string; type: string }[] };
    const personal = items.find((item) => item.type === "PERSONAL");
    await page.goto(`/h/${personal?.id}/expenses`);
    await tab(page, "Analítica").click();
    await expect(page.getByTestId("chart-monthly")).toBeVisible();
    await page.getByLabel("Periodo", { exact: true }).selectOption({ label: "Últimos 12 meses" });
    await expect(months).toHaveCount(12);
    await expect(page.getByLabel("Ver la parte de")).toHaveCount(0);
  });

  // 360 px: ninguna pantalla nueva obliga a desplazarse de lado.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${home}/expenses/analytics?from=2024-12&to=2025-01&member=${brunoId}`);
  await expect(showing).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(problems).toEqual([]);
});
