// Shared test bootstrap: registers the `/js/` -> `public/js/` resolve hook so test files can
// `import '/js/engine.js'` etc. exactly like the browser does. Import this (for side effects)
// before any dynamic `import('/js/...')` call.
import { register } from 'node:module';

register(new URL('./resolve-hook.mjs', import.meta.url).href, import.meta.url);
