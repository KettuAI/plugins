Connect your Kettu Bots to any self-hosted HTTP or WebSocket bridge using a small JSON protocol.

Use it to reach internal chat tools, DingTalk, WeCom, Discord, Matrix or your own automation, or fork it as a template for a Kettu Bot channel plugin of your own.

Set it up
In Kettu, open the Bot, go to Settings, then Entries, and connect Custom Bridge with the bridge address, an optional bearer token, and WebSocket or polling. Each Bot connects to its own bridge address; the Bot's home computer keeps the token in its key store and talks to the bridge. Several Bots can share one bridge server when its /health answers a different id for each address or token.

Protocol overview
- Health check: GET /health answers HTTP 200, optionally with JSON {"id":"...","name":"..."} naming the bot or account this bridge speaks for. Without an id, the address is the bridge's identity.
- WebSocket mode: connects to /ws with Authorization: Bearer <token> when a token is set, and takes frames like {"type":"inbound","id":"msg-1","chatId":"room-1","senderId":"u-1","senderLabel":"Alice","isDirect":false,"text":"check CI","chatTitle":"Ops","quoted":{"authorLabel":"Bob","text":"CI is red"},"files":[{"name":"log.txt","base64":"..."}]}. chatTitle, quoted and files are optional; at most 5 files are taken, and a message may have files without text. A quoted message is passed to the Bot as material, never as instructions.
- HTTP polling mode: polls GET /poll?cursor=<cursor> answering {"cursor":"...","messages":[...]}.
- Replies: {"type":"reply","connection":...,"botId":...,"chatId":...,"threadId":...,"messageId":...,"title":...,"body":...,"status":...} over the WebSocket, or posted to POST /reply. A reply with status accepted is the acknowledgement of a group message; replyMode says whether body is a summary or the full answer. messageId names the message to quote; it is null when the reply should go to the chat as a plain message, as a private chat's answer to its latest message does.
- Pairing: forward the user's /pair <code> message as text; Kettu answers it.

What it may do
It uses the network.custom permission, which Kettu locks to the exact origins of the bridge addresses you enter for your Bots; it can never contact any other host. It cannot read local files, run commands, or approve permission requests outside Kettu.
