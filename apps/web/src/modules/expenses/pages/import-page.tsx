import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useImportExpenses, usePreviewImport } from "@fogarr/module-expenses/client/use-import";
import {
  CSV_DATE_FORMATS,
  CSV_MAX_BYTES,
  CsvError,
  decodeCsv,
  detectMapping,
  IMPORT_MAX_ROWS,
  mappingFits,
  normalizeBankRows,
  parseCsv,
  repeatedBankRowLines,
  type CsvDateFormat,
  type CsvDecimal,
  type CsvExpenseSign,
  type CsvMapping,
  type BankRow,
} from "@fogarr/module-expenses/domain/bank-csv";
import type { ImportPreviewResult, ImportResult } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, SelectField, TextField } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";

/** Dónde recuerda este dispositivo el último mapeo de columnas (solo índices y formatos). */
export const IMPORT_MAPPING_KEY = "fogarr_expenses_csv_mapping";
/** Filas de la vista previa que se pintan de una vez. */
const PREVIEW_PAGE = 100;
/** Estado de una fila según el servidor (enumerado abierto: un valor desconocido no marca nada). */
type PreviewStatus = ImportPreviewResult["rows"][number]["status"];
const READ_ERRORS: readonly string[] = ["TOO_LARGE", "BINARY", "EMPTY", "TOO_MANY_ROWS", "TOO_MANY_COLUMNS", "FIELD_TOO_LONG", "UNTERMINATED_QUOTE"];
const FALLBACK_MAPPING: CsvMapping = { firstDataRow: 1, dateColumn: 0, descriptionColumn: 1, amountColumn: 2, dateFormat: "DMY", decimal: ",", expenseSign: "negative" };

function rememberedMapping(rows: readonly string[][]): CsvMapping | null {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(IMPORT_MAPPING_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return null;
    const mapping = stored as CsvMapping;
    // Lo guardado no es de fiar: solo vale si es un mapeo bien formado para ESTE fichero.
    return mappingFits(mapping, rows)
      ? { firstDataRow: mapping.firstDataRow, dateColumn: mapping.dateColumn, amountColumn: mapping.amountColumn, descriptionColumn: mapping.descriptionColumn, dateFormat: mapping.dateFormat, decimal: mapping.decimal, expenseSign: mapping.expenseSign }
      : null;
  } catch {
    return null;
  }
}

function rememberMapping(mapping: CsvMapping): void {
  try {
    window.localStorage.setItem(IMPORT_MAPPING_KEY, JSON.stringify(mapping));
  } catch {
    // Sin almacenamiento (modo privado): la próxima vez se vuelve a detectar.
  }
}

interface Loaded {
  rows: string[][];
  source: "detected" | "remembered" | "unknown";
}

/** Estado de cada fila según el servidor, para UNA lista de filas importables concreta. */
interface Preview {
  rows: readonly BankRow[];
  statusOf: ReadonlyMap<number, PreviewStatus>;
}

/**
 * Importación de CSV bancario (RF-GAS-53). El fichero se lee, se descodifica y se analiza EN
 * EL NAVEGADOR con el dominio compartido; el servidor solo recibe fecha, céntimos y concepto
 * de las filas marcadas, y lo vuelve a validar todo. Pasos: fichero, columnas, vista previa
 * con casillas y categoría por fila, e importar. El contenido se pinta siempre como texto.
 *
 * La vista previa pregunta al servidor qué filas ya están importadas y cuáles se importaron y
 * se borraron después (RF-GAS-53 CA2). Las «Ya importado» salen desmarcadas y sin casilla
 * activa: el servidor las saltaría igualmente, así que no cuentan como «a importar». Las
 * «Borrado antes» salen desmarcadas y solo se importan si se marcan una a una («Marcar todas»
 * no las incluye).
 */
export function ImportPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const detail = useHousehold(household.id);
  const categories = useCategories(household.id);
  const importer = useImportExpenses();
  const { mutate: requestPreview } = usePreviewImport();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<CsvMapping>(FALLBACK_MAPPING);
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [categoryOf, setCategoryOf] = useState<ReadonlyMap<number, string>>(new Map());
  // Filas «borradas antes» que se han marcado a mano para volver a importarlas.
  const [reincluded, setReincluded] = useState<ReadonlySet<number>>(new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [defaultCategoryId, setDefaultCategoryId] = useState("");
  const [shown, setShown] = useState(PREVIEW_PAGE);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const currency = detail.data?.currency ?? "EUR";
  const timezone = detail.data?.timezone;
  // Última fecha admitida: mañana en la zona del hogar (RF-GAS-02 CA3).
  const [openedAt] = useState(() => new Date());
  const latestDate = useMemo(() => (timezone ? addToPlainDate(todayIn(timezone, openedAt), { days: 1 }) : undefined), [timezone, openedAt]);
  const fits = loaded !== null && mappingFits(mapping, loaded.rows);
  const rows = useMemo(() => (loaded && fits ? normalizeBankRows(loaded.rows, mapping, latestDate) : []), [loaded, fits, mapping, latestDate]);
  const importable = useMemo(() => rows.filter((row) => row.issue === null), [rows]);
  // Filas idénticas dentro del fichero (RF-GAS-53 CA3 y CA4): se avisan, no se desmarcan.
  const repeated = useMemo(() => repeatedBankRowLines(rows), [rows]);
  // Solo vale la vista previa de ESTAS filas: si cambia el mapeo, hasta que llegue la nueva no
  // se marca nada (y el servidor salta igualmente lo ya importado).
  const statusOf = (line: number): PreviewStatus | undefined => (preview?.rows === importable ? preview.statusOf.get(line) : undefined);
  const isDeleted = (line: number) => statusOf(line) === "DELETED";
  const isImported = (line: number) => statusOf(line) === "IMPORTED";
  const selected = importable.filter((row) => !excluded.has(row.line) && !isImported(row.line) && (!isDeleted(row.line) || reincluded.has(row.line)));
  const deletedCount = importable.filter((row) => isDeleted(row.line)).length;
  const importedCount = importable.filter((row) => isImported(row.line)).length;
  const categoryOptions = (categories.data?.items ?? []).map((category) => ({ value: category.id, label: `${category.emoji} ${category.name}` }));
  const width = loaded ? Math.max(0, ...loaded.rows.slice(0, 50).map((row) => row.length)) : 0;
  const headerRow = loaded?.rows[Math.max(0, mapping.firstDataRow - 1)] ?? [];
  const sampleRow = loaded?.rows[mapping.firstDataRow] ?? [];
  const columnOptions = Array.from({ length: width }, (_, index) => ({
    value: String(index),
    label: t("expenses.import.columnOption", { number: index + 1, sample: (mapping.firstDataRow > 0 ? headerRow[index] : sampleRow[index])?.slice(0, 40) || "—" }),
  }));

  useEffect(() => {
    if (importable.length === 0) return;
    requestPreview(
      { householdId: household.id, rows: importable.map((row) => ({ date: row.date as string, amountCents: row.amountCents as number, description: row.description })) },
      { onSuccess: (data) => setPreview({ rows: importable, statusOf: new Map(importable.map((row, index) => [row.line, data.rows[index]?.status ?? "NEW"])) }) },
    );
  }, [importable, household.id, requestPreview]);

  function reset(): void {
    setLoaded(null);
    setReadError(null);
    setExcluded(new Set());
    setReincluded(new Set());
    setCategoryOf(new Map());
    setShown(PREVIEW_PAGE);
    importer.reset();
    setInputKey((key) => key + 1);
  }

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    setResult(null);
    setLoaded(null);
    setReadError(null);
    setExcluded(new Set());
    setReincluded(new Set());
    setCategoryOf(new Map());
    setShown(PREVIEW_PAGE);
    importer.reset();
    if (!file) return;
    try {
      // El tamaño se comprueba ANTES de leer nada.
      if (file.size > CSV_MAX_BYTES) throw new CsvError("TOO_LARGE");
      const parsed = parseCsv(decodeCsv(new Uint8Array(await file.arrayBuffer())).text);
      const remembered = rememberedMapping(parsed.rows);
      const detected = remembered ? null : detectMapping(parsed.rows);
      setMapping(remembered ?? detected ?? { ...FALLBACK_MAPPING, firstDataRow: Math.min(1, parsed.rows.length - 1) });
      setLoaded({ rows: parsed.rows, source: remembered ? "remembered" : detected ? "detected" : "unknown" });
    } catch (error) {
      const code = error instanceof CsvError ? error.code : "unknown";
      setReadError(READ_ERRORS.includes(code) ? code : "unknown");
    }
  }

  const change = (patch: Partial<CsvMapping>) => {
    setMapping((current) => ({ ...current, ...patch }));
    setExcluded(new Set());
    setReincluded(new Set());
    setCategoryOf(new Map());
    setShown(PREVIEW_PAGE);
    importer.reset();
  };
  const toggle = (line: number, include: boolean) => {
    setExcluded((current) => {
      const next = new Set(current);
      if (include) next.delete(line);
      else next.add(line);
      return next;
    });
    // Una fila «borrada antes» solo entra marcándola a mano (`includeDeleted`).
    if (isDeleted(line))
      setReincluded((current) => {
        const next = new Set(current);
        if (include) next.add(line);
        else next.delete(line);
        return next;
      });
  };
  const setRowCategory = (line: number, categoryId: string) =>
    setCategoryOf((current) => {
      const next = new Map(current);
      if (categoryId) next.set(line, categoryId);
      else next.delete(line);
      return next;
    });

  function submit(): void {
    if (importer.isPending || selected.length === 0 || selected.length > IMPORT_MAX_ROWS) return;
    importer.mutate(
      {
        householdId: household.id,
        rows: selected.map((row) => {
          const categoryId = categoryOf.get(row.line);
          return {
            date: row.date as string,
            amountCents: row.amountCents as number,
            description: row.description,
            ...(categoryId ? { categoryId } : {}),
            ...(isDeleted(row.line) && reincluded.has(row.line) ? { includeDeleted: true } : {}),
          };
        }),
        ...(defaultCategoryId ? { defaultCategoryId } : {}),
      },
      {
        onSuccess: (data) => {
          rememberMapping(mapping);
          setResult(data);
          reset();
        },
      },
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-import">
      <h1 className="text-xl font-bold">{t("expenses.import.title")}</h1>
      <ExpensesTabs household={household} />

      {result ? (
        <Card>
          <output className="text-lg font-medium" data-testid="import-result">
            {t("expenses.import.result", { created: result.created, skipped: result.skipped })}
          </output>
          {result.reincluded > 0 ? (
            <p className="text-sm text-muted" data-testid="import-result-reincluded">
              {t("expenses.import.resultReincluded", { count: result.reincluded })}
            </p>
          ) : null}
          {result.skipped > 0 ? <p className="text-sm text-muted">{t("expenses.import.resultHint")}</p> : null}
          <Link to="/h/$householdId/expenses" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
            {t("expenses.import.seeExpenses")}
          </Link>
        </Card>
      ) : null}

      <Card>
        <p className="text-sm text-muted">{t("expenses.import.intro")}</p>
        <TextField key={inputKey} label={t("expenses.import.file")} hint={t("expenses.import.fileHint")} type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(event) => void choose(event)} data-testid="import-file" />
        {readError ? (
          <p role="alert" className="text-sm text-danger" data-testid="import-read-error">
            {t(`expenses.import.readError.${readError}`)}
          </p>
        ) : null}
      </Card>

      {loaded ? (
        <Card title={t("expenses.import.mapping")}>
          <p className="text-sm text-muted" data-testid="import-mapping-source" data-source={loaded.source}>
            {t(loaded.source === "remembered" ? "expenses.import.mappingRemembered" : loaded.source === "detected" ? "expenses.import.mappingDetected" : "expenses.import.mappingUnknown")}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="import-mapping">
            <SelectField label={t("expenses.import.dateColumn")} value={String(mapping.dateColumn)} options={columnOptions} onChange={(event) => change({ dateColumn: Number(event.target.value) })} />
            <SelectField label={t("expenses.import.amountColumn")} value={String(mapping.amountColumn)} options={columnOptions} onChange={(event) => change({ amountColumn: Number(event.target.value) })} />
            <SelectField label={t("expenses.import.descriptionColumn")} value={String(mapping.descriptionColumn)} options={columnOptions} onChange={(event) => change({ descriptionColumn: Number(event.target.value) })} />
            <SelectField
              label={t("expenses.import.dateFormat")}
              value={mapping.dateFormat}
              options={CSV_DATE_FORMATS.map((format) => ({ value: format, label: t(`expenses.import.dateFormats.${format}`) }))}
              onChange={(event) => change({ dateFormat: event.target.value as CsvDateFormat })}
            />
            <SelectField
              label={t("expenses.import.decimal")}
              value={mapping.decimal}
              options={[
                { value: ",", label: t("expenses.import.decimals.comma") },
                { value: ".", label: t("expenses.import.decimals.dot") },
              ]}
              onChange={(event) => change({ decimal: event.target.value as CsvDecimal })}
            />
            <SelectField
              label={t("expenses.import.expenseSign")}
              value={mapping.expenseSign}
              options={[
                { value: "negative", label: t("expenses.import.signs.negative") },
                { value: "positive", label: t("expenses.import.signs.positive") },
              ]}
              onChange={(event) => change({ expenseSign: event.target.value as CsvExpenseSign })}
            />
            <TextField
              label={t("expenses.import.firstDataRow")}
              type="number"
              inputMode="numeric"
              min={1}
              max={loaded.rows.length}
              value={String(mapping.firstDataRow + 1)}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= loaded.rows.length) change({ firstDataRow: value - 1 });
              }}
            />
            <SelectField
              label={t("expenses.import.defaultCategory")}
              hint={t("expenses.import.defaultCategoryHint")}
              value={defaultCategoryId}
              options={[{ value: "", label: t("expenses.import.categoryDefault") }, ...categoryOptions]}
              onChange={(event) => setDefaultCategoryId(event.target.value)}
            />
          </div>
          {!fits ? (
            <p role="alert" className="text-sm text-danger">
              {t("expenses.import.sameColumn")}
            </p>
          ) : null}
        </Card>
      ) : null}

      {loaded && fits ? (
        <Card title={t("expenses.import.preview")}>
          <div className="flex flex-wrap items-center gap-3">
            <p className="font-medium" aria-live="polite" data-testid="import-counter">
              {t("expenses.import.counter", { selected: selected.length, total: rows.length })}
            </p>
            <Button variant="ghost" onClick={() => setExcluded(new Set())}>
              {t("expenses.import.selectAll")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setExcluded(new Set(importable.map((row) => row.line)));
                setReincluded(new Set());
              }}
            >
              {t("expenses.import.selectNone")}
            </Button>
          </div>
          {rows.length > importable.length ? (
            <p className="text-sm text-muted" data-testid="import-invalid-count">
              {t("expenses.import.notImportable", { count: rows.length - importable.length })}
            </p>
          ) : null}
          {repeated.size > 0 ? (
            <p className="text-sm text-muted" data-testid="import-repeated-count">
              {t("expenses.import.repeated", { count: repeated.size })}
            </p>
          ) : null}
          {importedCount > 0 ? (
            <p className="text-sm text-muted" data-testid="import-imported-count">
              {t("expenses.import.importedBefore", { count: importedCount })}
            </p>
          ) : null}
          {deletedCount > 0 ? (
            <p className="text-sm text-muted" data-testid="import-deleted-count">
              {t("expenses.import.deletedBefore", { count: deletedCount })}
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="import-preview">
              <thead>
                <tr className="border-b border-border text-left">
                  <th scope="col" className="px-2 py-1 font-medium">
                    {t("expenses.import.col.include")}
                  </th>
                  <th scope="col" className="px-2 py-1 font-medium">
                    {t("expenses.import.col.date")}
                  </th>
                  <th scope="col" className="px-2 py-1 font-medium">
                    {t("expenses.import.col.description")}
                  </th>
                  <th scope="col" className="px-2 py-1 text-right font-medium">
                    {t("expenses.import.col.amount")}
                  </th>
                  <th scope="col" className="px-2 py-1 font-medium">
                    {t("expenses.import.col.category")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((row) => {
                  const ok = row.issue === null;
                  const status = ok ? statusOf(row.line) : undefined;
                  const imported = status === "IMPORTED";
                  const checked = ok && !imported && !excluded.has(row.line) && (status !== "DELETED" || reincluded.has(row.line));
                  return (
                    <tr key={row.line} className="border-b border-border last:border-0" data-row={row.line} data-issue={row.issue ?? ""} data-status={status ?? ""} data-repeated={repeated.has(row.line) ? "true" : undefined}>
                      <td className="px-2 py-1">
                        <input
                          type="checkbox"
                          className="size-5 accent-primary"
                          aria-label={t("expenses.import.includeRow", { line: row.line })}
                          checked={checked}
                          disabled={!ok || imported}
                          onChange={(event) => toggle(row.line, event.target.checked)}
                        />
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">{row.date ? date(row.date) : "—"}</td>
                      <td className="max-w-64 px-2 py-1">
                        <span className="block truncate">{row.description || "—"}</span>
                        {status === "DELETED" || status === "IMPORTED" ? (
                          <span className={status === "DELETED" ? "text-xs font-medium text-primary" : "text-xs text-muted"}>{t(`expenses.import.status.${status}`)}</span>
                        ) : null}
                        {repeated.has(row.line) ? <span className="block text-xs font-medium text-primary">{t("expenses.import.repeatedRow")}</span> : null}
                      </td>
                      <td className="px-2 py-1 text-right whitespace-nowrap tabular-nums">{row.amountCents !== null ? money(row.amountCents, currency) : "—"}</td>
                      <td className="px-2 py-1">
                        {ok ? (
                          <select
                            className="min-h-9 max-w-44 rounded-card border border-border bg-surface px-2"
                            aria-label={t("expenses.import.categoryOfRow", { line: row.line })}
                            value={categoryOf.get(row.line) ?? ""}
                            onChange={(event) => setRowCategory(row.line, event.target.value)}
                          >
                            <option value="">{t("expenses.import.categoryDefault")}</option>
                            {categoryOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-muted">{t(`expenses.import.issue.${row.issue}`)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > shown ? (
            <Button variant="secondary" className="self-start" onClick={() => setShown((count) => count + PREVIEW_PAGE)}>
              {t("expenses.import.more")}
            </Button>
          ) : null}
          {selected.length > IMPORT_MAX_ROWS ? (
            <p role="alert" className="text-sm text-danger">
              {t("expenses.import.tooMany")}
            </p>
          ) : null}
          {importer.isError ? (
            <p role="alert" className="text-sm text-danger" data-testid="import-error">
              {failureText(importer.error, t)}
            </p>
          ) : null}
          <Button className="self-start" disabled={importer.isPending || selected.length === 0 || selected.length > IMPORT_MAX_ROWS} onClick={submit} data-testid="import-submit">
            {importer.isPending ? t("expenses.import.importing") : t("expenses.import.submit", { count: selected.length })}
          </Button>
        </Card>
      ) : null}
    </div>
  );
}
