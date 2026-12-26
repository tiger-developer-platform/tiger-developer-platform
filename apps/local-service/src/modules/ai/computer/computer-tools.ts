import * as os from 'node:os';

import type { AiChatTool, AiToolResult } from '../ai-client';
import { RESULT_LIMIT } from '../mcp/mcp-tools';
import { runCommand, shellName } from './run-command';
import { WorkFolder } from './work-folder';

/** Name the calls are shown under. */
export const COMPUTER = 'This computer';

const COMMAND_TIMEOUT_S = 10 * 60;
const MAX_TIMEOUT_S = 60 * 60;

type Input = Record<string, unknown>;

/** What the user should know before allowing a call. */
interface Prepared {
  note: string;
  /** Reads only, and nothing hidden: can be allowed for the rest of the chat. */
  harmless: boolean;
}

export interface ComputerTool extends AiChatTool {
  tool: string;
  /** Fails when the call cannot be made; the user is not asked then. */
  prepare: (input: Input) => Promise<Prepared>;
  run: (input: Input, signal: AbortSignal, onOutput: (output: string) => void) => Promise<AiToolResult>;
}

const schema = (properties: Record<string, [type: string, description: string]>, optional: string[] = []) => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(properties).map(([name, [type, description]]) => [name, { type, description }])),
  required: Object.keys(properties).filter((name) => !optional.includes(name)),
  additionalProperties: false,
});

function text(input: Input, name: string): string {
  const value = input[name];
  if (typeof value !== 'string') throw new Error(`"${name}" must be a text.`);
  return value;
}

/** Tools that work on the user's computer: any command, and the files of one folder. */
export async function computerTools(chosen: string): Promise<{ folder: string; tools: ComputerTool[] }> {
  const folder = await WorkFolder.open(chosen);
  const done = async (work: Promise<string>): Promise<AiToolResult> => ({ text: await work, failed: false });
  const path: [string, string] = ['string', 'Relative to the folder of the chat'];
  const file = async (input: Input) => {
    const name = text(input, 'path');
    const real = await folder.resolve(name);
    return { real, existing: await folder.stat(real, name) };
  };

  const tools: Array<Omit<ComputerTool, 'name'>> = [
    {
      tool: 'run_command',
      description: `Runs a command in ${shellName()} in the folder of the chat and returns its output. Each call starts anew: the folder and variables of an earlier call are not kept. It cannot answer questions of a program, so use options such as --yes.`,
      schema: schema({ command: ['string', 'The command'], timeout_seconds: ['integer', `After this time it is ended (default ${COMMAND_TIMEOUT_S}, at most ${MAX_TIMEOUT_S})`] }, ['timeout_seconds']),
      prepare: (input) => {
        if (!text(input, 'command').trim()) throw new Error('The command is empty.');
        return Promise.resolve({ note: `Runs in ${folder.root} with your rights. It can change anything you can, also outside of this folder.`, harmless: false });
      },
      run: async (input, signal, onOutput) => {
        const seconds = typeof input.timeout_seconds === 'number' ? Math.min(Math.max(1, input.timeout_seconds), MAX_TIMEOUT_S) : COMMAND_TIMEOUT_S;
        const { output, code, end } = await runCommand(text(input, 'command'), folder.root, { signal, timeoutMs: seconds * 1000, onOutput });
        const result = { stopped: 'Stopped by the user', timeout: `Ended after ${seconds} seconds`, exit: code === null ? 'Ended by a signal' : `Exit code ${code}` }[end];
        return { text: `${output.trimEnd()}\n\n[${result}]`.trimStart(), failed: end !== 'exit' || code !== 0 };
      },
    },
    {
      tool: 'list_folder',
      description: 'Lists the files and folders in a folder.',
      schema: schema({ path: ['string', 'Relative to the folder of the chat; "." for itself'] }),
      prepare: async (input) => {
        const real = await folder.resolve(text(input, 'path'));
        return { note: `Lists ${real}`, harmless: !folder.hidden(real) };
      },
      run: (input) => done(folder.list(text(input, 'path'))),
    },
    {
      tool: 'read_file',
      description: 'Reads a text file. Long files are cut; from_line continues.',
      schema: schema({ path, from_line: ['integer', 'First line to read, from 1'] }, ['from_line']),
      prepare: async (input) => {
        const { real } = await file(input);
        return { note: `Reads ${real}`, harmless: !folder.hidden(real) };
      },
      run: async (input) => {
        const from = typeof input.from_line === 'number' ? Math.max(1, Math.floor(input.from_line)) : 1;
        const lines = (await folder.read(text(input, 'path'))).split('\n').slice(from - 1);
        const all = lines.join('\n');
        if (all.length <= RESULT_LIMIT) return { text: all, failed: false };
        const shown = all.slice(0, RESULT_LIMIT);
        return { text: `${shown}\n\n[Cut in line ${from + shown.split('\n').length - 1} of ${from + lines.length - 1}]`, failed: false };
      },
    },
    {
      tool: 'write_file',
      description: 'Creates a text file, or replaces all of it. Folders on the way are created. Use edit_file to change a part of a file.',
      schema: schema({ path, content: ['string', 'All of the new content'] }),
      prepare: async (input) => {
        text(input, 'content');
        const { real, existing } = await file(input);
        return { note: existing ? `Replaces all of ${real}, which has ${existing.size} bytes now` : `Creates ${real}`, harmless: false };
      },
      run: (input) => done(folder.write(text(input, 'path'), text(input, 'content'))),
    },
    {
      tool: 'edit_file',
      description: 'Replaces a text in a file with another one. The text must be in the file exactly once.',
      schema: schema({ path, old_text: ['string', 'The text to replace, exactly as in the file'], new_text: ['string', 'The new text'] }),
      prepare: async (input) => {
        text(input, 'old_text');
        text(input, 'new_text');
        return { note: `Changes ${(await file(input)).real}`, harmless: false };
      },
      run: (input) => done(folder.edit(text(input, 'path'), text(input, 'old_text'), text(input, 'new_text'))),
    },
    {
      tool: 'create_folder',
      description: 'Creates a folder, with the folders on the way.',
      schema: schema({ path }),
      prepare: async (input) => ({ note: `Creates ${await folder.resolve(text(input, 'path'))}`, harmless: false }),
      run: (input) => done(folder.create(text(input, 'path'))),
    },
  ];
  // The prefix keeps them apart from tools of Copilot's own runtime.
  return { folder: folder.root, tools: tools.map((tool) => ({ ...tool, name: `computer__${tool.tool}` })) };
}

/** What the model has to know about the computer. */
export const computerFacts = (folder: string) =>
  `${{ darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string] ?? process.platform} ${os.release()} (${process.arch}), shell: ${shellName()}, folder of this chat: ${folder}`;
