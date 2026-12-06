# script harness

Runs a tele script in Node against a fake `tg`, so you can test it without tele or an account. It's a single dependency-free file, `index.mjs`.

```bash
node tools/script-harness/example.test.mjs
```

## requirements

Node 22.18 or newer. The harness uses Node's module hooks (`module.registerHooks`) and Node's built-in TypeScript type stripping. Type stripping only removes syntax and doesn't transform it:

- `enum`, `namespace` and constructor parameter properties don't work. Compile scripts that use them with `tsc` or esbuild first, then load the `.js` file.
- Names imported only as types must use `import type` or an inline `type`. tele's stripper drops unused imports, but Node doesn't. Type imports from `'tele'` are the exception: the harness removes them for you.
- Relative imports may leave out the extension (`./util`, `./lib/index.ts`), as in tele.

## writing a test

Use `node:test` and `node:assert`:

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadScript } from '../../tools/script-harness/index.mjs'

test('replies once while away', async () => {
  const harness = await loadScript('scripts/away/index.ts', {
    storage: { away: true },
    peers: { '5': { name: 'bob', kind: 'user' } },
  })
  await harness.newMessage({ chatId: 5n, fromId: 5n, text: 'hi' })
  assert.equal(harness.actions.filter((action) => action.method === 'sendMessage').length, 1)
  await harness.unload()
})
```

`loadScript(file, options)` imports the script, runs `setup(tg)` and returns the harness. `file` is a path or a `file:` URL.

### options

- `storage`: initial `tg.storage` contents.
- `selfId`: the account's id, `1000n` by default.
- `peers`: `{ [id]: { name, kind, username, ... } }`. `tg.peers.get`, `message.chat` and the contexts the harness builds read them. Ids are marked: users are positive, basic groups negative, channels `-100…`.
- `call`: answers `tg.call`. Either a function `(request, options) => result`, or an object keyed by method name whose values are results or functions. A result can be an `RpcError` to throw it. An unanswered call throws `RpcError(400, 'NOT_MOCKED')`.
- `fetch`: answers the global `fetch`: `(url, init) => Response | string | Uint8Array | { status, headers, body } | { json }`. Without it, `fetch` throws a `network` TeleError.
- `tg`: overrides merged into the fake `tg`, for example `{ app: { current: () => ({ chatId: 5n }) } }`.

### what the harness records

- `registrations`: every registration as `{ kind, fn, options, disposed }`.
- `calls`: `tg.call` requests as `{ request, options }`.
- `actions`: high-level calls (`sendMessage`, `editMessage`, `deleteMessages`, `setReaction`, `readHistory`, `ui.openChat`, …) as `{ method, args }`.
- `fetches`, `toasts`, `notifications`, `opened` (`tg.openUrl`), `emitted` (`tg.scripts.emit`).
- `storage`: the live `Map` behind `tg.storage`.
- `faults`: errors a hook threw or wrong verdicts, as `{ where, error }`. tele counts these toward the 5-failures rule.
- `unhandled`: calls to parts of `tg` the harness doesn't fake, as `{ path, args }`. They return `undefined`. Names that look like registrations (`on…`, `register…`, `intercept…`) also land in `registrations` under their full path, so `harness.fire('tg.app.theme.onChange', theme)` reaches them.

### firing things

All of these are async and run the script's hooks in registration order, with tele's verdict rules:

- `update(update, peers?)`: `interceptUpdate`, then `onUpdate`, then `onNewMessage` / `onMessageEdited` / `onMessageDeleted`. Returns `{ delivered, update }`.
- `newMessage({ text, chatId, fromId, out, id, replyTo, media, entities, raw })`: builds a TL message and fires `updateNewMessage` (or `updateNewChannelMessage` for a channel).
- `message(fields)`: the same `Message` without firing anything.
- `rpc(request, server)`: runs `interceptRpc` middlewares with `next()`. `server` answers the request that reaches the end of the chain, as a value or `(request) => result`. It resolves with the result and rejects with an `RpcError`.
- `send({ text, chatId, kind, ... })`: runs `interceptSendMessage` and returns `{ verdict, message }`.
- `link(url)`: runs `interceptLink` and returns `{ verdict: 'open', url }` or `{ verdict: 'drop' }`.
- `notification({ chatId, kind, fromId, message })`: runs `interceptNotification` and returns `'show'` or `'drop'`.
- `command(name, args, context?)`: runs a `registerCommand` and returns `{ text, setText }`.
- `action(id, context?)`: clicks a message, chat, profile or quick action by its `id`. It returns `{ visible, result }`.
- `settings(page?)`: the items of the registered settings page, or of `page`. Call `onChange` or `onClick` on them to act like the user.
- `fire(kind, ...args)`: calls every live registration of that kind, for example `fire('registerShortcut')`, `fire('schedule', new Date())` or `fire('onWake', { sleptFor: 60000 })`.
- `idle()`: lets pending promises settle.
- `unload()`: runs the cleanup and the `onUnload` callbacks, then disposes everything.

`tg.scripts.stats()` reports the time the harness spent awaiting each hook. Unlike tele, it includes time after an `await`.

## what it doesn't do

- Grants aren't checked. Test a script's grants in tele.
- No TL validation. Requests and results are whatever the test passes.
- `md` and `html` return `{ text, entities: [], format }` without parsing the markup.
- `Message` covers the common getters and `reply`, `edit`, `delete`, `react`, `forward` and `read`, which go to the recorded `actions`.
- Timers are Node's real timers. Use short delays, or call the callbacks the script registered with `fire`.
