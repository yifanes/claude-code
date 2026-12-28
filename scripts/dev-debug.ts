process.env.BUN_INSPECT = process.env.BUN_INSPECT || 'localhost:8888'
await import('./dev')

// Type-only export so tsc treats this entry script as a module
// (top-level await requires module scope under --noEmit typecheck).
export {}
