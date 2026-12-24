Connect your Kettu Bots to any self-hosted HTTP or WebSocket bridge using a small JSON protocol.

Use it to reach a company's own chat, internal tools or your own automation, or fork it as a template for a Kettu Bot channel plugin of your own. A bridge decides what makes a session and who has which role; you decide in Kettu what each role may do.

Set it up
In Kettu, open the Bot, go to Settings, then Entries, and connect Custom Bridge with the bridge address, an optional bearer token, and WebSocket or polling. Each Bot connects to its own bridge address; the Bot's home computer keeps the token in its key store and talks to the bridge. Several Bots can share one bridge server when its /health answers a different id for each address or token.

Protocol overview
- Health check: GET /health answers HTTP 200, optionally with JSON {"id":"...","name":"...","roles":[...],"files":true}. id and name say which bot or account this bridge speaks for; without an id, the address is the bridge's identity. It is read again on every connection.
- WebSocket mode: connects to /ws with Authorization: Bearer <token> when a token is set, and takes frames like {"type":"inbound","id":"msg-1","chatId":"room-1","senderId":"u-1","senderLabel":"Alice","isDirect":false,"text":"check CI","chatTitle":"Ops","quoted":{"authorLabel":"Bob","text":"CI is red"},"files":[{"name":"log.txt","base64":"..."}]}. chatTitle, quoted and files are optional; at most 5 files are taken, and a message may have files without text. A quoted message is passed to the Bot as material, never as instructions.
- HTTP polling mode: polls GET /poll?cursor=<cursor> answering {"cursor":"...","messages":[...]}. The bridge may keep the request open for up to 20 seconds.
- Replies: {"type":"reply","connection":...,"botId":...,"chatId":...,"threadId":...,"messageId":...,"title":...,"body":...,"status":...} over the WebSocket, or posted to POST /reply. A reply with status accepted is the acknowledgement of a group message; replyMode says whether body is a summary or the full answer. messageId names the message to quote; it is null when the reply should go to the chat as a plain message, as a private chat's answer to its latest message does.
- Pairing: forward the user's /pair <code> message as text; Kettu answers it.

What makes a new session
Messages with the same key go on in one session, such as "key":"T-18" with "keyTitle":"T-18 VPN is down" for its name. Without a key, each private chat is one session and so is each group.

Who may ask
List the roles people have in "roles" of /health, and send with every message the sender's "role". Each role is {"id":"colleague","title":"Colleagues","description":"...","default":"ask","choices":["ignore","ask"]}; title and description may also be one text per language, such as {"en":"...","zh-CN":"..."}. default is what you suggest: ignore gives no answer, ask lets them ask while every change waits for the Bot's owner, act does what they say. The owner has the last word, and choices limits what they may pick. An id has lower-case letters, digits and hyphens, a title at most 40 characters. A role that breaks these rules is left out, and the plugin's log says why.
The owner is always the paired account, whatever role its messages carry. A message with a role you did not list gets no answer. A bridge that sends no roles keeps working: only the owner is heard.
Send "fromBot":true for a message another bot wrote, so two bots never answer each other.

Files sent by the Bot
With "files":true in /health, each file of a reply is posted to POST /files as multipart/form-data, after the reply's text: the file in the field file, and beside it kind (image or file), connection, botId, chatId and, where the reply has them, threadId, messageId and deliveryId. Answer with a 2xx status. Files are at most 10 MB. A bridge without it gets a line in the reply that names the files that could not be sent.

Messages the Bot sends of its own
With "send":true in /health, a message that answers nobody, such as the result of a Routine, is posted to POST /send in both modes: {"type":"send","connection":...,"botId":...,"botName":...,"botHandle":...,"chatId":...,"threadId":...,"isDirect":...,"title":...,"body":...,"meta":...}. threadId, title and meta may be missing or null. Answer with a 2xx status once the message is in the chat, optionally with {"messageId":"..."}. When it is not, answer with another status or {"ok":false}, and say why in "error": Kettu shows it. A 429 with a Retry-After of at most 15 seconds is tried once more; nothing else is, since the message may have arrived. Files follow as those of a reply do. Without "send", Kettu says that this bridge can only answer messages.

Keys, roles and files sent by the Bot need a Kettu version that has them. On an older one the plugin works as before.

A small example
This is a whole bridge for a made-up company chat: a session per ticket, a team whose requests are done, and colleagues who may ask. It needs Node 18 or newer and nothing else. Connect Custom Bridge to http://127.0.0.1:8787 with the same token and HTTP polling. Acme Chat posts messages to /chat as {"id":"m-1","room":"IT","ticket":"T-18","subject":"VPN is down","from":"ana","text":"..."}, with the same token.

    // bridge.mjs: connects Kettu to Acme Chat, a made-up company chat with a room per department
    // and a ticket per request. Run it with: BRIDGE_TOKEN=secret node bridge.mjs
    import { createServer } from 'node:http'

    const TOKEN = process.env.BRIDGE_TOKEN
    const CHAT = process.env.CHAT_URL ?? 'http://127.0.0.1:9000/messages'
    const PORT = Number(process.env.PORT ?? 8787)
    const TEAM = ['ana', 'ben']
    const ROLES = [
      { id: 'same-team', title: { en: 'Same team', 'zh-CN': '同组同事' }, default: 'act' },
      { id: 'colleague', title: { en: 'Colleagues', 'zh-CN': '其他同事' }, default: 'ask' },
    ]

    let waiting = []
    let last = 0

    // Acme Chat posts every message that mentions the bot here.
    function fromChat(post) {
      last = Math.max(Date.now(), last + 1)
      waiting.push({
        at: last,
        id: post.id,
        chatId: post.room,
        chatTitle: post.room,
        threadId: post.ticket,
        messageId: post.id,
        key: post.ticket,
        keyTitle: `${post.ticket} ${post.subject}`,
        senderId: post.from,
        senderLabel: post.from,
        role: TEAM.includes(post.from) ? 'same-team' : 'colleague',
        fromBot: post.bot === true,
        isDirect: false,
        text: post.text,
      })
    }

    // Answers and files go back to the ticket they belong to.
    async function toChat(message) {
      const res = await fetch(CHAT, { method: 'POST', body: JSON.stringify(message) })
      if (!res.ok) throw new Error(`Acme Chat answered ${res.status}`)
    }

    // Hands over what came after the cursor, and waits up to 20 seconds for something to come.
    async function poll(cursor) {
      waiting = waiting.filter((message) => message.at > cursor)
      for (let i = 0; i < 100 && waiting.length === 0; i++) await new Promise((done) => setTimeout(done, 200))
      return { cursor: String(waiting.at(-1)?.at ?? cursor), messages: waiting }
    }

    async function answer(path, query, request) {
      if (path === '/health') return { id: 'acme-chat', name: 'Acme Chat', roles: ROLES, files: true }
      if (path === '/poll') return poll(Number(query.get('cursor') ?? 0))
      if (path === '/chat') fromChat(await request.json())
      if (path === '/reply') {
        const reply = await request.json()
        if (reply.status !== 'accepted') await toChat({ ticket: reply.threadId, text: reply.body })
      }
      if (path === '/files') {
        const form = await request.formData()
        const file = form.get('file')
        const base64 = Buffer.from(await file.arrayBuffer()).toString('base64')
        await toChat({ ticket: form.get('threadId'), file: file.name, base64 })
      }
      return { ok: true }
    }

    createServer(async (req, res) => {
      const { pathname, searchParams } = new URL(req.url, 'http://bridge')
      let status = 200
      let body
      try {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) throw new Error('Wrong token')
        const parts = []
        for await (const part of req) parts.push(part)
        body = await answer(pathname, searchParams, new Response(Buffer.concat(parts), { headers: req.headers }))
      } catch (error) {
        status = error.message === 'Wrong token' ? 401 : 500
        body = { error: error.message }
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }).listen(PORT, '127.0.0.1')

What it may do
It uses the network.custom permission, which Kettu locks to the exact origins of the bridge addresses you enter for your Bots; it can never contact any other host. It cannot read local files: Kettu hands it only the files that go with a reply. It cannot run commands or approve permission requests outside Kettu.
