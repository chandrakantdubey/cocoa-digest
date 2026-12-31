import { readFileSync } from 'node:fs';
import { buildDigest } from './lib/digest.js';
const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
console.log(await buildDigest(config));
