// Piezas nativas de los adjuntos: elegir una foto (`expo-image-picker`, cámara o galería),
// prepararla (`expo-image-manipulator`) y subirla con una tarea nativa (`expo-file-system`),
// que lee el fichero por su URI sin cargarlo en memoria y da el progreso.
import { Directory, File, Paths, UploadType } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { fitWithin, JPEG_QUALITY } from "./image-size";
import type { AttachmentImageFiles } from "./image-cache";
import { LocalFileMissingError, UploadNetworkError, type UploadFile, type UploadTransport } from "./upload";

export type PhotoSource = "camera" | "library";

export type PickResult =
  | { status: "picked"; file: UploadFile }
  | { status: "cancelled" }
  /** El usuario no dio permiso (cámara o fotos). */
  | { status: "denied" };

/**
 * Solo la cámara pide permiso. La galería es el selector del sistema (PHPicker en iOS, el
 * selector de fotos en Android): el usuario elige UNA foto y la aplicación solo recibe esa,
 * sin acceso a la fototeca, así que no se pide el permiso de fotos.
 */
async function allowed(source: PhotoSource): Promise<boolean> {
  if (source === "library") return true;
  const current = await ImagePicker.getCameraPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await ImagePicker.requestCameraPermissionsAsync()).granted;
}

/**
 * Hace o elige UNA foto y la deja lista para subir: lado mayor de 2560 px como mucho y JPEG
 * 0,85 (sin EXIF: el servidor la vuelve a recodificar y quita metadatos). El resultado queda
 * en la caché; la cola lo copia a su carpeta al encolarlo.
 * PENDIENTE (fase 4): la pantalla de cámara propia con `expo-camera` (linterna, guía de
 * encuadre) para los tickets; hoy la cámara es la del sistema.
 */
export async function pickPhoto(source: PhotoSource): Promise<PickResult> {
  if (!(await allowed(source))) return { status: "denied" };
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false, allowsMultipleSelection: false };
  const result = source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return { status: "cancelled" };

  const context = ImageManipulator.manipulate(asset.uri);
  const size = fitWithin(asset.width, asset.height);
  if (size) context.resize(size);
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
  // La foto original de la cámara (en la caché) ya no hace falta; la de la galería no se toca.
  if (source === "camera") deleteQuietly(asset.uri);
  return { status: "picked", file: { uri: saved.uri, mimeType: "image/jpeg", name: "foto.jpg" } };
}

/** Borra un fichero temporal sin fallar si ya no está. */
export function deleteQuietly(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Un temporal que no se puede borrar lo limpiará el sistema con la caché.
  }
}

/** Subida `multipart/form-data` con la tarea nativa de `expo-file-system`. */
export const nativeUploadTransport: UploadTransport = async (request) => {
  const file = new File(request.file.uri);
  if (!file.exists) throw new LocalFileMissingError();
  const task = file.createUploadTask(request.url, {
    httpMethod: "POST",
    uploadType: UploadType.MULTIPART,
    fieldName: "file",
    mimeType: request.file.mimeType,
    parameters: request.fields,
    headers: request.headers,
    // En primer plano: la promesa y el progreso solo existen mientras vive la aplicación.
    sessionType: "foreground",
    onProgress: ({ bytesSent, totalBytes }) => {
      if (totalBytes > 0) request.onProgress?.(Math.min(1, bytesSent / totalBytes));
    },
  });
  try {
    const result = await task.uploadAsync();
    return new Response(result.body, { status: result.status, headers: result.headers });
  } catch {
    // Sin respuesta (sin red, servidor caído, tarea cancelada): reintentable con la misma clave.
    throw new UploadNetworkError();
  } finally {
    task.release();
  }
};

/**
 * Imágenes de adjuntos ya abiertas, por servidor emparejado: `<caché>/attachment-images/<serverId>/`.
 * En la caché (el sistema puede vaciarla: se vuelven a pedir) y fuera de la carpeta de
 * pendientes. Se borran al desvincular o revocar (`deleteAttachmentImages`).
 */
export function attachmentImageStore(serverId: string): AttachmentImageFiles {
  const dir = imageFolder(serverId);
  return {
    find(name) {
      const file = new File(dir, name);
      return file.exists && file.size > 0 ? file.uri : null;
    },
    save(name, bytes) {
      dir.create({ intermediates: true, idempotent: true });
      const file = new File(dir, name);
      if (file.exists) file.delete();
      file.create();
      file.write(bytes);
      return file.uri;
    },
  };
}

function imageFolder(serverId: string): Directory {
  if (!/^[A-Za-z0-9_-]+$/.test(serverId)) throw new Error("Identificador de servidor no válido");
  return new Directory(Paths.cache, "attachment-images", serverId);
}

/** Borra las imágenes guardadas de un servidor (desvincular o revocación, RF-NUC-157). */
export function deleteAttachmentImages(serverId: string): void {
  const dir = imageFolder(serverId);
  if (dir.exists) dir.delete();
}
