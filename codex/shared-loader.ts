import { registerHooks } from 'node:module'

const shared = new URL('../hooks/', import.meta.url).href

// Claude Code's engine resolves the shared modules' extensionless imports.
// Add the same resolution for those files when Node hosts the Codex adapter.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(shared) && /^\.\/[a-z]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
