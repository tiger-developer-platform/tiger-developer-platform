import { RangeSet, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, gutter, GutterMarker } from '@codemirror/view';

import { startsProgram, startsPrograms } from './runLines';

const SVG = 'http://www.w3.org/2000/svg';

class RunMarker extends GutterMarker {
  toDOM() {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = 'Run';
    button.setAttribute('aria-label', 'Run');
    const icon = document.createElementNS(SVG, 'svg');
    icon.setAttribute('viewBox', '0 0 10 10');
    const shape = document.createElementNS(SVG, 'path');
    shape.setAttribute('d', 'M2 1l7 4-7 4z');
    icon.append(shape);
    button.append(icon);
    return button;
  }
}
const marker = new RunMarker();

/** A button beside the lines that start a program. */
export function runGutter(path: string, onRun: (line: number) => void): Extension {
  if (!startsPrograms(path)) return [];
  const find = ({ doc }: EditorState) => {
    const found = [];
    for (let number = 1; number <= doc.lines; number++) {
      const line = doc.line(number);
      if (startsProgram(path, line.text)) found.push(marker.range(line.from));
    }
    return RangeSet.of(found);
  };
  const markers = StateField.define({ create: find, update: (value, change) => (change.docChanged ? find(change.state) : value) });
  return [
    markers,
    gutter({
      class: 'cm-run-gutter',
      markers: (view) => view.state.field(markers),
      domEventHandlers: {
        click: (view, block, event) => {
          if (!(event.target as Element).closest('button')) return false;
          onRun(view.state.doc.lineAt(block.from).number);
          return true;
        },
      },
    }),
    EditorView.baseTheme({
      '.cm-run-gutter': { width: '16px' },
      '.cm-run-gutter button': { display: 'flex', alignItems: 'center', justifyContent: 'center', width: '16px', height: '100%', border: 'none', padding: '0', background: 'transparent', cursor: 'pointer' },
      '.cm-run-gutter svg': { width: '9px', height: '9px', fill: '#34d399' },
      '.cm-run-gutter button:hover svg': { fill: '#10b981', transform: 'scale(1.2)' },
    }),
  ];
}
