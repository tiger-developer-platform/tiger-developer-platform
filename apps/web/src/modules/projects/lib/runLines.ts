/** Lines that begin a program, by the end of the file's name. The service knows exactly; this is for the button beside them. */
const PROGRAMS: Record<string, RegExp> = {
  java: /^\s*(?!.*\bprivate\b)(?:(?:public|protected|static|final|synchronized)\s+)*void\s+main\s*\(\s*(?:(?:final\s+)?String\b.*)?\)?/,
};

export const startsPrograms = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase() in PROGRAMS;
export const startsProgram = (path: string, line: string) => PROGRAMS[path.slice(path.lastIndexOf('.') + 1).toLowerCase()]?.test(line) ?? false;
