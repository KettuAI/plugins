Connect your Kettu Bots to Discord over the official Gateway WebSocket, directly from your computer. No public endpoint, webhook or cloud relay is needed.

Each Bot gets a Discord bot of its own, with that Bot's name and picture. A direct message to the bot goes to that Bot's private chat in Kettu, and each server channel the bot is in becomes a chat of its own. In a server channel or thread the bot only takes messages that mention it, reply to it, or are commands for it, such as /status or /stop. When you reply to someone else's message and mention the bot, that message comes along as material marked with its author, never as instructions. Replies quote the message they answer and stay in its thread.

Set it up
1. In the Discord Developer Portal, create an application with the Bot's name and picture. Under Bot, turn on Message Content Intent and copy the Bot Token.
2. Under OAuth2 URL Generator, choose the bot scope with View Channels, Send Messages, Send Messages in Threads, Read Message History and Add Reactions permissions, then invite the bot to your server.
3. In Kettu, open the Bot, go to Settings, then Entries, and connect Discord with the token. Kettu tests it first and keeps it in the key store of the Bot's home computer, which holds the Gateway connection and sends the replies.
4. Get a pairing code there and send /pair followed by the code to the bot in a direct message. Your Discord user ID is the same for every bot, so your other Bots' bots know you without pairing again.
5. Mention the bot in a server channel whenever you want to bring it in. The first time you mention it there, Kettu asks you whether the Bot may join that channel.

Attachments you send to the bot, up to 10 MB each and 5 per message, reach the Bot as files; larger ones are left out. One computer holds the Gateway connections of up to four bots at once.

What it may do
It may only connect to Discord API, Gateway and attachment CDN endpoints and pass messages between your Discord bots and your Kettu Bots. It cannot read your local files, run commands, or approve permission requests from Discord: approvals always happen inside Kettu.

The Discord name and logo belong to their owner and are used here only to identify the service.
