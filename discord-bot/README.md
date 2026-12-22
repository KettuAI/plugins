Connect your Kettu Bots to Discord over the official Gateway WebSocket, directly from your computer. No public endpoint, webhook or cloud relay is needed.

Each Bot gets a Discord bot of its own, with that Bot's name and picture. In a server channel or thread the bot only takes messages that mention it, reply to it, or are commands for it, such as /status or /stop. When you reply to someone else's message and mention the bot, that message comes along as material marked with its author, never as instructions. Replies quote the message they answer and stay in its thread.

Set it up
1. In the Discord Developer Portal, create an application with the Bot's name and picture. Under Bot, turn on Message Content Intent and copy the Bot Token.
2. Under OAuth2 URL Generator, choose the bot scope with View Channels, Send Messages, Send Messages in Threads, Attach Files, Read Message History and Add Reactions permissions, then invite the bot to your server.
3. In Kettu, open the Bot, go to Settings, then Entries, and connect Discord with the token. Kettu tests it first and keeps it in the key store of the Bot's home computer, which holds the Gateway connection and sends the replies.
4. Get a pairing code there and send /pair followed by the code to the bot in a direct message. Your Discord user ID is the same for every bot, so your other Bots' bots know you without pairing again.
5. Mention the bot in a server channel whenever you want to bring it in. The first time you mention it there, Kettu asks you whether the Bot may join that channel.

What makes a new session
Your direct messages with the bot are one session, and each channel is one. Each thread, and each post in a forum channel, is a session of its own with the thread's name.

Who may ask
- You, the paired account: the Bot does what you ask.
- Everyone else: no answer. On the Bot's Entries page you can let them ask, with every change waiting for your approval, or let the Bot do what they ask.
Other bots and webhooks are never answered.

Files
Attachments you send to the bot, up to 10 MB each and 5 per message, reach the Bot as files; larger ones are left out. The Bot can send files of up to 10 MB back as attachments, which needs the Attach Files permission. If one cannot be sent, a line in the channel says which.

Sessions per thread, roles and files sent by the Bot need a Kettu version that has them. On an older one the plugin works as before.

One computer holds the Gateway connections of up to four bots at once.

What it may do
It may only connect to Discord API, Gateway and attachment CDN endpoints and pass messages and files between your Discord bots and your Kettu Bots. It cannot read your local files: Kettu hands it only the files that go with a reply. It cannot run commands or approve permission requests from Discord: approvals always happen inside Kettu.

The Discord name and logo belong to their owner and are used here only to identify the service.
