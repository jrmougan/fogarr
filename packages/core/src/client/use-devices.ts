import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/**
 * Mis dispositivos emparejados (`contract.core.devices.list`). `refetchInterval` permite a
 * la pantalla que enseña un código QR ver aparecer el dispositivo recién vinculado.
 */
export function useDevices(options: { refetchInterval?: number | false } = {}) {
  const api = useCoreApi();
  return useQuery(api.devices.list.queryOptions({ input: {}, refetchInterval: options.refetchInterval ?? false, staleTime: 0 }));
}

/**
 * Crea un código de emparejamiento de un solo uso (`contract.core.devices.createPairing`).
 * Solo con sesión web: sin entrada para el código QR; con el reto PKCE para `/pair`.
 */
export function useCreatePairing() {
  const api = useCoreApi();
  return useMutation(api.devices.createPairing.mutationOptions());
}

/** Desvincula uno de mis dispositivos (`contract.core.devices.remove`). */
export function useRemoveDevice() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.devices.remove.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.devices.key() }) }));
}

/**
 * Pide un aviso push de prueba a uno de mis dispositivos con avisos activados
 * (`contract.core.devices.testPush`, revisión 18). Se envía en segundo plano: `queued`.
 */
export function useTestPush() {
  const api = useCoreApi();
  return useMutation(api.devices.testPush.mutationOptions());
}
