Connect your Kettu Bots to Feishu or Lark over the official long connection, directly from your computer. No public callback address is needed.

Each Bot gets a self-built app of its own, with that Bot's name and picture. A private message to the app goes to that Bot's private chat in Kettu, and each group the app is in becomes a chat of its own. In a group the app only takes messages that mention it. When you reply to someone else's message and mention the app, that message comes along as material marked with its author, never as instructions. Replies quote the message they answer in the group, and stay in the thread only when the message was in one. They arrive as Interactive Card 2.0 cards, with plain text as the fallback.

Set it up
1. In the Feishu or Lark developer console, create a self-built app with the Bot's name and picture and turn on its bot.
2. Under events, choose to receive events through the long connection and add im.message.receive_v1. Grant the app permission to read and send messages in private and group chats. Reading group info, the contact directory and message reactions is optional: it lets the Bot see group names and people's names, and acknowledge a message with a reaction.
3. In Kettu, open the Bot, go to Settings, then Entries, and connect Feishu / Lark with the region, App ID and App Secret. Kettu tests them first and keeps them in the key store of the Bot's home computer, which holds the long connection and sends the replies.
4. Get a pairing code there and send /pair followed by the code to the app in a private chat. Your identity differs in each app, so every Bot's app is paired on its own.
5. Add the app to a group if you like. The first time you mention it there, Kettu asks you whether the Bot may join that group.

Files, images and the images in rich text messages you send to the app, up to 10 MB each and 5 per message, reach the Bot as files; larger ones are left out. One computer holds the long connections of up to four apps at once.

What it may do
It may only connect to Feishu and Lark endpoints and pass messages between your apps and your Kettu Bots. It cannot read local files, run commands, or approve permission requests from chat: approvals always happen inside Kettu.

The Feishu and Lark names and logos belong to their owner and are used here only to identify the service.
