import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import type { Extension } from '@codemirror/state';

export interface FileLanguage {
  label: string;
  /** Color of the file's icon. */
  color: string;
  /** Loaded when the first file of it is opened. */
  load?: () => Promise<Extension>;
}

const stream = (parser: StreamParser<unknown>) => new LanguageSupport(StreamLanguage.define(parser));
const script = (options: { jsx?: boolean; typescript?: boolean }) => async () => (await import('@codemirror/lang-javascript')).javascript(options);
const shell = async () => stream((await import('@codemirror/legacy-modes/mode/shell')).shell);
const clike = async () => import('@codemirror/legacy-modes/mode/clike');

const BLUE = 'text-sky-400';
const YELLOW = 'text-amber-400';
const ORANGE = 'text-orange-400';
const GREEN = 'text-emerald-400';
const PURPLE = 'text-violet-400';
const RED = 'text-red-400';
const GRAY = 'text-(--c-858d9b)';

const PLAIN: FileLanguage = { label: 'Plain Text', color: GRAY };
const languages = {
  typescript: { label: 'TypeScript', color: BLUE, load: script({ typescript: true }) },
  tsx: { label: 'TypeScript JSX', color: BLUE, load: script({ typescript: true, jsx: true }) },
  javascript: { label: 'JavaScript', color: YELLOW, load: script({ jsx: true }) },
  json: { label: 'JSON', color: YELLOW, load: async () => (await import('@codemirror/lang-json')).json() },
  // As JavaScript, which has comments.
  jsonc: { label: 'JSON with Comments', color: YELLOW, load: script({}) },
  html: { label: 'HTML', color: ORANGE, load: async () => (await import('@codemirror/lang-html')).html() },
  vue: { label: 'Vue', color: GREEN, load: async () => (await import('@codemirror/lang-vue')).vue() },
  css: { label: 'CSS', color: BLUE, load: async () => (await import('@codemirror/lang-css')).css() },
  scss: { label: 'SCSS', color: PURPLE, load: async () => (await import('@codemirror/lang-sass')).sass() },
  sass: { label: 'Sass', color: PURPLE, load: async () => (await import('@codemirror/lang-sass')).sass({ indented: true }) },
  less: { label: 'Less', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/css')).less) },
  markdown: { label: 'Markdown', color: BLUE, load: async () => (await import('@codemirror/lang-markdown')).markdown() },
  yaml: { label: 'YAML', color: RED, load: async () => (await import('@codemirror/lang-yaml')).yaml() },
  xml: { label: 'XML', color: ORANGE, load: async () => (await import('@codemirror/lang-xml')).xml() },
  java: { label: 'Java', color: RED, load: async () => (await import('@codemirror/lang-java')).java() },
  kotlin: { label: 'Kotlin', color: PURPLE, load: async () => stream((await clike()).kotlin) },
  scala: { label: 'Scala', color: RED, load: async () => stream((await clike()).scala) },
  csharp: { label: 'C#', color: PURPLE, load: async () => stream((await clike()).csharp) },
  dart: { label: 'Dart', color: BLUE, load: async () => stream((await clike()).dart) },
  objectivec: { label: 'Objective-C', color: BLUE, load: async () => stream((await clike()).objectiveC) },
  cpp: { label: 'C / C++', color: BLUE, load: async () => (await import('@codemirror/lang-cpp')).cpp() },
  groovy: { label: 'Groovy', color: GREEN, load: async () => stream((await import('@codemirror/legacy-modes/mode/groovy')).groovy) },
  python: { label: 'Python', color: YELLOW, load: async () => (await import('@codemirror/lang-python')).python() },
  go: { label: 'Go', color: BLUE, load: async () => (await import('@codemirror/lang-go')).go() },
  rust: { label: 'Rust', color: ORANGE, load: async () => (await import('@codemirror/lang-rust')).rust() },
  php: { label: 'PHP', color: PURPLE, load: async () => (await import('@codemirror/lang-php')).php() },
  ruby: { label: 'Ruby', color: RED, load: async () => stream((await import('@codemirror/legacy-modes/mode/ruby')).ruby) },
  swift: { label: 'Swift', color: ORANGE, load: async () => stream((await import('@codemirror/legacy-modes/mode/swift')).swift) },
  lua: { label: 'Lua', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/lua')).lua) },
  perl: { label: 'Perl', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/perl')).perl) },
  r: { label: 'R', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/r')).r) },
  sql: { label: 'SQL', color: PURPLE, load: async () => (await import('@codemirror/lang-sql')).sql() },
  shell: { label: 'Shell Script', color: GREEN, load: shell },
  powershell: { label: 'PowerShell', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/powershell')).powerShell) },
  batch: { label: 'Batch', color: GREEN },
  docker: { label: 'Dockerfile', color: BLUE, load: async () => stream((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile) },
  toml: { label: 'TOML', color: ORANGE, load: async () => stream((await import('@codemirror/legacy-modes/mode/toml')).toml) },
  properties: { label: 'Properties', color: GRAY, load: async () => stream((await import('@codemirror/legacy-modes/mode/properties')).properties) },
  nginx: { label: 'Nginx', color: GREEN, load: async () => stream((await import('@codemirror/legacy-modes/mode/nginx')).nginx) },
  protobuf: { label: 'Protocol Buffers', color: GREEN, load: async () => stream((await import('@codemirror/legacy-modes/mode/protobuf')).protobuf) },
  diff: { label: 'Diff', color: GREEN, load: async () => stream((await import('@codemirror/legacy-modes/mode/diff')).diff) },
  ignore: { label: 'Ignore', color: GRAY, load: shell },
  image: { label: 'Image', color: PURPLE },
} satisfies Record<string, FileLanguage>;
type LanguageId = keyof typeof languages;

const byExtension = new Map<string, LanguageId>();
const extensions: Partial<Record<LanguageId, string>> = {
  typescript: 'ts mts cts', tsx: 'tsx', javascript: 'js mjs cjs jsx', json: 'json webmanifest map', jsonc: 'jsonc json5', html: 'html htm hbs ejs', vue: 'vue', css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  markdown: 'md markdown mdx', yaml: 'yaml yml', xml: 'xml svg xsd xsl xslt wsdl pom plist csproj fsproj vbproj props targets config resx xaml jrxml', java: 'java', kotlin: 'kt kts', scala: 'scala', csharp: 'cs', dart: 'dart', objectivec: 'm mm',
  cpp: 'c h cpp cc cxx hpp hh ino', groovy: 'groovy gradle', python: 'py pyi pyw', go: 'go', rust: 'rs', php: 'php phtml', ruby: 'rb rake gemspec', swift: 'swift', lua: 'lua', perl: 'pl pm', r: 'r', sql: 'sql ddl', shell: 'sh bash zsh fish',
  powershell: 'ps1 psm1 psd1', batch: 'bat cmd', docker: 'dockerfile', toml: 'toml', properties: 'properties ini env cfg conf editorconfig', protobuf: 'proto', diff: 'diff patch', image: 'png jpg jpeg gif webp bmp ico avif',
};
for (const [id, list] of Object.entries(extensions)) for (const extension of list.split(' ')) byExtension.set(extension, id as LanguageId);

const byName: Array<[RegExp, LanguageId]> = [
  [/^(dockerfile|containerfile)(\..+)?$/i, 'docker'],
  [/^(tsconfig|jsconfig)(\..+)?\.json$|^\.(babelrc|eslintrc|swcrc)(\.json)?$|^(settings|launch|extensions|tasks)\.json$/, 'jsonc'],
  [/^\.env(\..+)?$/, 'properties'],
  [/^\.(npmrc|yarnrc|editorconfig|gitconfig|gitattributes)$/, 'properties'],
  [/^\.(git|docker|eslint|prettier|npm)ignore$/, 'ignore'],
  [/^\.prettierrc$/, 'yaml'],
  [/^\.(bashrc|bash_profile|zshrc|profile)$|^gradlew$|^mvnw$/, 'shell'],
  [/^jenkinsfile$/i, 'groovy'],
  [/^(gemfile|rakefile)$/i, 'ruby'],
  [/^nginx.*\.conf$/, 'nginx'],
  [/^(pipfile|cargo\.lock|poetry\.lock)$/i, 'toml'],
];

/** The language of a file, by its name. */
export function languageOf(path: string): FileLanguage {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const id = byName.find(([pattern]) => pattern.test(name))?.[1] ?? byExtension.get(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
  return id && (name.includes('.') || byName.some(([pattern]) => pattern.test(name))) ? languages[id] : PLAIN;
}

const IMAGE_TYPES: Record<string, string> = { jpg: 'jpeg', ico: 'x-icon' };
/** The media type of an image that can be shown; SVG is opened as text. */
export function imageType(path: string): string | null {
  if (languageOf(path) !== languages.image) return null;
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return `image/${IMAGE_TYPES[extension] ?? extension}`;
}
