// `call` is imported eagerly on purpose: every other command is lazily
// loaded from its own chunk, but /exit and the Ctrl-C path must never depend
// on a chunk file that may be missing (e.g. `npm install -g` replaced dist/
// under a still-running session → ERR_MODULE_NOT_FOUND → the REPL hid its
// input and never exited). ExitFlow is already in the main chunk via REPL.
import type { Command } from '../../commands.js'
import { call } from './exit.js'

const exit = {
  type: 'local-jsx',
  name: 'exit',
  aliases: ['quit'],
  description: 'Exit the REPL',
  immediate: true,
  load: () => Promise.resolve({ call }),
} satisfies Command

export default exit
