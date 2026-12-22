import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import type { Cost, Member, SimilarCost } from "../contract/schemas";
import { COST_PROVIDER } from "../kernel/cost-policy";
import { isModuleId, MODULE_IDS, type EntityRef, type ModuleId } from "../kernel/entity-ref";
import { checkCostField, costFieldLock, expenseOffer, initialCostValues, type CostFieldOutput, type CostFieldProblems, type CostFieldValues } from "../lib/cost-field";
import type { PlainDate } from "../lib/dates";
import { useApiContext } from "./api-provider";
import { useCoreApi } from "./use-api-slice";
import { useHousehold, useMembers } from "./use-households";

/** Entidad a la que se imputan los costes (un vehículo, una mascota…). */
export interface CostSubject {
  moduleId: ModuleId;
  entityType: string;
  entityId: string;
}

/**
 * Costes imputados a una entidad, del más reciente al más antiguo, paginados por cursor
 * (`contract.core.costs.list`, revisión 29). Cada página trae el total del filtro COMPLETO.
 */
export function useCosts(householdId: string, subject: CostSubject, range: { from?: PlainDate | undefined; to?: PlainDate | undefined; sourceModule?: ModuleId | undefined } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.costs.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        householdId,
        subjectModule: subject.moduleId,
        subjectType: subject.entityType,
        subjectId: subject.entityId,
        ...(range.from ? { from: range.from } : {}),
        ...(range.to ? { to: range.to } : {}),
        // `expenses`: solo los de gastos imputados desde Gastos (RF-NUC-174).
        ...(range.sourceModule ? { sourceModule: range.sourceModule } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  );
}

/** Caduca los costes leídos: los cambian las escrituras de su módulo y las del gasto enlazado (RF-NUC-128). */
export function useInvalidateCosts(): () => Promise<void> {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.costs.key() });
}

/**
 * Caduca lo leído del módulo que lleva los costes a gastos: el núcleo no lo importa, solo usa la
 * clave de su rebanada. La llama el módulo cuya escritura crea, cambia o borra un gasto enlazado.
 */
export function useInvalidateCostProvider(): () => Promise<void> {
  const { utils } = useApiContext();
  const queryClient = useQueryClient();
  const provider = utils[COST_PROVIDER.moduleId] as { key(): QueryKey } | undefined;
  return async () => {
    if (provider) await queryClient.invalidateQueries({ queryKey: provider.key() });
  };
}

/**
 * «Pasar a Gastos» (`contract.core.costs.link`, RF-NUC-127), por `costIds` o por `subject`
 * (como mucho 100 por petición; `remaining` dice cuántos quedan). Caduca los costes y todo lo
 * leído del módulo proveedor.
 */
export function useLinkCosts() {
  const api = useCoreApi();
  const invalidateCosts = useInvalidateCosts();
  const invalidateProvider = useInvalidateCostProvider();
  return useMutation(
    api.costs.link.mutationOptions({
      onSuccess: async () => {
        await Promise.all([invalidateCosts(), invalidateProvider()]);
      },
    }),
  );
}

/**
 * Caduca lo leído de los módulos cuyas entidades admiten gastos imputados, que cuentan su importe
 * (RF-NUC-174). La llama también Gastos: editar o borrar un gasto imputado cambia esos totales.
 */
export function useInvalidateCostTargets(): () => Promise<void> {
  const { utils } = useApiContext();
  const queryClient = useQueryClient();
  return async () => {
    // El destino anterior puede ser de otro módulo: se caducan todos los demás.
    const modules = MODULE_IDS.flatMap((id) => (id === COST_PROVIDER.moduleId ? [] : ((utils[id] as { key(): QueryKey } | undefined) ?? [])));
    await Promise.all(modules.map((slice) => queryClient.invalidateQueries({ queryKey: slice.key() })));
  };
}

/** Lo que cambia al imputar un gasto o dejar de imputarlo: costes, gastos, actividad y lo leído de los módulos de destino. */
function useInvalidateAllocations(): () => Promise<void> {
  const queryClient = useQueryClient();
  const api = useCoreApi();
  const invalidateCosts = useInvalidateCosts();
  const invalidateProvider = useInvalidateCostProvider();
  const invalidateTargets = useInvalidateCostTargets();
  return async () => {
    await Promise.all([invalidateCosts(), invalidateProvider(), invalidateTargets(), queryClient.invalidateQueries({ queryKey: api.activity.key() })]);
  };
}

/** A qué se puede imputar un gasto (`contract.core.costs.targets`, RF-NUC-174). Solo lo que el miembro ve y donde puede registrar costes. */
export function useCostTargets(householdId: string, q: string, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  const text = q.trim();
  return useQuery(api.costs.targets.queryOptions({ input: { householdId, ...(text ? { q: text } : {}) }, enabled: options.enabled ?? true, placeholderData: keepPreviousData }));
}

/**
 * Registros del destino que podrían ser el mismo gasto (`contract.core.costs.similar`, RF-NUC-174),
 * para avisar antes de imputarlo. Si no se puede saber (también con un servidor anterior), ninguno:
 * el aviso nunca impide imputar.
 */
export function useFindSimilarCosts(householdId: string): (subject: EntityRef, expense: { amountCents: number; date: PlainDate }) => Promise<SimilarCost[]> {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return async ({ moduleId, entityType, entityId }, { amountCents, date }) => {
    if (!isModuleId(moduleId)) return [];
    const input = { householdId, subjectModule: moduleId, subjectType: entityType, subjectId: entityId, amountCents, date };
    try {
      return (await queryClient.fetchQuery({ ...api.costs.similar.queryOptions({ input }), retry: false })).items;
    } catch {
      return [];
    }
  };
}

/** «Imputar a» o cambiar a qué (`contract.core.costs.allocate`). Con `expectedSubject`, no pisa el cambio de otra persona. */
export function useAllocateExpense() {
  const api = useCoreApi();
  const invalidate = useInvalidateAllocations();
  // También al fallar: un 409 dice que lo que se ve está atrasado.
  return useMutation(api.costs.allocate.mutationOptions({ onSettled: invalidate }));
}

/** Deja de imputar un gasto, sin borrarlo (`contract.core.costs.deallocate`). */
export function useDeallocateExpense() {
  const api = useCoreApi();
  const invalidate = useInvalidateAllocations();
  return useMutation(api.costs.deallocate.mutationOptions({ onSettled: invalidate }));
}

/** ¿Ofrece el hogar llevar costes a Gastos al miembro actual? (`expenseOffer`). */
export function useExpenseOffer(householdId: string): "offered" | "settling" | "none" {
  return expenseOffer(useHousehold(householdId).data);
}

export interface CostFieldOptions {
  householdId: string;
  /** Hoy en la zona del hogar (`todayIn`): fecha por defecto de un coste nuevo. */
  today: PlainDate;
  /** Coste ya guardado de la entidad, si lo tiene. */
  cost?: Cost | null | undefined;
  /** Separador decimal del idioma con el que se rellena el importe (coma por defecto). */
  decimalSeparator?: string | undefined;
}

export interface CostFieldState {
  values: CostFieldValues;
  set(patch: Partial<CostFieldValues>): void;
  today: PlainDate;
  /** Moneda del coste o, si es nuevo, la del hogar; vacía mientras no se sabe. */
  currency: string;
  /** Miembros activos, con o sin cuenta, más el pagador guardado si ya salió. */
  payers: Member[];
  /** Se enseña la casilla «Añadir a Gastos». */
  offersExpense: boolean;
  /** En lugar de la casilla, la nota de que el hogar está saldando cuentas. */
  settling: boolean;
  /** El coste tiene un gasto ya liquidado: cambiarlo cambia un saldo saldado. */
  settled: boolean;
  /** Por qué el importe, la fecha y el pagador no se pueden cambiar (su gasto no lo admite), o `null`. */
  locked: "SETTLING" | "FORBIDDEN" | null;
  problems: CostFieldProblems;
  /** Lo que envía el formulario del módulo, o `null` si no es válido (o falta cargar el hogar). */
  output: CostFieldOutput | null;
}

/**
 * Lógica de `<CostField />` sin interfaz (RF-NUC-125). Guarda solo lo tecleado y lo superpone
 * a los valores iniciales: el hogar puede llegar después de abrirse el formulario.
 */
export function useCostField({ householdId, today, cost, decimalSeparator }: CostFieldOptions): CostFieldState {
  const household = useHousehold(householdId).data;
  const members = useMembers(householdId, { includeInactive: true }).data?.items ?? [];
  const [typed, setTyped] = useState<Partial<CostFieldValues>>({});
  const saved = cost ?? undefined;
  const values = { ...initialCostValues({ cost: saved, today, selfMemberId: household?.member.id ?? "", decimalSeparator }), ...typed };
  const linked = saved?.status === "LINKED";
  const offer = linked ? "none" : expenseOffer(household);
  const check = checkCostField(values, {
    today,
    offersExpense: offer === "offered",
    cost: saved,
    formerMemberIds: members.filter((member) => member.status !== "ACTIVE").map((member) => member.id),
  });
  return {
    values,
    set: (patch) => setTyped((current) => ({ ...current, ...patch })),
    today,
    currency: saved?.currency ?? household?.currency ?? "",
    payers: members.filter((member) => member.status === "ACTIVE" || member.id === saved?.paidByMemberId),
    offersExpense: offer === "offered",
    settling: offer === "settling",
    settled: linked && saved.link?.settled === true,
    locked: costFieldLock(household, saved),
    problems: check.problems,
    output: household ? check.output : null,
  };
}
