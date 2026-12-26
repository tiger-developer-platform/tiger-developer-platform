/* Data files of test scenarios, as chosen in the app (read by the engine's scenario-data). */

export { parseDataFile } from '@tiger-developer-platform/http-engine/scenario-data';

export const MAX_DATA_FILE_BYTES = 2 * 1024 * 1024;
export const DATA_FILE_ACCEPT = '.csv,.tsv,.txt,.json,text/csv,application/json';
