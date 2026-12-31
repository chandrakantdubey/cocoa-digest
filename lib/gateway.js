import { readFileSync } from 'node:fs';
export const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const ROOT = process.env.GATEWAY_ROOT || 'http://sprite.internal/v1/gateway';
// Connector IDs are not secrets. The credentials stay in the Sprites gateway.
export const connected = (provider) => !!config.connectors?.[provider];
export const gw = (provider) => `${ROOT}/${provider}/${config.connectors[provider]}`;
