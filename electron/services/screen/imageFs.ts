// electron/services/screen/imageFs.ts
//
// `fs`, except that the handful of calls the vision adapters use to read a
// screenshot consult the in-memory store first (see volatileImages.ts). Every
// other `fs` member, and every path that is not a stored frame, goes straight
// to the real module, so swapping `import fs from 'fs'` for this in a file
// changes nothing but where captured frames are read from.
//
// A Proxy (not a copy of the module) so that a test which replaces a method on
// the real `fs` after this loads is still honoured.

import realFs from 'node:fs';
import { readVolatileImage, isVolatileImage, statImageSync } from './volatileImages';

const isPath = (p: unknown): p is string => typeof p === 'string';

const promisesOverrides = {
  async readFile(p: unknown, opts?: unknown): Promise<unknown> {
    const mem = isPath(p) ? readVolatileImage(p) : null;
    if (!mem) return (realFs.promises.readFile as (...a: unknown[]) => Promise<unknown>)(p, opts);
    const enc = typeof opts === 'string' ? opts : (opts as { encoding?: string } | undefined)?.encoding;
    if (!enc) return mem;
    try { return mem.toString(enc as BufferEncoding); } finally { mem.fill(0); }
  },
  async stat(p: unknown, ...rest: unknown[]): Promise<unknown> {
    if (isPath(p) && isVolatileImage(p)) return statImageSync(p);
    return (realFs.promises.stat as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
  },
};

const promisesFacade = new Proxy(realFs.promises, {
  get: (target, prop, receiver) =>
    prop in promisesOverrides ? (promisesOverrides as Record<string | symbol, unknown>)[prop] : Reflect.get(target, prop, receiver),
});

const overrides: Record<string | symbol, unknown> = {
  promises: promisesFacade,
  existsSync: (p: unknown) => (isPath(p) && isVolatileImage(p)) || (realFs.existsSync as (p: unknown) => boolean)(p),
  statSync: (p: unknown, ...rest: unknown[]) =>
    isPath(p) && isVolatileImage(p) ? statImageSync(p) : (realFs.statSync as (...a: unknown[]) => unknown)(p, ...rest),
  readFileSync: (p: unknown, opts?: unknown) => {
    const mem = isPath(p) ? readVolatileImage(p) : null;
    if (!mem) return (realFs.readFileSync as (...a: unknown[]) => unknown)(p, opts);
    const enc = typeof opts === 'string' ? opts : (opts as { encoding?: string } | undefined)?.encoding;
    if (!enc) return mem;
    try { return mem.toString(enc as BufferEncoding); } finally { mem.fill(0); }
  },
};

const imageFs = new Proxy(realFs, {
  get: (target, prop, receiver) => (prop in overrides ? overrides[prop] : Reflect.get(target, prop, receiver)),
}) as typeof realFs;

export default imageFs;
