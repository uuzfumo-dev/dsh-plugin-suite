// Node resolve hook: the browser bundle obtains Host primitives from the Web
// module loader, which tests do not have; hand out the stub instead.
import { register } from 'node:module'
register('./host-modules-hooks.mjs', import.meta.url)
