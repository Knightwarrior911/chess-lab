// Node ESM loader hook: maps the app's absolute `/js/...` import specifiers (used throughout
// public/js so the code works unmodified as static browser modules) onto the files under
// public/js/... on disk, so the same source can be imported directly from node --test.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = process.cwd();

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('/js/')) {
    const filePath = path.join(ROOT, 'public', specifier);
    return nextResolve(pathToFileURL(filePath).href, context);
  }
  return nextResolve(specifier, context);
}
