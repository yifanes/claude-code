// highlight.js's type defs carry `/// <reference lib="dom" />`. SSETransport,
// mcp/client, dumpPrompts use DOM types (TextDecodeOptions, RequestInfo)
// that only typecheck because of lib.dom.
// tsconfig has lib: ["ESNext"] only — this ref preserves the status quo.
/// <reference lib="dom" />

import { extname } from 'path'
import { hljsCore } from 'color-diff-napi'

export type CliHighlightOptions = {
  language?: string
  ignoreIllegals?: boolean
}

export type CliHighlight = {
  highlight: (code: string, options?: CliHighlightOptions) => string
  supportsLanguage: (name: string) => boolean
}

type HljsNode = {
  scope?: string
  kind?: string
  children: (HljsNode | string)[]
}

const RESET = '\x1b[39m'

// Lightweight ANSI 16-color palette matching cli-highlight's default theme
const SCOPE_ANSI: Record<string, string> = {
  keyword: '\x1b[34m', // blue
  built_in: '\x1b[36m', // cyan
  type: '\x1b[36m', // cyan
  literal: '\x1b[34m', // blue
  number: '\x1b[32m', // green
  regexp: '\x1b[31m', // red
  string: '\x1b[31m', // red
  subst: '\x1b[39m',
  symbol: '\x1b[35m', // magenta
  class: '\x1b[34m', // blue
  function: '\x1b[33m', // yellow
  title: '\x1b[33m', // yellow
  params: '\x1b[39m',
  comment: '\x1b[90m', // gray
  doctag: '\x1b[32m', // green
  meta: '\x1b[90m', // gray
  section: '\x1b[33m', // yellow
  tag: '\x1b[90m', // gray
  name: '\x1b[34m', // blue
  attr: '\x1b[36m', // cyan
  attribute: '\x1b[36m', // cyan
  variable: '\x1b[33m', // yellow
  addition: '\x1b[32m', // green
  deletion: '\x1b[31m', // red
  property: '\x1b[36m', // cyan
}

function colorForScope(scope: string | undefined): string | undefined {
  if (!scope) return undefined
  return SCOPE_ANSI[scope] ?? SCOPE_ANSI[scope.split('.')[0]!]
}

function renderNodeToAnsi(
  node: HljsNode | string,
  parentScope: string | undefined,
  out: string[],
): void {
  if (typeof node === 'string') {
    const ansi = colorForScope(parentScope)
    if (ansi) {
      out.push(ansi, node, RESET)
    } else {
      out.push(node)
    }
    return
  }
  const scope = node.scope ?? node.kind ?? parentScope
  for (const child of node.children) {
    renderNodeToAnsi(child, scope, out)
  }
}

function highlightToAnsi(code: string, options?: CliHighlightOptions): string {
  const language = options?.language
  const ignoreIllegals = options?.ignoreIllegals ?? true
  const result =
    language && hljsCore.getLanguage(language)
      ? hljsCore.highlight(code, { language, ignoreIllegals })
      : language
        ? (() => {
            throw new Error(`Unknown language: "${language}"`)
          })()
        : hljsCore.highlightAuto(code)

  const emitter = result._emitter as { rootNode?: HljsNode } | undefined
  if (!emitter?.rootNode) {
    return code
  }
  const out: string[] = []
  renderNodeToAnsi(emitter.rootNode, undefined, out)
  return out.join('')
}

function supportsLanguage(name: string): boolean {
  return Boolean(hljsCore.getLanguage(name))
}

const cliHighlightImpl: CliHighlight = {
  highlight: highlightToAnsi,
  supportsLanguage,
}

const resolvedPromise: Promise<CliHighlight | null> =
  Promise.resolve(cliHighlightImpl)

export function getCliHighlightPromise(): Promise<CliHighlight | null> {
  return resolvedPromise
}

/**
 * eg. "foo/bar.ts" → "TypeScript". Reads highlight.js's core language registry.
 */
export async function getLanguageName(file_path: string): Promise<string> {
  const ext = extname(file_path).slice(1)
  if (!ext) return 'unknown'
  return hljsCore.getLanguage(ext)?.name ?? 'unknown'
}
