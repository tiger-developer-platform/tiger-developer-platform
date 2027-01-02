import { existsSync } from 'node:fs';
import * as path from 'node:path';

/**
 * The Java program to run: TIGER_JAVA_HOME (the JRE bundled with the packaged
 * app), then `jre/` in the service's java folder (the same one, unpacked by
 * build:java in development), and only then JAVA_HOME and `java` on PATH.
 */
export function locateJava(env: NodeJS.ProcessEnv = process.env): string {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const bundledJre = path.join(javaDirectory(env), 'jre');
  const javaHome = env.TIGER_JAVA_HOME || (existsSync(path.join(bundledJre, 'bin', exe)) ? bundledJre : undefined) || env.JAVA_HOME;
  return javaHome ? path.join(javaHome, 'bin', exe) : exe;
}

/** TIGER_JAVA_DIR (packaged app), otherwise `java/` in the service folder (development). */
export const javaDirectory = (env: NodeJS.ProcessEnv = process.env): string => (env.TIGER_JAVA_DIR ? path.resolve(env.TIGER_JAVA_DIR) : path.resolve(process.cwd(), 'java'));
