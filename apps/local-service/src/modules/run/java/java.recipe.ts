import * as path from 'node:path';

import { splitArguments } from '../arguments';
import type { RunContext, RunRecipe } from '../run-recipe';
import { buildJava, classpathOptions } from './java-build';
import type { JavaToolchains } from './jdks';
import { fileOfClass, findMainClasses } from './main-classes';

/** A main class: built with Maven, Gradle or javac, and run with the JDK the user chooses. */
export const javaRecipe = (toolchains: JavaToolchains): RunRecipe => ({
  type: {
    id: 'java',
    name: 'Java',
    extensions: ['.java'],
    fields: [
      { name: 'mainClass', label: 'Main class', kind: 'target', required: true, placeholder: 'com.example.Main' },
      { name: 'java', label: 'Java', kind: 'toolchain' },
      { name: 'vmOptions', label: 'VM options', kind: 'lines', placeholder: '-Xmx512m -Dspring.profiles.active=dev' },
      { name: 'buildOptions', label: 'Build options', kind: 'lines', placeholder: '-Pdev -s settings.xml', hint: 'For Maven or Gradle, or for javac in a project without them.' },
      { name: 'buildTool', label: 'Folder of Maven or Gradle', kind: 'folder', hint: 'Empty: the wrapper of the project (mvnw, gradlew), or else the one of this computer, also that of IntelliJ IDEA.' },
    ],
  },
  toolchains,

  targets: (root, file) => findMainClasses(root, file === undefined ? undefined : [file]),

  async run(context: RunContext) {
    const { root, settings, print } = context;
    const { mainClass } = settings;
    const java = await toolchains.choose(settings.java ?? '');
    if (!java.complete) throw new Error(`${java.home} has no compiler (it is a JRE). Choose a JDK in the run configuration.`);
    const vmOptions = splitArguments(settings.vmOptions ?? '');
    const major = Number(java.version.split('.')[0]);
    print(`\x1b[2m${java.name} ${java.version} · ${java.home}\x1b[0m`);
    const classpath = await buildJava({ context, jdk: java.home, major, mainClass, source: await fileOfClass(root, mainClass), options: splitArguments(settings.buildOptions ?? ''), tool: settings.buildTool?.trim() ?? '' });
    context.signal.throwIfAborted();
    context.started();
    print(`\x1b[2mRunning ${mainClass}\x1b[0m\n`);
    return context.exec({ file: path.join(java.home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'), args: [...vmOptions, ...classpathOptions(classpath, major, context.work), mainClass, ...context.args], cwd: context.cwd, env: context.env });
  },
});
