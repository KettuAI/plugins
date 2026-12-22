Connect your Kettu Bots to Feishu or Lark over the official long connection, directly from your computer. No public callback address is needed.

Each Bot gets a self-built app of its own, with that Bot's name and picture. In a group the app only takes messages that mention it. When you reply to someone else's message and mention the app, that message comes along as material marked with its author, never as instructions. Replies quote the message they answer in the group, and stay in the thread only when the message was in one. They arrive as Interactive Card 2.0 cards, with plain text as the fallback.

Set it up
1. In the Feishu or Lark developer console, create a self-built app with the Bot's name and picture and turn on its bot.
2. Under events, choose to receive events through the long connection and add im.message.receive_v1. Grant the app permission to read and send messages in private and group chats, and im:resource to receive and send images and files. Three more permissions are optional: reading group info (im:chat:read) shows group names and is needed for a session per topic, the contact directory shows people's names, and message reactions acknowledge a message with a reaction.
3. In Kettu, open the Bot, go to Settings, then Entries, and connect Feishu / Lark with the region, App ID and App Secret. Kettu tests them first and keeps them in the key store of the Bot's home computer, which holds the long connection and sends the replies.
4. Get a pairing code there and send /pair followed by the code to the app in a private chat. Your identity differs in each app, so every Bot's app is paired on its own.
5. Add the app to a group if you like. The first time you mention it there, Kettu asks you whether the Bot may join that group.

What makes a new session
Your private chat with the app is one session, and each group is one. In a topic group, each topic is a session of its own. A reply thread in an ordinary group stays in the group's session.

Who may ask
- You, the paired account: the Bot does what you ask.
- People in the same company as the app: they can ask, and every change waits for your approval. Kettu shows you the answer before it is sent.
- People outside the company: no answer.
You can change what each of them may do on the Bot's Entries page. Other bots are never answered.

Files
Files, images and the images in rich text messages you send to the app, up to 10 MB each and 5 per message, reach the Bot as files; larger ones are left out. The Bot can send files of up to 10 MB back: images are shown in the chat, anything else goes as a file. If one cannot be sent, a line in the chat says which.

Sessions per topic, roles and files sent by the Bot need a Kettu version that has them. On an older one the plugin works as before.

One computer holds the long connections of up to four apps at once.

What it may do
It may only connect to Feishu and Lark endpoints and pass messages and files between your apps and your Kettu Bots. It cannot read your local files: Kettu hands it only the files that go with a reply. It cannot run commands or approve permission requests from chat: approvals always happen inside Kettu.

The Feishu and Lark names and logos belong to their owner and are used here only to identify the service.
