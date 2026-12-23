用一套简单的 JSON 协议，把你的 Kettu Bot 接到你自己搭的 HTTP 或 WebSocket 桥接服务。

你可以用它接入公司自己的聊天工具、内部系统或自动化脚本，也可以拿它当模板，写自己的渠道插件。什么算一个新会话、谁是什么身份，由桥接服务决定；每种身份能做什么，由你在 Kettu 里决定。

怎么设置
在 Kettu 里打开 Bot，进入 设置 › 入口，填桥接服务地址、可选的 Token，选 WebSocket 或轮询，连接自定义桥接。每个 Bot 连接自己的桥接地址；Token 存在 Bot 所在电脑的钥匙串里，由那台电脑和桥接服务通信。让 /health 对每个地址或 Token 答出不同的 id，几个 Bot 就能共用一个桥接服务。

协议
- 检查：GET /health 返回 HTTP 200，可以带 JSON {"id":"...","name":"...","roles":[...],"files":true}。id 和 name 说明这个桥接代表哪个机器人或账号；没有 id 时用地址区分。每次连接都会重新读取。
- WebSocket：连接 /ws，设了 Token 时带上 Authorization: Bearer <token>，接收这样的消息：{"type":"inbound","id":"msg-1","chatId":"room-1","senderId":"u-1","senderLabel":"Alice","isDirect":false,"text":"check CI","chatTitle":"Ops","quoted":{"authorLabel":"Bob","text":"CI is red"},"files":[{"name":"log.txt","base64":"..."}]}。chatTitle、quoted 和 files 可以不写；最多收 5 个文件，消息可以只有文件没有文字。引用的消息只作为资料交给 Bot，不会被当成指令。
- HTTP 轮询：请求 GET /poll?cursor=<cursor>，返回 {"cursor":"...","messages":[...]}。没有新消息时，可以让请求最多等 20 秒。
- 回复：通过 WebSocket 发送，或 POST 到 /reply：{"type":"reply","connection":...,"botId":...,"chatId":...,"threadId":...,"messageId":...,"title":...,"body":...,"status":...}。status 为 accepted 表示群里的消息已收到；replyMode 说明 body 是摘要还是完整回答。messageId 是要引用的消息；为 null 时直接发到聊天里，例如私聊里回答最新一条消息时。
- 绑定：把用户发的 /pair <code> 原样作为文字转发，由 Kettu 回答。

什么时候是新会话
key 相同的消息在同一个会话里继续，例如 "key":"T-18"，再用 "keyTitle":"T-18 VPN 连不上" 给会话起名。没有 key 时，每个私聊是一个会话，每个群是一个会话。

谁能叫它
在 /health 的 roles 里列出有哪些身份，每条消息用 role 写明发送者是哪种。一个身份写成 {"id":"colleague","title":"其他同事","description":"...","default":"ask","choices":["ignore","ask"]}；title 和 description 也可以按语言写，如 {"en":"...","zh-CN":"..."}。default 是你建议的做法：ignore 不回应；ask 可以提问，每次改动都要 Bot 的主人同意；act 照他说的做。最后由主人决定，choices 限定主人能选哪些。id 只能用小写字母、数字和连字符，title 最多 40 个字符。不合要求的身份会被略过，原因写在插件日志里。
主人始终是绑定的账号，不管消息里写的是什么身份。消息里的身份没有列出过，就不回应。不发身份的桥接照常可用：只听主人的。
别的机器人发的消息请带上 "fromBot":true，免得两个机器人互相回答。

Bot 发文件
/health 里写了 "files":true 时，回复里的每个文件会在文字之后以 multipart/form-data 发到 POST /files：文件在 file 字段里，旁边是 kind（image 或 file）、connection、botId、chatId，以及回复里有的 threadId、messageId 和 deliveryId。收到后返回 2xx。文件不超过 10 MB。没有写 files 的桥接，回复里会有一行写明哪些文件没发出去。

按 key 分会话、身份和 Bot 发文件需要支持这些功能的 Kettu 版本；旧版本上插件照原来的方式工作。

一个小例子
这是一个完整的桥接服务，接的是一个虚构的公司聊天工具：每张工单一个会话，同组同事说的直接做，其他同事可以提问。只需要 Node 18 或更新版本。在自定义桥接里填 http://127.0.0.1:8787 和同一个 Token，选 HTTP 轮询。Acme Chat 用同一个 Token 把消息发到 /chat，格式是 {"id":"m-1","room":"IT","ticket":"T-18","subject":"VPN 连不上","from":"ana","text":"..."}。

    // bridge.mjs：把 Kettu 接到 Acme Chat，一个虚构的公司聊天工具：每个部门一个房间，每件事一张工单。
    // 运行：BRIDGE_TOKEN=secret node bridge.mjs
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

    // Acme Chat 把每条 @ 机器人的消息发到这里。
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

    // 回答和文件发回对应的工单。
    async function toChat(message) {
      const res = await fetch(CHAT, { method: 'POST', body: JSON.stringify(message) })
      if (!res.ok) throw new Error(`Acme Chat answered ${res.status}`)
    }

    // 交出游标之后的消息；没有新消息时最多等 20 秒。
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

它能做什么
它使用 network.custom 权限，Kettu 只允许它访问你为 Bot 填写的桥接地址，访问不了其他任何地方。它读不到你电脑上的文件，Kettu 只把随回复发出的文件交给它。它不能运行命令，也不能在 Kettu 之外批准权限请求。
