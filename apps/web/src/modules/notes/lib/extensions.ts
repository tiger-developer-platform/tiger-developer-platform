import { mergeAttributes, Node, type Extensions } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Highlight from '@tiptap/extension-highlight';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { CharacterCount, Placeholder } from '@tiptap/extensions';
import { ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { common, createLowlight } from 'lowlight';

import NoteImageView from '../components/NoteImageView';

const lowlight = createLowlight(common);
export const CODE_LANGUAGES = lowlight.listLanguages().sort();

/**
 * An image kept by the service. Only images of the notes are read from pasted
 * HTML: one on the web would tell its server when the page is opened.
 */
const NoteImage = Node.create({
  name: 'noteImage',
  group: 'block',
  draggable: true,
  addAttributes() {
    return {
      assetId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-asset-id'),
        renderHTML: ({ assetId }) => ({ 'data-asset-id': assetId as string }),
      },
      alt: { default: '' },
      /** Percent of the page's width; null: the image's own size. */
      width: {
        default: null,
        parseHTML: (element) => Number.parseInt(element.style.width, 10) || null,
        renderHTML: ({ width }) => (width ? { style: `width: ${Number(width)}%` } : {}),
      },
    };
  },
  parseHTML: () => [{ tag: 'img[data-asset-id]' }],
  renderHTML: ({ HTMLAttributes }) => ['img', mergeAttributes(HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(NoteImageView),
});

export const noteExtensions: Extensions = [
  StarterKit.configure({
    codeBlock: false,
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
  }),
  CodeBlockLowlight.configure({ lowlight, enableTabIndentation: true, tabSize: 2 }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: true } }),
  Highlight.configure({ multicolor: true }),
  TextStyle,
  Color,
  NoteImage,
  Placeholder.configure({ placeholder: 'Start writing. "# " makes a heading, "- " a list, "[ ] " a task and ``` a code block.' }),
  CharacterCount,
];
