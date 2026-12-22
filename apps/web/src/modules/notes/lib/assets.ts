import { notesApi } from '../api';

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];
export const IMAGE_ACCEPT = TYPES.join(',');

export const imageFiles = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((file) => TYPES.includes(file.type));

const blobs = new Map<string, Promise<Blob>>();
const urls = new Map<string, Promise<string>>();

/** An image from the service (the address needs the session token, so an `<img>` cannot load it). */
export function assetBlob(id: string): Promise<Blob> {
  let blob = blobs.get(id);
  if (!blob) {
    blob = notesApi.asset(id);
    blobs.set(id, blob);
    blob.catch(() => blobs.delete(id));
  }
  return blob;
}

/** An address of the image for this window. */
export function assetUrl(id: string): Promise<string> {
  let url = urls.get(id);
  if (!url) {
    url = assetBlob(id).then((blob) => URL.createObjectURL(blob));
    urls.set(id, url);
    url.catch(() => urls.delete(id));
  }
  return url;
}

export const dataUri = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(blob);
  });

/** Stores an image and returns its id. */
export async function uploadImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error(`"${file.name}" is larger than 15 MB.`);
  const uri = await dataUri(file);
  const { id } = await notesApi.createAsset(file.type, uri.slice(uri.indexOf(',') + 1));
  return id;
}
