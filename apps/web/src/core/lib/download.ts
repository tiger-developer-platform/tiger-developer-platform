/** Saves data as a file through the browser (the desktop app shows a save dialog). */
export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const downloadText = (fileName: string, text: string, type = 'application/json') => downloadBlob(fileName, new Blob([text], { type }));
