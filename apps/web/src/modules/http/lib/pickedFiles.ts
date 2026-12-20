/**
 * Files chosen for multipart fields in the browser, by row id. The browser
 * gives no file paths, so these live only until the page is reloaded; the
 * desktop app stores the path instead and the service reads the file.
 */
export const pickedFiles = new Map<string, File>();

/** File content as base64 (without the data: prefix). */
export async function fileBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
