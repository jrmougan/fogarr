/**
 * Ruta del CSV de un vehículo (`vehicles.exports.download`, RF-VEH-43), relativa a la base de la API
 * (`/api/v1`). Es una descarga: la web la abre como enlace y el servidor decide.
 */
export const vehicleCsvPath = (householdId: string, vehicleId: string, kind: "refuels" | "costs"): string =>
  `/households/${encodeURIComponent(householdId)}/vehicles/vehicles/${encodeURIComponent(vehicleId)}/export.csv?kind=${kind}`;
