import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/**
 * Cambia el nombre, el avatar o el idioma de mi cuenta (`contract.core.me.update`). Lo que
 * el servidor compone con mi nombre o en mi idioma cambia con ello: se da por caducado todo
 * lo leído del núcleo.
 */
export function useUpdateMe() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.me.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.key() }) }));
}

/** Cambia mi contraseña (`contract.core.me.changePassword`): cierra el resto de mis sesiones. */
export function useChangePassword() {
  const api = useCoreApi();
  return useMutation(api.me.changePassword.mutationOptions());
}

/** Fija una contraseña nueva con un enlace de un solo uso (`contract.core.passwordReset.complete`). No abre sesión. */
export function useCompletePasswordReset() {
  const api = useCoreApi();
  return useMutation(api.passwordReset.complete.mutationOptions());
}
