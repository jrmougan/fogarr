import { useInfiniteQuery, useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import type { Cost, Member } from "../contract/schemas";
import { COST_PROVIDER } from "../kernel/cost-policy";
import type { ModuleId } from "../kernel/entity-ref";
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
export function useCosts(householdId: string, subject: CostSubject, range: { from?: PlainDate | undefined; to?: PlainDate | undefined } = {}) {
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
