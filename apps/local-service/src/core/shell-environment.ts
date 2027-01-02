/** The environment for the user's own commands: without the variables of the app itself, which hold its session token. */
export const commandEnvironment = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(source).filter(([name]) => !/^(TIGER_|ELECTRON_|LOCAL_SERVICE_|NODE_OPTIONS$|NODE_ENV$)/i.test(name)));
