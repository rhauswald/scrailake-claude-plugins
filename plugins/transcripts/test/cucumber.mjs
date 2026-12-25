// Runs the plugin's feature files from any working directory:
//   npx cucumber-js --config plugins/transcripts/test/cucumber.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default {
  paths: [path.join(here, '*.feature')],
  import: [path.join(here, 'steps', '*.mjs')],
};
