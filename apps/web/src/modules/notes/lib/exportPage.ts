import type { Editor } from '@tiptap/react';

import { downloadText } from '../../../core/lib/download';
import { assetBlob, dataUri } from './assets';
import { fileName, toMarkdown, type DocNode } from './markdown';
import { pageTitle } from './tree';

/** The page's images as data URIs, so the exported file is complete ('' for one that is gone). */
async function embeddedImages(editor: Editor): Promise<Map<string, string>> {
  const ids = new Set<string>();
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'noteImage') ids.add(String(node.attrs.assetId));
  });
  const entries = await Promise.all(
    [...ids].map(async (id) => [id, await assetBlob(id).then(dataUri, () => '')] as const),
  );
  return new Map(entries);
}

export async function exportMarkdown(title: string, editor: Editor): Promise<void> {
  const images = await embeddedImages(editor);
  const name = pageTitle(title);
  downloadText(`${fileName(name)}.md`, toMarkdown(name, editor.getJSON() as DocNode, (id) => images.get(id) ?? ''), 'text/markdown');
}

const STYLE = `body{max-width:820px;margin:40px auto;padding:0 20px;font:16px/1.6 system-ui,sans-serif;color:#1f2937}
img{max-width:100%}pre{background:#f3f4f6;padding:12px 16px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,Consolas,monospace;font-size:.9em}
blockquote{margin:0;padding-left:16px;border-left:3px solid #d1d5db;color:#4b5563}table{border-collapse:collapse}td,th{border:1px solid #d1d5db;padding:6px 10px;text-align:left;vertical-align:top}
td>p,th>p,li>p{margin:0}ul[data-type=taskList]{list-style:none;padding-left:4px}ul[data-type=taskList]>li{display:flex;gap:8px}`;

export async function exportHtml(title: string, editor: Editor): Promise<void> {
  const images = await embeddedImages(editor);
  const name = pageTitle(title);
  const page = document.implementation.createHTMLDocument(name);
  page.head.insertAdjacentHTML('afterbegin', '<meta charset="utf-8">');
  page.head.append(Object.assign(page.createElement('style'), { textContent: STYLE }));
  page.body.append(Object.assign(page.createElement('h1'), { textContent: name }));
  page.body.insertAdjacentHTML('beforeend', editor.getHTML());
  for (const image of page.querySelectorAll<HTMLImageElement>('img[data-asset-id]')) {
    image.src = images.get(image.dataset.assetId ?? '') ?? '';
    image.removeAttribute('data-asset-id');
  }
  downloadText(`${fileName(name)}.html`, `<!DOCTYPE html>\n${page.documentElement.outerHTML}`, 'text/html');
}
