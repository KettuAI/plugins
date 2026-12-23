Connect your Kettu Bots to Telegram over direct long polling from your computer. No public domain, webhook or cloud relay is needed.

Each Bot gets a Telegram bot of its own, with that Bot's name and picture. In a group the bot only takes messages that mention it, reply to it, or are commands for it, such as /status or /stop. When you reply to someone else's message and mention the bot, that message comes along as material marked with its author, never as instructions. Replies quote the message they answer and stay in its topic.

Set it up
1. In Telegram, ask @BotFather for a new bot with /newbot, give it the Bot's name and picture, and copy its token.
2. In Kettu, open the Bot, go to Settings, then Entries, and connect Telegram with the token. Kettu tests it first and keeps it in the key store of the Bot's home computer, which polls Telegram and sends the replies.
3. Get a pairing code there and send /pair followed by the code to the bot in a private chat. Your Telegram account is the same for every bot, so your other Bots' bots know you without pairing again.
4. Add the bot to a group if you like. The first time you mention it there, Kettu asks you whether the Bot may join that group.

What makes a new session
Your private chat with the bot is one session, and each group is one. In a group with topics, each topic is a session of its own with the topic's name. The General topic counts as the group.

Who may ask
- You, the paired account: the Bot does what you ask.
- Everyone else: no answer. On the Bot's Entries page you can let them ask, with every change waiting for your approval, or let the Bot do what they ask.
Other bots are never answered.

Files
Photos (at their largest size) and documents you send to the bot, up to 10 MB each, reach the Bot as files; larger ones are left out. The Bot can send files of up to 10 MB back: images as photos, anything else as documents. If one cannot be sent, a line in the chat says which.

Topics, roles and files sent by the Bot need a Kettu version that has them. On an older one the plugin works as before.

One Telegram bot can only be polled from one place. If the bot also sends its updates to a webhook or another program, Kettu says so on the Bot's Entries page.

What it may do
It may only reach api.telegram.org over HTTPS and pass messages and files between your Telegram bots and your Kettu Bots. It cannot read your local files: Kettu hands it only the files that go with a reply. It cannot run commands or approve permission requests from Telegram: approvals always happen inside Kettu.

The Telegram name and logo belong to their owner and are used here only to identify the service.
