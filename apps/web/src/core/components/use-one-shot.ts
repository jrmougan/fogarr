import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { errorStatus, errorText } from "@/core/api";

interface Mutation<Input, Output> {
  mutateAsync(input: Input): Promise<Output>;
  reset(): void;
}

export type OneShotResult<Output> = { ok: true; data: Output } | { ok: false; error: unknown };

/**
 * Ejecuta una mutación que lleva o devuelve secretos (contraseñas, el secreto del segundo
 * factor, códigos de recuperación) y la borra de la caché de TanStack Query, que si no los
 * guardaría varios minutos. Lo que haga falta enseñar queda solo en el estado de quien llama.
 */
export function useOneShot() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);

  async function run<Input, Output>(mutation: Mutation<Input, Output>, input: Input): Promise<OneShotResult<Output>> {
    setPending(true);
    try {
      return { ok: true, data: await mutation.mutateAsync(input) };
    } catch (error) {
      return { ok: false, error };
    } finally {
      mutation.reset();
      const cache = queryClient.getMutationCache();
      for (const entry of cache.findAll({ predicate: ({ state }) => state.variables === input })) cache.remove(entry);
      setPending(false);
    }
  }

  return { pending, run };
}

/** Texto de un error de la gestión de la seguridad de la cuenta. */
export function useSecurityErrorText() {
  const t = useTranslations();
  return (error: unknown): string => (errorStatus(error) === 429 ? t("core.auth.tooManyAttempts") : (errorText(error) ?? t("core.server.unreachable")));
}
