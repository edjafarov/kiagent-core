import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { VLM_MAX_EDGE } from '../vision/downscale';

import type { ImageConverter } from './describe-worker';

const run = promisify(execFile);
const SIPS = '/usr/bin/sips';
const TIMEOUT_MS = 30_000;
const EXT: Record<string, string> = {
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/webp': '.webp',
  'image/tiff': '.tiff',
};

/** macOS only: the system tool turns HEIC, WebP and TIFF into a JPEG at the
 *  vision model's edge. Elsewhere there is no converter (`undefined`) and
 *  such an image keeps its recognised text without a description. */
export function sipsConverter(
  platform: string = process.platform,
): ImageConverter | undefined {
  if (platform !== 'darwin') return undefined;
  return async (bytes, mime) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kia-sips-'));
    try {
      const src = path.join(dir, `in${EXT[mime ?? ''] ?? ''}`);
      const out = path.join(dir, 'out.jpg');
      await fs.writeFile(src, bytes);
      await run(
        SIPS,
        ['-s', 'format', 'jpeg', '-Z', String(VLM_MAX_EDGE), src, '--out', out],
        { timeout: TIMEOUT_MS },
      );
      return {
        bytes: new Uint8Array(await fs.readFile(out)),
        mime: 'image/jpeg',
      };
    } catch {
      return null; // not an image sips can open
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}
