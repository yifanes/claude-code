#!/usr/bin/env node
// @ts-nocheck -- one-off maintenance tool, not part of the typed codebase
/**
 * Prune code behind feature flags that are off in every shipped build.
 *
 * Works by iterative, position-based text edits so untouched code keeps its
 * exact formatting:
 *   1. `feature('<FLAG>')` -> `false`
 *   2. `false ? a : b` -> `b` (and the true/!x/&&/|| combinations)
 *   3. `if (false) {...}` -> else-branch or removed; `if (true) {...}` -> then-branch
 *   4. `...[]` / `...({})` spread elements -> removed
 *   5. bare `false;` / `true;` expression statements -> removed
 *   6. `const X = null|false|true` makes `X` decidable in conditions
 * Repeats until nothing changes, then prints a summary. Run biome format after.
 *
 * usage: node prune-features.ts <FLAG> [<FLAG> ...] [-- <file> ...]
 */
import ts from 'typescript'
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const args = process.argv.slice(2)
const sep = args.indexOf('--')
const pruneAntOnly = args.includes('--ant')
const flags = new Set(
  (sep === -1 ? args : args.slice(0, sep)).filter(a => /^[A-Z0-9_]+$/.test(a)),
)
const explicitFiles = sep === -1 ? [] : args.slice(sep + 1)
if (flags.size === 0 && !pruneAntOnly) {
  console.error('usage: prune-features.ts <FLAG>... [-- file...]')
  process.exit(1)
}
const pattern = pruneAntOnly
  ? `USER_TYPE|getUserType\\(\\)|feature\\('(${[...flags].join('|')})'\\)`
  : `feature\\('(${[...flags].join('|')})'\\)`
const files = explicitFiles.length
  ? explicitFiles
  : execSync(
      `rg -l "${pattern}" src packages/builtin-tools/src --glob '!**/__tests__/**' --glob '!**/*.test.*'`,
      { encoding: 'utf8' },
    )
      .trim()
      .split('\n')
      .filter(Boolean)

const K = ts.SyntaxKind
const isFalse = n => n.kind === K.FalseKeyword
const isTrue = n => n.kind === K.TrueKeyword
const isNull = n => n.kind === K.NullKeyword
const isLiteralLike = n => isFalse(n) || isTrue(n) || isNull(n)

// `process.env.USER_TYPE === 'ant'` / `getUserType() === 'ant'` — never true outside Anthropic.
// Returns true for `!==` (-> `true`), false for `===` (-> `false`), undefined otherwise.
function antComparison(node) {
  if (!pruneAntOnly || !ts.isBinaryExpression(node)) return undefined
  const op = node.operatorToken.kind
  const eq = op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken
  const ne =
    op === K.ExclamationEqualsEqualsToken || op === K.ExclamationEqualsToken
  if (!eq && !ne) return undefined
  const unwrap = n =>
    ts.isAsExpression(n) || ts.isParenthesizedExpression(n)
      ? unwrap(n.expression)
      : n
  const isUserType = raw => {
    const n = unwrap(raw)
    const isEnv =
      ts.isPropertyAccessExpression(n) &&
      n.name.text === 'USER_TYPE' &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'env' &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === 'process'
    const isGetter =
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'getUserType' &&
      n.arguments.length === 0
    return isEnv || isGetter
  }
  const isAnt = n => ts.isStringLiteral(unwrap(n)) && unwrap(n).text === 'ant'
  const { left, right } = node
  if ((isUserType(left) && isAnt(right)) || (isAnt(left) && isUserType(right)))
    return ne
  return undefined
}

function isFlagCall(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'feature' &&
    node.arguments.length === 1 &&
    ts.isStringLiteral(node.arguments[0]) &&
    flags.has(node.arguments[0].text)
  )
}

function literalTruth(node) {
  if (isFalse(node) || isNull(node) || node.kind === K.UndefinedKeyword)
    return false
  if (isTrue(node)) return true
  return null
}

/** Decidable for literals, `const`-bound literals visible in the current scope chain, `!x`, parens, `&&`/`||`. */
function truthiness(node, lookup) {
  const lit = literalTruth(node)
  if (lit !== null) return lit
  if (ts.isIdentifier(node)) return lookup ? lookup(node.text) : null
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === K.ExclamationToken
  ) {
    const inner = truthiness(node.operand, lookup)
    return inner === null ? null : !inner
  }
  if (ts.isParenthesizedExpression(node))
    return truthiness(node.expression, lookup)
  if (ts.isBinaryExpression(node)) {
    const isAnd = node.operatorToken.kind === K.AmpersandAmpersandToken
    const isOr = node.operatorToken.kind === K.BarBarToken
    if (!isAnd && !isOr) return null
    const l = truthiness(node.left, lookup)
    if (l !== null) {
      if (isAnd) return l ? truthiness(node.right, lookup) : false
      return l ? true : truthiness(node.right, lookup)
    }
    // left unknown: a literal on the right still decides a *condition*
    const r = literalTruth(node.right)
    if (r === null) return null
    return isAnd ? false : true
  }
  return null
}

/** value the `&&`/`||` collapses to, or undefined */
function logicalValue(node, lookup) {
  if (!ts.isBinaryExpression(node)) return undefined
  const isAnd = node.operatorToken.kind === K.AmpersandAmpersandToken
  const isOr = node.operatorToken.kind === K.BarBarToken
  if (!isAnd && !isOr) return undefined
  const l = truthiness(node.left, lookup)
  if (l !== null) {
    if (isAnd) {
      return l
        ? { text: node.right }
        : { text: isNull(node.left) ? 'null' : 'false' }
    }
    return l
      ? { text: isNull(node.left) ? 'null' : 'true' }
      : { text: node.right }
  }
  // Right-side rules: only the value-preserving ones. `x || true` -> `true` and
  // `x && false` -> `false` hold for truthiness but change the runtime value
  // (e.g. commander parsers `value => value || true`), so they are NOT applied.
  // Only literal `true`/`false` on the right: `x || null` and `x || undefined`
  // are not value-preserving when x is undefined.
  const rLit =
    node.right.kind === K.TrueKeyword
      ? true
      : node.right.kind === K.FalseKeyword
        ? false
        : null
  if (rLit === null) return undefined
  if (isAnd) return rLit ? { text: node.left } : undefined
  return rLit ? undefined : { text: node.left }
}

/** one pass of edits; returns the number applied */
function onePass(file, text) {
  const scriptKind = file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  )
  const edits = []
  const keptTrue = []
  const scopes = [new Map()]
  const lookup = name => {
    for (let i = scopes.length - 1; i >= 0; i--)
      if (scopes[i].has(name)) return scopes[i].get(name)
    return null
  }
  const txt = n => text.slice(n.getStart(sf), n.getEnd())
  const insideEdit = n =>
    edits.some(e => n.getStart(sf) >= e.start && n.getEnd() <= e.end)

  const removeStatement = node => {
    let start = node.getStart(sf)
    // `if (a) {} else if (<removed>) {}` — drop the `else` keyword too
    const parent = node.parent
    if (ts.isIfStatement(parent) && parent.elseStatement === node) {
      const gapStart = parent.thenStatement.getEnd()
      const idx = text.slice(gapStart, start).indexOf('else')
      if (idx >= 0) start = gapStart + idx
    }
    // extend to the line start only when nothing else precedes on that line
    const lineStart = text.lastIndexOf('\n', start - 1) + 1
    if (text.slice(lineStart, start).trim() === '') start = lineStart
    let end = node.getEnd()
    while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end++
    if (text[end] === '\r') end++
    if (text[end] === '\n') end++
    else if (start !== lineStart) return null // something follows on the same line: leave it alone
    return { start, end, replacement: '' }
  }

  const visit = node => {
    if (insideEdit(node)) return
    if (isFlagCall(node)) {
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: 'false',
      })
      return
    }
    const ant = antComparison(node)
    if (ant !== undefined) {
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: ant ? 'true' : 'false',
      })
      return
    }
    if (ts.isConditionalExpression(node)) {
      const t = truthiness(node.condition, lookup)
      if (t !== null) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: txt(t ? node.whenTrue : node.whenFalse),
        })
        return
      }
    }
    if (ts.isIfStatement(node)) {
      const t = truthiness(node.expression, lookup)
      if (t !== null) {
        const taken = t ? node.thenStatement : node.elseStatement
        if (!taken) {
          const e = removeStatement(node)
          if (e) edits.push(e)
          else
            edits.push({
              start: node.getStart(sf),
              end: node.getEnd(),
              replacement: '',
            })
        } else if (ts.isBlock(taken)) {
          if (t)
            keptTrue.push(
              `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}  if (${txt(node.expression).replace(/\s+/g, ' ').slice(0, 80)})`,
            )
          edits.push({
            start: node.getStart(sf),
            end: node.getEnd(),
            replacement: txt(taken),
          })
        } else {
          edits.push({
            start: node.getStart(sf),
            end: node.getEnd(),
            replacement: `{ ${txt(taken)} }`,
          })
        }
        return
      }
    }
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === K.ExclamationToken
    ) {
      const inner = truthiness(node.operand, lookup)
      if (inner !== null) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: inner ? 'false' : 'true',
        })
        return
      }
    }
    const logical = logicalValue(node, lookup)
    if (logical) {
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement:
          typeof logical.text === 'string' ? logical.text : txt(logical.text),
      })
      return
    }
    if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) {
      const inner = node.expression
      const emptyArray =
        ts.isArrayLiteralExpression(inner) && inner.elements.length === 0
      const emptyObject =
        ts.isObjectLiteralExpression(inner) && inner.properties.length === 0
      const isUndefined =
        inner.kind === K.UndefinedKeyword ||
        inner.kind === K.NullKeyword ||
        inner.kind === K.FalseKeyword ||
        inner.kind === K.TrueKeyword
      if (emptyArray || emptyObject || isUndefined) {
        // remove the element and a following comma
        let end = node.getEnd()
        while (end < text.length && (text[end] === ' ' || text[end] === '\t'))
          end++
        if (text[end] === ',') end++
        edits.push({ start: node.getStart(sf), end, replacement: '' })
        return
      }
    }
    if (
      ts.isExpressionStatement(node) &&
      isLiteralLike(node.expression) &&
      txt(node)
        .trim()
        .match(/^(false|true|null);?$/)
    ) {
      const e = removeStatement(node)
      if (e) {
        edits.push(e)
        return
      }
    }
    // U4: member access / call through a const that is null/undefined -> `undefined`
    if (
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isCallExpression(node) ||
        ts.isNonNullExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      lookup(node.expression.text) === false &&
      ts.isIdentifier(node.expression) &&
      /^(teamMemPaths|teamMemWatcher|memoryShapeTelemetry|teamMemPrompts|teamMemCollapsed|teamMemOps|snipModule|snipProjection|contextCollapse|TERMINAL_CAPTURE_TOOL_NAME|forceSnip|torch|forkCmd|CtxInspectTool|TerminalCaptureTool|SnipTool|ReviewArtifactTool|ReviewArtifactPermissionRequest)$/.test(
        node.expression.text,
      )
    ) {
      // only when the access itself is optional (`?.`) or non-null asserted (`!`), or a call `X(...)`
      const optional =
        node.questionDotToken !== undefined ||
        ts.isNonNullExpression(node) ||
        ts.isCallExpression(node)
      if (optional) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: 'undefined',
        })
        return
      }
    }
    // U5: `undefined ?? y` / `null ?? y` -> y
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === K.QuestionQuestionToken
    ) {
      const l = literalTruth(node.left)
      if (l === false) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: txt(node.right),
        })
        return
      }
    }
    // U3: `catch (e) { throw e; }` -> drop the catch clause (keeps try/finally intact)
    if (
      ts.isCatchClause(node) &&
      ts.isBlock(node.block) &&
      node.block.statements.length === 1
    ) {
      const only = node.block.statements[0]
      const rethrows =
        ts.isThrowStatement(only) &&
        ts.isIdentifier(only.expression) &&
        node.variableDeclaration &&
        ts.isIdentifier(node.variableDeclaration.name) &&
        only.expression.text === node.variableDeclaration.name.text
      if (rethrows) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: '',
        })
        return
      }
    }
    // U1: a bare block used as a statement -> its statements (when nothing lexical is declared inside)
    if (
      ts.isBlock(node) &&
      (ts.isBlock(node.parent) || ts.isSourceFile(node.parent)) &&
      node.statements.length > 0 &&
      !node.statements.some(
        st =>
          ts.isVariableStatement(st) ||
          ts.isClassDeclaration(st) ||
          ts.isFunctionDeclaration(st) ||
          ts.isEnumDeclaration(st),
      )
    ) {
      const inner = node.statements.map(txt).join('\n')
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `\n${inner}\n`,
      })
      return
    }
    // U2: statements after an unconditional exit in the same statement list are dead
    if (
      ts.isReturnStatement(node) ||
      ts.isThrowStatement(node) ||
      ts.isContinueStatement(node) ||
      ts.isBreakStatement(node)
    ) {
      const list =
        ts.isBlock(node.parent) || ts.isSourceFile(node.parent)
          ? node.parent.statements
          : undefined
      if (list) {
        const idx = list.indexOf(node)
        if (idx >= 0 && idx < list.length - 1) {
          const next = list[idx + 1]
          const last = list[list.length - 1]
          edits.push({
            start: next.getStart(sf),
            end: last.getEnd(),
            replacement: '',
          })
          return
        }
      }
    }
    if (ts.isVariableDeclarationList(node)) {
      const isConst = (node.flags & ts.NodeFlags.Const) !== 0
      const scope = scopes[scopes.length - 1]
      for (const d of node.declarations) {
        if (!ts.isIdentifier(d.name)) continue
        scope.set(
          d.name.text,
          isConst && d.initializer ? literalTruth(d.initializer) : null,
        )
      }
    }
    const opensScope =
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isSourceFile(node) ||
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isCaseBlock(node) ||
      ts.isClassLike(node)
    if (opensScope) scopes.push(new Map())
    if (ts.isFunctionLike(node) || ts.isCatchClause(node)) {
      // parameters are never decidable
      const scope = scopes[scopes.length - 1]
      const params = ts.isCatchClause(node)
        ? [node.variableDeclaration]
        : (node.parameters ?? [])
      for (const p of params)
        if (p && ts.isIdentifier(p.name)) scope.set(p.name.text, null)
    }
    ts.forEachChild(node, visit)
    if (opensScope) scopes.pop()
  }
  visit(sf)
  // Drop no-op edits (replacement identical to the original span): they would
  // otherwise make the pass look productive and spin the loop to its cap.
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i]
    if (text.slice(e.start, e.end) === e.replacement) edits.splice(i, 1)
  }
  if (edits.length === 0) return 0
  // apply from the end so positions stay valid; drop overlapping (keep outermost = earliest start)
  edits.sort((a, b) => b.start - a.start)
  let out = text
  let lastStart = Infinity
  for (const e of edits) {
    if (e.end > lastStart) continue
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end)
    lastStart = e.start
  }
  writeFileSync(file, out)
  for (const k of keptTrue) console.log('  kept true-branch  ' + k)
  return edits.length
}

let total = 0
let touched = 0
for (const f of files) {
  let n = 0
  for (let i = 0; i < 50; i++) {
    const k = onePass(f, readFileSync(f, 'utf8'))
    if (k === 0) break
    n += k
  }
  if (n > 0) {
    touched++
    total += n
    console.log(`${String(n).padStart(4)}  ${f}`)
  }
}
console.log(
  `\npruned ${total} edits in ${touched}/${files.length} files for flags: ${[...flags].join(', ')}`,
)
