import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const directory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(directory, '.env'), override: true });

const elevenLabsApiKey = String(process.env.ELEVENLABS_API || '').trim();
process.env.ELEVENLABS_API = elevenLabsApiKey;
console.info(`[env] ELEVENLABS_API: ${elevenLabsApiKey && elevenLabsApiKey.toLowerCase() !== 'paused' ? 'Set' : 'Missing or paused'}`);
