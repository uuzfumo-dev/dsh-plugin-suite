const stub = new URL('./host-primitives-stub.mjs', import.meta.url).href
export async function resolve(specifier, context, next) {
  return specifier === '@deepseek-ai/dsh-client-ui-primitives/client'
    ? { url: stub, shortCircuit: true } : next(specifier, context)
}
