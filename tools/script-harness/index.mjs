import module from 'node:module'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

const SELF = import.meta.url
const OWN_SUFFIXES = ['', '.ts', '.js', '/index.ts', '/index.js']
const TELE_VALUES = new Set(['defineScript', 'Message', 'md', 'html'])
const CHANNEL_SHIFT = 1000000000000n
const UPDATE_MESSAGE_KINDS = {
  new: ['updateNewMessage', 'updateNewChannelMessage'],
  edit: ['updateEditMessage', 'updateEditChannelMessage'],
  delete: ['updateDeleteMessages', 'updateDeleteChannelMessages'],
}
const SEND_KINDS = { user: 'user', bot: 'user', chat: 'group', supergroup: 'group', channel: 'channel' }
const MEDIA_TYPES = {
  messageMediaPhoto: 'photo',
  messageMediaGeo: 'location',
  messageMediaGeoLive: 'location',
  messageMediaVenue: 'venue',
  messageMediaContact: 'contact',
  messageMediaPoll: 'poll',
  messageMediaDice: 'dice',
  messageMediaWebPage: 'webpage',
  messageMediaGame: 'game',
  messageMediaInvoice: 'invoice',
  messageMediaStory: 'story',
  messageMediaGiveaway: 'giveaway',
  messageMediaPaidMedia: 'paidMedia',
  messageMediaToDo: 'todo',
}
const ELEMENTS = ['header', 'button', 'check', 'select', 'slider', 'input', 'separator', 'item', 'color', 'keybind', 'text', 'image', 'progress']
const REGISTERS = /^(on|register|intercept|decorate|listen|watch|add)[A-Z]/

export class TeleError extends Error {
  constructor(code, message, grant) {
    super(message)
    this.name = 'TeleError'
    this.code = code
    if (grant !== undefined) this.grant = grant
  }
}

export class RpcError extends Error {
  constructor(code, type) {
    super(`${code} ${type}`)
    this.name = 'RpcError'
    this.code = code
    this.type = type
    const wait = /^FLOOD_WAIT_(\d+)$/.exec(type)
    if (wait) this.seconds = Number(wait[1])
  }
}

export function defineScript(definition) {
  return definition
}

const formatter = (format) => (strings, ...values) => ({
  text: Array.isArray(strings) ? String.raw({ raw: strings }, ...values) : String(strings),
  entities: [],
  format,
})

export const md = formatter('markdown')
export const html = formatter('html')

export const markedId = (peer, selfId) => {
  if (peer === null || peer === undefined) return null
  if (typeof peer === 'bigint') return peer
  if (typeof peer === 'number') return BigInt(peer)
  if (typeof peer === 'object' && typeof peer.id === 'bigint') return peer.id
  switch (peer._) {
    case 'peerUser': case 'inputPeerUser': case 'inputUser': return peer.userId
    case 'peerChat': case 'inputPeerChat': return -peer.chatId
    case 'peerChannel': case 'inputPeerChannel': case 'inputChannel': return -CHANNEL_SHIFT - peer.channelId
    case 'inputPeerSelf': case 'inputUserSelf': return selfId ?? null
  }
  return null
}

export const peerOf = (id) => {
  const value = BigInt(id)
  if (value > 0n) return { _: 'peerUser', userId: value }
  if (value > -CHANNEL_SHIFT) return { _: 'peerChat', chatId: -value }
  return { _: 'peerChannel', channelId: -CHANNEL_SHIFT - value }
}

const inputPeerOf = (id) => {
  const peer = peerOf(id)
  switch (peer._) {
    case 'peerUser': return { _: 'inputPeerUser', userId: peer.userId, accessHash: 0n }
    case 'peerChat': return { _: 'inputPeerChat', chatId: peer.chatId }
    default: return { _: 'inputPeerChannel', channelId: peer.channelId, accessHash: 0n }
  }
}

const kindOf = (id) => (id > 0n) ? 'user' : (id > -CHANNEL_SHIFT) ? 'chat' : 'channel'

const textOf = (text) => (typeof text === 'string') ? text : (text?.text ?? '')

let current = null

export class Message {
  #tg
  #peers

  constructor(raw, tg = null, peers = undefined) {
    if (raw === null || typeof raw !== 'object' || !['message', 'messageService', 'messageEmpty'].includes(raw._)) {
      throw new TypeError('new Message() needs a TL message object')
    }
    Object.defineProperty(this, 'raw', { value: raw, enumerable: true })
    this.#tg = tg
    this.#peers = peers
  }

  get id() { return this.raw.id }
  get isService() { return this.raw._ === 'messageService' }
  get date() { return this.raw.date ?? 0 }
  get editDate() { return this.raw.editDate ?? null }
  get out() { return this.raw.out === true }
  get silent() { return this.raw.silent === true }
  get mentioned() { return this.raw.mentioned === true }
  get post() { return this.raw.post === true }
  get isPinned() { return this.raw.pinned === true }
  get text() { return (this.raw._ === 'message') ? (this.raw.message ?? '') : '' }
  get richMessage() { return this.raw.richMessage ?? null }
  get entities() { return (this.raw._ === 'message') ? (this.raw.entities ?? []) : [] }
  get textWithEntities() { return { text: this.text, entities: this.entities } }
  get media() { return this.raw.media ?? null }
  get groupedId() { return this.raw.groupedId ?? null }
  get forwardedFrom() { return this.raw.fwdFrom ?? null }
  get viaBotId() { return this.raw.viaBotId ?? null }
  get views() { return this.raw.views ?? null }
  get forwards() { return this.raw.forwards ?? null }
  get reactions() { return this.raw.reactions ?? null }
  get action() { return this.raw.action ?? null }
  get poll() { return (this.raw.media?._ === 'messageMediaPoll') ? this.raw.media : null }
  get todo() { return (this.raw.media?._ === 'messageMediaToDo') ? this.raw.media : null }

  get mediaType() {
    const media = this.raw.media
    if (!media || media._ === 'messageMediaEmpty' || media._ === 'messageMediaUnsupported') return null
    if (media._ !== 'messageMediaDocument') return MEDIA_TYPES[media._] ?? 'other'
    let type = 'document'
    for (const attribute of media.document?.attributes ?? []) {
      if (attribute._ === 'documentAttributeSticker') return 'sticker'
      if (attribute._ === 'documentAttributeAnimated') type = 'gif'
      else if (attribute._ === 'documentAttributeVideo' && type !== 'gif') type = attribute.roundMessage ? 'roundVideo' : 'video'
      else if (attribute._ === 'documentAttributeAudio') type = attribute.voice ? 'voice' : 'music'
    }
    return type
  }

  get document() {
    const media = this.raw.media
    return (media?._ === 'messageMediaDocument' && media.document?._ === 'document') ? media.document : null
  }

  get photo() {
    const media = this.raw.media
    return (media?._ === 'messageMediaPhoto' && media.photo?._ === 'photo') ? media.photo : null
  }

  get replyToMessageId() {
    const reply = this.raw.replyTo
    return (reply?._ === 'messageReplyHeader') ? (reply.replyToMsgId ?? null) : null
  }

  get topicId() {
    const reply = this.raw.replyTo
    return (reply?._ === 'messageReplyHeader' && reply.forumTopic) ? (reply.replyToTopId ?? reply.replyToMsgId ?? null) : null
  }

  get chatId() { return markedId(this.raw.peerId, this.#tg?.selfId) }

  get senderId() {
    if (this.raw.fromId) return markedId(this.raw.fromId, this.#tg?.selfId)
    if (this.raw.peerId?._ === 'peerUser' && this.out) return this.#tg?.selfId ?? null
    return this.chatId
  }

  get chat() { return this.#tg?.peers.get(this.chatId) ?? null }
  get sender() { return this.#tg?.peers.get(this.senderId) ?? null }

  #account(action) {
    if (!this.#tg) throw new TeleError('unsupported', `message.${action}() needs a message that came from tg`)
    return this.#tg
  }

  reply(text, options = {}) { return this.#account('reply').sendMessage(this.chatId, text, { ...options, replyTo: this.id }) }
  edit(text, options) { return this.#account('edit').editMessage(this.chatId, this.id, text, options) }
  delete(options) { return this.#account('delete').deleteMessages(this.chatId, [this.id], options) }
  react(reaction, options) {
    const list = (reaction === null || reaction === undefined) ? [] : [reaction]
    return this.#account('react').setReaction(this.chatId, this.id, list, options)
  }
  async forward(to, options) {
    const [message] = await this.#account('forward').forwardMessages(this.chatId, [this.id], to, options)
    return message ?? null
  }
  read() { return this.#account('read').readHistory(this.chatId, { maxId: this.id }) }
}

const disposer = (registration) => {
  const dispose = () => { registration.disposed = true }
  return Object.assign(dispose, { [Symbol.dispose]: dispose })
}

const sendMatches = (filter, message) => {
  const text = textOf(message.text)
  if (filter.text instanceof RegExp) {
    filter.text.lastIndex = 0
    if (!filter.text.test(text)) return false
  } else if (typeof filter.text === 'boolean' && filter.text !== (text.length > 0)) {
    return false
  }
  if (filter.peer !== undefined) {
    const peers = [filter.peer].flat()
    const kind = SEND_KINDS[message.chat?.kind] ?? message.chat?.kind
    if (!peers.some((peer) => (typeof peer === 'bigint') ? (peer === message.chatId) : (peer === kind))) return false
  }
  return true
}

const methodMatches = (patterns, method) => patterns.some((pattern) => pattern === '*'
  || pattern === method
  || (pattern.endsWith('.*') && method.startsWith(pattern.slice(0, -1))))

const isPlain = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype

const merge = (target, overrides) => {
  for (const [key, value] of Object.entries(overrides ?? {})) {
    target[key] = (isPlain(value) && isPlain(target[key])) ? merge({ ...target[key] }, value) : value
  }
  return target
}

const toResponse = async (answer, url) => {
  if (answer instanceof Error) throw answer
  const response = (answer instanceof Response)
    ? answer
    : (typeof answer === 'string' || answer instanceof Uint8Array)
    ? new Response(answer)
    : new Response(
      (answer?.json !== undefined) ? JSON.stringify(answer.json) : (answer?.body ?? null),
      { status: answer?.status ?? 200, statusText: answer?.statusText ?? '', headers: answer?.headers ?? {} })
  if (!response.bytes) {
    response.bytes = async () => new Uint8Array(await response.arrayBuffer())
  }
  Object.defineProperty(response, 'url', { value: String(url) })
  return response
}

const zipped = (name) => (data, options) => new Promise((resolve, reject) => {
  zlib[name](data, options ?? {}, (error, result) => error ? reject(error) : resolve(new Uint8Array(result)))
})

const compression = Object.freeze({
  gzip: zipped('gzip'),
  gunzip: zipped('gunzip'),
  deflate: zipped('deflate'),
  inflate: zipped('inflate'),
  deflateRaw: zipped('deflateRaw'),
  inflateRaw: zipped('inflateRaw'),
})

const dropTypeImports = (source) => source.replace(
  /import\s+(type\s+)?\{([^}]*)\}\s*from\s*(['"])tele\3\s*;?/g,
  (whole, typeOnly, names) => {
    const kept = typeOnly ? [] : names.split(',').map((name) => name.trim()).filter((name) => {
      const [imported] = name.split(/\s+as\s+/)
      return name && !name.startsWith('type ') && TELE_VALUES.has(imported.trim())
    })
    const replacement = kept.length ? `import { ${kept.join(', ')} } from 'tele';` : ''
    return replacement + '\n'.repeat(whole.split('\n').length - 1)
  })

let hooked = false

const hook = () => {
  if (hooked) return
  if (typeof module.registerHooks !== 'function') {
    throw new Error('the script harness needs Node 22.15 or newer (module.registerHooks)')
  }
  hooked = true
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'tele') return { url: SELF, shortCircuit: true }
      const relative = specifier.startsWith('./') || specifier.startsWith('../')
      if (relative && context.parentURL?.startsWith('file:')) {
        const base = fileURLToPath(new URL(specifier, context.parentURL))
        for (const suffix of OWN_SUFFIXES) {
          const file = base + suffix
          if (existsSync(file) && statSync(file).isFile()) {
            return { url: pathToFileURL(file).href, shortCircuit: true }
          }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      if (result.format === 'module-typescript') {
        const source = (typeof result.source === 'string') ? result.source : Buffer.from(result.source).toString('utf8')
        return { ...result, source: dropTypeImports(source) }
      }
      return result
    },
  })
  const realFetch = globalThis.fetch
  Object.assign(globalThis, {
    defineScript,
    TeleError,
    RpcError,
    compression,
    fetch: (url, init) => current ? current.fetch(url, init) : realFetch(url, init),
  })
}

let loads = 0

export class Harness {
  constructor(file, options) {
    this.file = file
    this.options = options
    this.selfId = options.selfId ?? 1000n
    this.calls = []
    this.actions = []
    this.fetches = []
    this.toasts = []
    this.notifications = []
    this.opened = []
    this.registrations = []
    this.unhandled = []
    this.faults = []
    this.emitted = []
    this.storage = new Map(Object.entries(options.storage ?? {}).map(([key, value]) => [key, structuredClone(value)]))
    this.timings = new Map()
    this.definition = null
    this.tg = null
    this.cleanup = null
    this.nextMessageId = 1
    this.nextRandom = 1n
  }

  async start() {
    current = this
    const imported = await import(`${pathToFileURL(this.file).href}?harness=${++loads}`)
    this.definition = imported.default
    if (!this.definition || typeof this.definition.setup !== 'function') {
      throw new TypeError(`${this.file}: export default defineScript({ ..., setup(tg) {} })`)
    }
    this.tg = this.makeTg()
    const result = await this.definition.setup.call(this.definition, this.tg)
    if (typeof result === 'function') this.cleanup = result
    return this
  }

  async unload() {
    await this.cleanup?.()
    for (const registration of this.active('onUnload')) await registration.fn()
    for (const registration of this.registrations) registration.disposed = true
    if (current === this) current = null
  }

  active(kind) {
    return this.registrations.filter((registration) => registration.kind === kind && !registration.disposed)
  }

  register(kind, fields) {
    const registration = { kind, disposed: false, ...fields }
    this.registrations.push(registration)
    return disposer(registration)
  }

  async time(name, call) {
    const started = performance.now()
    try {
      return await call()
    } finally {
      const duration = performance.now() - started
      const timing = this.timings.get(name) ?? { calls: 0, total: 0, max: 0 }
      timing.calls += 1
      timing.total += duration
      timing.max = Math.max(timing.max, duration)
      this.timings.set(name, timing)
    }
  }

  stats() {
    const hooks = [...this.timings].map(([name, timing]) => ({ name, ...timing })).sort((a, b) => b.total - a.total)
    return {
      hooks,
      calls: hooks.reduce((sum, hook) => sum + hook.calls, 0),
      total: hooks.reduce((sum, hook) => sum + hook.total, 0),
      lastSlow: null,
    }
  }

  fault(where, error) {
    this.faults.push({ where, error })
  }

  peerInfo(id) {
    if (id === null || id === undefined) return null
    const value = BigInt(id)
    const known = this.options.peers?.[String(value)]
    return Object.freeze({
      id: value,
      kind: kindOf(value),
      name: known?.name ?? `peer ${value}`,
      verified: false,
      scam: false,
      fake: false,
      input: inputPeerOf(value),
      ...known,
    })
  }

  message(fields = {}) {
    const chatId = BigInt(fields.chatId ?? 2000n)
    const id = fields.id ?? this.nextMessageId++
    const raw = {
      _: 'message',
      id,
      peerId: peerOf(chatId),
      date: fields.date ?? Math.floor(Date.now() / 1000),
      message: fields.text ?? '',
      ...(fields.out ? { out: true } : {}),
      ...(fields.fromId !== undefined ? { fromId: peerOf(fields.fromId) } : {}),
      ...(fields.replyTo !== undefined ? { replyTo: { _: 'messageReplyHeader', replyToMsgId: fields.replyTo } } : {}),
      ...(fields.media ? { media: fields.media } : {}),
      ...(fields.entities ? { entities: fields.entities } : {}),
      ...fields.raw,
    }
    return new Message(raw, this.tg)
  }

  async newMessage(fields = {}) {
    const message = this.message(fields)
    const channel = message.raw.peerId._ === 'peerChannel'
    return this.update({ _: channel ? 'updateNewChannelMessage' : 'updateNewMessage', message: message.raw, pts: 0, ptsCount: 1 })
  }

  async update(update, peers = { users: [], chats: [] }) {
    for (const registration of this.active('interceptUpdate')) {
      if (!registration.types.includes(update._) && !registration.types.includes('*')) continue
      const context = { update }
      let verdict
      try {
        verdict = await this.time(`interceptUpdate ${update._}`, () => registration.fn(context))
      } catch (error) {
        this.fault(`interceptUpdate ${update._}`, error)
        continue
      }
      if (verdict === 'drop') return { delivered: false, update }
      if (verdict !== 'deliver') this.fault(`interceptUpdate ${update._}`, new TypeError("an update interceptor must return 'deliver' or 'drop'"))
      update = context.update
    }
    const run = async (where, call) => {
      try {
        await this.time(where, call)
      } catch (error) {
        this.fault(where, error)
      }
    }
    for (const registration of this.active('onUpdate')) {
      if (registration.types.includes(update._) || registration.types.includes('*')) {
        await run(`onUpdate ${update._}`, () => registration.fn(update, peers))
      }
    }
    if (UPDATE_MESSAGE_KINDS.new.includes(update._) && update.message?._ !== 'messageEmpty') {
      for (const registration of this.active('onNewMessage')) {
        await run('onNewMessage', () => registration.fn(new Message(update.message, this.tg, peers)))
      }
    } else if (UPDATE_MESSAGE_KINDS.edit.includes(update._) && update.message?._ !== 'messageEmpty') {
      for (const registration of this.active('onMessageEdited')) {
        await run('onMessageEdited', () => registration.fn(new Message(update.message, this.tg, peers), null))
      }
    } else if (UPDATE_MESSAGE_KINDS.delete.includes(update._)) {
      const chatId = (update._ === 'updateDeleteChannelMessages') ? (-CHANNEL_SHIFT - BigInt(update.channelId)) : null
      const deleted = { chatId, ids: [...update.messages], messages: update.messages.map(() => null) }
      for (const registration of this.active('onMessageDeleted')) {
        await run('onMessageDeleted', () => registration.fn(deleted))
      }
    }
    return { delivered: true, update }
  }

  async rpc(request, server) {
    const method = request._
    const chain = this.active('interceptRpc').filter((registration) => methodMatches(registration.methods, method))
    const answer = async (req) => {
      const value = (typeof server === 'function') ? await server(req) : server
      if (value === undefined) throw new RpcError(400, 'NOT_MOCKED')
      if (value instanceof Error) throw value
      return value
    }
    const step = async (index, req) => {
      if (index === chain.length) return answer(req)
      const where = `interceptRpc ${method}`
      const context = { request: req, method }
      let forwarded = null
      const next = (replacement) => {
        if (forwarded) throw new TypeError('next() can only be called once')
        forwarded = step(index + 1, (replacement === undefined) ? context.request : replacement)
        forwarded.catch(() => {})
        return forwarded
      }
      let result
      try {
        result = await this.time(where, () => chain[index].fn(context, next))
      } catch (error) {
        if (error instanceof RpcError) throw error
        this.fault(where, error)
        throw new RpcError(400, 'SCRIPT_FAILED')
      }
      if (result instanceof RpcError) throw result
      if (result === undefined && forwarded) return forwarded
      if (result === undefined || result === null) {
        this.fault(where, new TypeError((result === null) ? 'returned null' : 'returned nothing without calling next()'))
        throw new RpcError(400, 'SCRIPT_FAILED')
      }
      return result
    }
    return step(0, request)
  }

  async send(fields = {}) {
    const chatId = BigInt(fields.chatId ?? 2000n)
    const message = {
      kind: 'text',
      text: '',
      chatId,
      chat: this.peerInfo(chatId),
      replyTo: null,
      silent: false,
      scheduleDate: null,
      ...fields,
    }
    for (const registration of this.active('interceptSendMessage')) {
      if (!registration.kinds.includes(message.kind)) continue
      if (!sendMatches(registration.filter, message)) continue
      let verdict
      try {
        verdict = await this.time('interceptSendMessage', () => registration.fn({ message }))
      } catch (error) {
        this.fault('interceptSendMessage', error)
        return { verdict: 'fail', message }
      }
      if (verdict === 'drop' || verdict === 'local') return { verdict, message }
      if (verdict !== 'send') {
        this.fault('interceptSendMessage', new TypeError("an interceptor must return 'send', 'drop' or 'local'"))
        return { verdict: 'fail', message }
      }
    }
    return { verdict: 'send', message }
  }

  async link(url) {
    let link = url
    for (const registration of this.active('interceptLink')) {
      if (registration.pattern) {
        registration.pattern.lastIndex = 0
        if (!registration.pattern.test(link)) continue
      }
      let verdict
      try {
        verdict = await this.time('interceptLink', () => registration.fn({ url: link }))
      } catch (error) {
        this.fault('interceptLink', error)
        return { verdict: 'open', url }
      }
      if (verdict === 'drop') return { verdict: 'drop' }
      if (typeof verdict === 'string' && verdict !== 'open') link = verdict
      else if (verdict !== 'open' && verdict !== undefined && verdict !== null) {
        this.fault('interceptLink', new TypeError("an interceptor returns 'open', 'drop', a new url or nothing"))
        return { verdict: 'open', url }
      }
    }
    return { verdict: 'open', url: link }
  }

  async notification(info = {}) {
    const notification = Object.freeze({
      chatId: info.chatId ?? 2000n,
      kind: info.kind ?? 'message',
      fromId: info.fromId ?? null,
      message: info.message ?? null,
    })
    for (const registration of this.active('interceptNotification')) {
      let verdict
      try {
        verdict = await this.time('interceptNotification', () => registration.fn(notification))
      } catch (error) {
        this.fault('interceptNotification', error)
        return 'show'
      }
      if (verdict === 'drop') return 'drop'
    }
    return 'show'
  }

  async command(name, args = '', context = {}) {
    const registration = this.active('registerCommand').find((item) => item.options.name === name)
    if (!registration) throw new Error(`no command /${name} is registered`)
    const chatId = BigInt(context.chatId ?? 2000n)
    const texts = []
    const result = await this.time(`command /${name}`, () => registration.options.run(args, {
      chat: this.peerInfo(chatId),
      chatId,
      text: `/${name}${args ? ` ${args}` : ''}`,
      setText: (text) => texts.push(text),
      ...context,
    }))
    const text = (result === undefined || result === null) ? null : (typeof result === 'string') ? { text: result, entities: [] } : result
    return { text, setText: texts }
  }

  async action(id, context = {}) {
    const kinds = ['registerMessageAction', 'registerChatAction', 'registerProfileAction', 'registerQuickAction', 'registerButton']
    const registration = this.registrations.find((item) => kinds.includes(item.kind) && !item.disposed && (item.options.id ?? item.options.emoji) === id)
    if (!registration) throw new Error(`no action ${id} is registered`)
    const chatId = BigInt(context.chatId ?? 2000n)
    const full = { chatId, chat: this.peerInfo(chatId), ...context }
    if (registration.options.visible && !registration.options.visible(full)) return { visible: false }
    return { visible: true, result: await this.time('menu item', () => registration.options.onClick(full)) }
  }

  settings(page) {
    const target = page ?? this.active('registerSettings').at(-1)?.page
    if (!target) throw new Error('no settings page is registered')
    return this.pages.get(target).items()
  }

  async fire(kind, ...args) {
    const results = []
    for (const registration of this.active(kind)) {
      results.push(await this.time(kind, () => (registration.fn ?? registration.options?.onClick)(...args)))
    }
    return results
  }

  async idle() {
    await new Promise((resolve) => setImmediate(resolve))
  }

  async fetch(url, init = {}) {
    this.fetches.push({ url: String(url), init })
    const mock = this.options.fetch
    if (!mock) throw new TeleError('network', `fetch(${url}) isn't mocked: pass { fetch } to loadScript`)
    return toResponse(await mock(String(url), init), url)
  }

  async call(request, options) {
    this.calls.push({ request, options })
    const responder = this.options.call
    let answer
    if (typeof responder === 'function') {
      answer = await responder(request, options)
    } else if (responder && Object.hasOwn(responder, request._)) {
      const value = responder[request._]
      answer = (typeof value === 'function') ? await value(request, options) : value
    }
    if (answer === undefined) throw new RpcError(400, 'NOT_MOCKED')
    if (answer instanceof Error) throw answer
    return answer
  }

  record(method, args, value) {
    this.actions.push({ method, args })
    return value
  }

  makeTg() {
    const h = this
    this.pages = new Map()
    const ui = {
      toast: (text, options) => { h.toasts.push({ text, options }) },
      notice: (options) => h.record('ui.notice', [options]),
      settingsPage(options) {
        if (typeof options?.items !== 'function') throw new TypeError('tg.ui.settingsPage({ title, items: () => [...] })')
        const state = { items: options.items, invalidated: 0 }
        const page = Object.freeze({
          title: options.title ?? '',
          invalidate: () => { state.invalidated += 1 },
          dispose: () => { h.pages.delete(page) },
        })
        h.pages.set(page, state)
        return page
      },
      openPage: (page) => h.record('ui.openPage', [page]),
      peer: (options) => Object.freeze({ ...options, type: 'peer' }),
      registerMenuItem: (options) => h.register('registerMenuItem', { options, fn: options?.onClick }),
      registerSettingsEntry: (options) => h.register('registerSettingsEntry', { options, fn: options?.onClick }),
      async openChat(peer, options) { h.record('ui.openChat', [peer, options]) },
      async openProfile(peer) { h.record('ui.openProfile', [peer]) },
      openSettings: (section) => h.record('ui.openSettings', [section]),
      back: () => h.record('ui.back', []),
      current: () => null,
      onChatOpened: (fn) => h.register('onChatOpened', { fn }),
      alert: async (options) => h.record('ui.alert', [options], 'dismissed'),
      confirm: async (options) => h.record('ui.confirm', [options], false),
      prompt: async (options) => h.record('ui.prompt', [options], null),
      chooser: async (options) => h.record('ui.chooser', [options], null),
    }
    for (const type of ELEMENTS) {
      ui[type] = (options = {}) => Object.freeze({ ...((typeof options === 'string') ? { text: options } : options), type })
    }
    const listener = (kind) => (fn) => h.register(kind, { fn })
    const intercept = (kind, field) => (first, second) => {
      const fn = (typeof first === 'function') ? first : second
      const types = (typeof first === 'function') ? ['*'] : [first].flat()
      return h.register(kind, { [field]: types, fn })
    }
    const sendResult = (peer, text) => h.message({ chatId: markedId(peer, h.selfId) ?? 2000n, text: textOf(text), out: true })
    const tg = {
      selfId: h.selfId,
      scriptName: this.definition.name,
      storage: {
        get: (key) => h.storage.has(key) ? structuredClone(h.storage.get(key)) : undefined,
        set: (key, value) => { (value === undefined) ? h.storage.delete(key) : h.storage.set(key, structuredClone(value)) },
        has: (key) => h.storage.has(key),
        delete: (key) => h.storage.delete(key),
        keys: () => [...h.storage.keys()],
        clear: () => h.storage.clear(),
      },
      peers: {
        get: (peer) => h.peerInfo(markedId(peer, h.selfId)),
        get self() { return h.peerInfo(h.selfId) },
        resolve: async (username) => {
          const name = String(username).replace(/^@/, '')
          const found = Object.entries(h.options.peers ?? {}).find(([, peer]) => peer.username === name)
          return found ? h.peerInfo(BigInt(found[0])) : null
        },
      },
      toast: (text, options) => { h.toasts.push({ text, options }) },
      notify: (title, text) => { h.notifications.push({ title, text }) },
      openUrl: (link) => { h.opened.push(link) },
      clipboard: {
        value: '',
        read() { return this.value },
        write(text) { this.value = text },
      },
      randomId: () => h.nextRandom++,
      Message,
      ui,
      call: (request, options) => h.call(request, options),
      resolvePeer: async (peer) => inputPeerOf(markedId(peer, h.selfId)),
      getMe: async () => ({ _: 'user', id: h.selfId, self: true, firstName: 'me' }),
      sendMessage: async (peer, text, options) => h.record('sendMessage', [peer, text, options], sendResult(peer, text)),
      sendMedia: async (peer, media, options) => h.record('sendMedia', [peer, media, options], sendResult(peer, options?.caption ?? '')),
      sendFile: async (peer, data, options) => h.record('sendFile', [peer, data, options], sendResult(peer, options?.caption ?? '')),
      editMessage: async (peer, id, text, options) => h.record('editMessage', [peer, id, text, options], h.message({ id, chatId: markedId(peer, h.selfId), text: textOf(text), out: true })),
      deleteMessages: async (...args) => { h.record('deleteMessages', args) },
      forwardMessages: async (...args) => h.record('forwardMessages', args, []),
      setReaction: async (...args) => { h.record('setReaction', args) },
      readHistory: async (...args) => { h.record('readHistory', args) },
      sendTyping: async (...args) => { h.record('sendTyping', args) },
      setDraft: async (...args) => { h.record('setDraft', args) },
      interceptSendMessage(first, second) {
        const fn = (typeof first === 'function') ? first : second
        const filter = (typeof first === 'function') ? {} : (first ?? {})
        if (typeof fn !== 'function') throw new TypeError('tg.interceptSendMessage(filter?, function)')
        const kinds = (filter.kinds === 'all')
          ? ['text', 'files', 'document', 'photo', 'forward', 'inline', 'rich']
          : [filter.kinds ?? 'text'].flat()
        return h.register('interceptSendMessage', { fn, filter, kinds })
      },
      interceptLink(pattern, fn) {
        return (fn === undefined)
          ? h.register('interceptLink', { fn: pattern })
          : h.register('interceptLink', { fn, pattern })
      },
      interceptNotification: listener('interceptNotification'),
      interceptDrop: listener('interceptDrop'),
      onUpdate: intercept('onUpdate', 'types'),
      interceptUpdate: intercept('interceptUpdate', 'types'),
      interceptRpc: (methods, fn) => h.register('interceptRpc', { methods: [methods].flat(), fn }),
      onNewMessage: listener('onNewMessage'),
      onMessageEdited: listener('onMessageEdited'),
      onMessageDeleted: listener('onMessageDeleted'),
      onUnload: listener('onUnload'),
      onConnectionChange: listener('onConnectionChange'),
      onWake: listener('onWake'),
      decorateMessages: listener('decorateMessages'),
      schedule: (when, fn) => h.register('schedule', { when, fn }),
      registerShortcut: (keys, fn) => h.register('registerShortcut', { keys, fn }),
      registerCommand: (options) => h.register('registerCommand', { options }),
      registerMessageAction: (options) => h.register('registerMessageAction', { options }),
      registerChatAction: (options) => h.register('registerChatAction', { options }),
      registerProfileAction: (options) => h.register('registerProfileAction', { options }),
      registerQuickAction: (options) => h.register('registerQuickAction', { options }),
      registerButton: (options) => h.register('registerButton', { options }),
      registerProfileRow: (options) => h.register('registerProfileRow', { options }),
      registerSettings: (page) => {
        if (!h.pages.has(page)) throw new TypeError('expected a page from tg.ui.settingsPage')
        return h.register('registerSettings', { page })
      },
      connection: () => ({ state: 'connected' }),
      scripts: {
        list: () => [{ id: path.basename(h.file), name: h.definition.name, version: h.definition.version ?? '', running: true, self: true }],
        stats: () => h.stats(),
        emit: (event, data, options) => { h.emitted.push({ event, data, to: options?.to ?? null }); return 0 },
        on: (event, fn) => h.register('scripts.on', { event, fn }),
        expose: (name, fn) => h.register('scripts.expose', { name, fn }),
        call: async (target) => { throw new TeleError('not-found', `${target} isn't running or exposes nothing`) },
      },
    }
    merge(tg, this.options.tg)
    return fallback(tg, 'tg', h)
  }
}

const recorder = (pathName, h) => new Proxy(function () {}, {
  apply(target, self, args) {
    h.unhandled.push({ path: pathName, args })
    const name = pathName.slice(pathName.lastIndexOf('.') + 1)
    return REGISTERS.test(name)
      ? h.register(pathName, { args, fn: args.findLast((arg) => typeof arg === 'function') })
      : undefined
  },
  get(target, prop) {
    return (typeof prop === 'symbol' || prop === 'then') ? undefined : recorder(`${pathName}.${prop}`, h)
  },
})

const fallback = (object, pathName, h) => new Proxy(object, {
  get(target, prop, receiver) {
    if (typeof prop === 'symbol' || prop === 'then' || prop in target) {
      const value = Reflect.get(target, prop, receiver)
      return isPlain(value) ? fallback(value, `${pathName}.${String(prop)}`, h) : value
    }
    return recorder(`${pathName}.${prop}`, h)
  },
})

export async function loadScript(file, options = {}) {
  hook()
  const resolved = (file instanceof URL) ? fileURLToPath(file) : path.resolve(String(file))
  if (/\.m?ts$/i.test(resolved) && !process.features.typescript) {
    throw new Error('this Node can\'t strip TypeScript types: use Node 22.18 or newer, or compile the script with tsc or esbuild first')
  }
  return new Harness(resolved, options).start()
}
