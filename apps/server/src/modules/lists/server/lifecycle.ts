import type { HouseholdContext } from "@/core/kernel";
import { createDefaultList } from "./lists.service";
import { releaseDeparted } from "./on-member-left";

/**
 * Prepara el módulo al activarlo o al crear un hogar que nace con él (RF-LIS-06), en la
 * transacción del núcleo. Idempotente. Son excluyentes: solo hay bajas que aplicar donde ya hay
 * listas, y la predeterminada solo se crea donde no hay ninguna.
 */
export async function prepareLists(ctx: HouseholdContext): Promise<void> {
  await releaseDeparted(ctx);
  await createDefaultList(ctx);
}
