import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';

import type { RunCommand, RunContext } from '../run-recipe';

const windows = process.platform === 'win32';
/** Longer commands do not start; Windows allows 32,767 characters, Linux four times that for one argument. */
const LONG = windows ? 24_000 : 100_000;

export interface JavaBuild {
  context: RunContext;
  /** Folder of the JDK. */
  jdk: string;
  major: number;
  mainClass: string;
  /** File of the main class in the project, with "/"; null when it is in a library. */
  source: string | null;
  /** Options of the user for Maven, Gradle or javac. */
  options: string[];
  /** Folder of Maven or Gradle, or its program; '' looks for one. */
  tool: string;
}

const firstFile = (...files: string[]) => files.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()) ?? null;
const read = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** The folders from the one of a file up to the project, the nearest first. */
function foldersAbove(root: string, source: string | null): string[] {
  const list: string[] = [];
  for (let folder = source ? path.posix.dirname(source) : '.'; ; folder = path.posix.dirname(folder)) {
    list.push(path.join(root, folder));
    if (folder === '.') return list;
  }
}

/** Compiles what is needed, and gives the classpath to run with. */
export async function buildJava(build: JavaBuild): Promise<string[]> {
  for (const folder of foldersAbove(build.context.root, build.source)) {
    if (fs.existsSync(path.join(folder, 'pom.xml'))) return buildWithMaven(build, folder);
    if (firstFile(...['build.gradle', 'build.gradle.kts'].map((name) => path.join(folder, name)))) return buildWithGradle(build, folder);
  }
  return buildWithJavac(build);
}

/** `src/test/java/…` belongs to "test". */
const sourceSetOf = (build: JavaBuild, module: string) => /^src\/([^/]+)\//.exec(path.relative(module, path.join(build.context.root, build.source ?? '')).replaceAll('\\', '/'))?.[1] ?? 'main';

async function buildWithMaven(build: JavaBuild, module: string): Promise<string[]> {
  const { context, options } = build;
  const top = reactorOf(context.root, module);
  const test = sourceSetOf(build, module) === 'test';
  const output = path.join(context.work, 'maven-classpath.txt');
  fs.rmSync(output, { force: true });
  const inside = path.relative(top, module).replaceAll('\\', '/');
  const args = ['-f', path.join(top, 'pom.xml'), ...(inside || /<modules>/.test(read(path.join(top, 'pom.xml'))) ? ['-pl', inside || '.', '-am'] : [])];
  // The last module is the one that is run, so its classpath is the one that stays in the file.
  args.push(...options, test ? 'test-compile' : 'compile', 'dependency:build-classpath', `-Dmdep.outputFile=${output}`, `-Dmdep.includeScope=${test ? 'test' : 'runtime'}`, '-DskipTests');
  await runBuild(build, 'Maven', findTool(build, 'mvn', 'mvnw', top), args, top);
  const target = path.join(module, 'target');
  return existing([...(test ? [path.join(target, 'test-classes')] : []), path.join(target, 'classes'), ...read(output).trim().split(path.delimiter)]);
}

/** The uppermost pom.xml that lists the module, directly or through others. */
function reactorOf(root: string, module: string): string {
  let top = module;
  for (let folder = module; folder !== root && folder !== path.dirname(folder); ) {
    folder = path.dirname(folder);
    const pom = read(path.join(folder, 'pom.xml'));
    const modules = [...pom.matchAll(/<(?:module|subproject)>\s*([^<]+?)\s*<\//g)].map((match) => path.resolve(folder, match[1].replace(/[\\/]pom\.xml$/, '')));
    if (modules.includes(top)) top = folder;
  }
  return top;
}

/** Adds a task to the module that is run; nothing in the project is changed. */
const GRADLE_SCRIPT = `allprojects { p ->
  if (p.projectDir.canonicalPath == System.getProperty('tiger.module')) {
    p.plugins.withId('java') {
      p.tasks.register('tigerRunClasspath') { task ->
        def set = p.extensions.getByName('sourceSets').getByName(System.getProperty('tiger.sourceSet'))
        def classpath = set.runtimeClasspath
        def output = new File(System.getProperty('tiger.output'))
        task.dependsOn(classpath)
        task.doLast { output.setText(classpath.files.join(File.pathSeparator), 'UTF-8') }
      }
    }
  }
}
`;

async function buildWithGradle(build: JavaBuild, module: string): Promise<string[]> {
  const { context, options } = build;
  const script = path.join(context.work, 'classpath.init.gradle');
  const output = path.join(context.work, 'gradle-classpath.txt');
  fs.writeFileSync(script, GRADLE_SCRIPT);
  fs.rmSync(output, { force: true });
  // The wrapper is at the top of the build.
  let top = module;
  while (top !== context.root && !firstFile(path.join(top, 'settings.gradle'), path.join(top, 'settings.gradle.kts'))) top = path.dirname(top);
  const properties = { 'tiger.module': fs.realpathSync.native(module), 'tiger.sourceSet': sourceSetOf(build, module), 'tiger.output': output, 'org.gradle.configuration-cache': 'false' };
  const args = ['-p', module, '--init-script', script, ...Object.entries(properties).map(([name, value]) => `-D${name}=${value}`), ...options, 'tigerRunClasspath'];
  await runBuild(build, 'Gradle', findTool(build, 'gradle', 'gradlew', top), args, module);
  if (!fs.existsSync(output)) throw new Error('Gradle gave no classpath for this module. Does it use the "java" plugin?');
  return existing(read(output).trim().split(path.delimiter));
}

/** A project without a build tool: compiles the folder the class is in, with the libraries of the project. */
async function buildWithJavac({ context, jdk, source, mainClass, options }: JavaBuild): Promise<string[]> {
  const { root, work } = context;
  const jars = ['lib', 'libs'].flatMap((folder) => jarsIn(path.join(root, folder)));
  if (!source) {
    if (!jars.length) throw new Error(`The class ${mainClass} was not found in the project.`);
    return jars;
  }
  // com.example.Main in src/com/example/Main.java: its packages begin in "src".
  const packages = mainClass.split('.').slice(0, -1).join('/');
  const folder = path.posix.dirname(source);
  const start = packages && (folder === packages || folder.endsWith(`/${packages}`)) ? folder.slice(0, folder.length - packages.length).replace(/\/$/, '') : folder === '.' ? '' : folder;
  const files = sourcesIn(path.join(root, start), start);
  const classes = path.join(work, 'classes');
  fs.rmSync(classes, { recursive: true, force: true });
  fs.mkdirSync(classes, { recursive: true });
  let args = files;
  if (files.join(' ').length > LONG) {
    const list = path.join(work, 'sources.txt');
    fs.writeFileSync(list, files.map(quoted).join('\n'));
    args = [`@${list}`];
  }
  context.print(`\x1b[2mCompiling ${files.length} ${files.length === 1 ? 'file' : 'files'}…\x1b[0m`);
  const classpath = jars.length ? ['-cp', jars.join(path.delimiter)] : [];
  const code = await context.exec({ file: path.join(jdk, 'bin', windows ? 'javac.exe' : 'javac'), args: ['-d', classes, '-encoding', 'UTF-8', ...classpath, ...options, ...args], cwd: root });
  if (code !== 0) throw new Error('The program was not run, as it could not be compiled.');
  // Files such as properties are beside the classes, or where Maven would have them.
  return existing([classes, path.join(root, start), ...(start.endsWith('src/main/java') ? [path.join(root, start, '..', 'resources')] : []), ...jars]);
}

async function runBuild({ context, jdk }: JavaBuild, name: string, tool: string, args: string[], cwd: string): Promise<void> {
  context.print(`\x1b[2mBuilding with ${name}…\x1b[0m`);
  const code = await context.exec({ ...scriptCommand(tool, args), cwd, env: { JAVA_HOME: jdk } });
  if (code !== 0) throw new Error(`The program was not run, as the build failed (${name} ended with code ${code}).`);
  context.print('');
}

/** A shell script or batch file. They may lack the right to be run, as Git on Windows does not keep it. */
function scriptCommand(file: string, args: string[]): Pick<RunCommand, 'file' | 'args'> {
  if (!windows) return { file: '/bin/sh', args: [file, ...args] };
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
  const text = [file, ...args].map((part) => `"${part.replaceAll('"', '""')}"`).join(' ');
  return { file: process.env.ComSpec ?? 'cmd.exe', args: `/d /s /c "${text}"` };
}

/** The tool the user has chosen, the wrapper of the project, or one of this computer. */
function findTool({ tool, context }: JavaBuild, name: 'mvn' | 'gradle', wrapper: string, top: string): string {
  const files = windows ? [`${name}.cmd`, `${name}.bat`] : [name];
  const label = name === 'mvn' ? 'Maven' : 'Gradle';
  if (tool) {
    const chosen = path.resolve(context.root, tool.replace(/^~(?=$|[\\/])/, homedir()));
    const found = firstFile(chosen, ...['bin', ''].flatMap((folder) => files.map((file) => path.join(chosen, folder, file))));
    if (!found) throw new Error(`${label} was not found in ${chosen}. Change it in the run configuration.`);
    return found;
  }
  for (const folder of new Set([top, context.root])) {
    const found = firstFile(...(windows ? [`${wrapper}.cmd`, `${wrapper}.bat`] : [wrapper]).map((file) => path.join(folder, file)));
    if (found) return found;
  }
  const { env } = process;
  const homes = name === 'mvn' ? [env.MAVEN_HOME, env.M2_HOME] : [env.GRADLE_HOME];
  const folders = [
    ...homes.flatMap((home) => (home ? [path.join(home, 'bin')] : [])),
    ...(env.PATH ?? env.Path ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder)),
    // An app that is not started from a terminal does not have these in its PATH.
    ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/opt/local/bin']),
    path.join(homedir(), '.sdkman/candidates', name === 'mvn' ? 'maven' : 'gradle', 'current/bin'),
    ...(name === 'mvn' ? ideaFolders().map((folder) => path.join(folder, 'plugins/maven/lib/maven3/bin')) : []),
  ];
  const found = firstFile(...folders.flatMap((folder) => files.map((file) => path.join(folder, file))));
  if (!found) throw new Error(`${label} was not found on this computer, and the project has no ${wrapper}. Give its folder in the run configuration.`);
  return found;
}

/** IntelliJ IDEA brings a Maven with it. */
function ideaFolders(): string[] {
  const within = (folder: string, inside = '') => {
    try {
      return fs.readdirSync(folder).filter((name) => /idea/i.test(name)).map((name) => path.join(folder, name, inside));
    } catch {
      return [];
    }
  };
  if (process.platform === 'darwin') return [...within('/Applications', 'Contents'), ...within(path.join(homedir(), 'Applications'), 'Contents')];
  if (windows) return [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'JetBrains'), path.join(process.env.LOCALAPPDATA ?? homedir(), 'Programs')].flatMap((folder) => within(folder));
  return [...within('/opt'), ...within(path.join(homedir(), '.local/share/JetBrains/Toolbox/apps'))];
}

const existing = (list: string[]) => [...new Set(list)].filter((file) => file && fs.existsSync(file));

function jarsIn(folder: string, depth = 0): string[] {
  const entries = fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : [];
  return entries.flatMap((entry) => (entry.isDirectory() ? (depth < 2 ? jarsIn(path.join(folder, entry.name), depth + 1) : []) : entry.name.endsWith('.jar') ? [path.join(folder, entry.name)] : [])).sort();
}

/** Java files below a folder, by their names in the project. */
function sourcesIn(folder: string, name: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const inside = name ? `${name}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return entry.name.startsWith('.') || ['node_modules', 'target', 'build', 'out', 'bin'].includes(entry.name) ? [] : sourcesIn(path.join(folder, entry.name), inside);
    return entry.name.endsWith('.java') && entry.name !== 'module-info.java' ? [inside] : [];
  });
}

const quoted = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/** The options for a classpath, in a file when it is too long for a command. */
export function classpathOptions(classpath: string[], major: number, work: string): string[] {
  const text = classpath.join(path.delimiter);
  if (text.length <= LONG) return ['-cp', text];
  if (major < 9) throw new Error('The classpath is too long for Java 8 on this system. Use a newer Java, or a shorter path for the project.');
  const file = path.join(work, 'classpath.args');
  fs.writeFileSync(file, `-cp\n${quoted(text)}\n`);
  return [`@${file}`];
}
