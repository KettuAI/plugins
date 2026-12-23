把你的 Kettu Bot 接到 Discord。由你的电脑直接连接 Discord 官方长连接，不需要公网地址、Webhook 或云端中转。

每个 Bot 用一个自己的 Discord 机器人，有自己的名字和头像。在服务器的频道或子区里，只有 @ 它、回复它，或发给它的命令（如 /status、/stop）才会被处理。你回复别人的消息并 @ 机器人时，那条消息会作为资料一起带上并注明是谁写的，不会被当成指令。机器人的回复会引用原消息，并留在原来的子区里。

怎么设置
1. 在 Discord 开发者后台建一个应用，起好名字、设好头像。在 Bot 页打开 Message Content Intent，复制 Bot Token。
2. 在 OAuth2 URL Generator 里选 bot，勾上 View Channels、Send Messages、Send Messages in Threads、Attach Files、Read Message History 和 Add Reactions，用生成的链接把机器人邀请进服务器。
3. 在 Kettu 里打开 Bot，进入 设置 › 入口，用这个 Token 连接 Discord。Kettu 会先测试，再把它存进 Bot 所在电脑的钥匙串，由那台电脑收发消息。
4. 在那里拿一个绑定码，私信机器人发送 /pair 加绑定码。你的 Discord 账号对所有机器人都一样，其他 Bot 的机器人不用再绑定。
5. 想在哪个频道用就在哪里 @ 它。第一次时，Kettu 会问你要不要让 Bot 进这个频道。

什么时候是新会话
你和机器人的私信是一个会话，每个频道是一个会话。每个子区，以及论坛频道里的每个帖子，各是一个会话，名字就是子区名。

谁能叫它
- 你（绑定的账号）：说什么做什么。
- 其他人：不回应。你可以在 Bot 的“入口”页改成让他们提问（每次改动都要你同意），或者直接照做。
其他机器人和 Webhook 的消息一律不回应。

文件
你发给机器人的附件，每个不超过 10 MB、每条最多 5 个，都会交给 Bot，更大的会略过。Bot 也能以附件发回不超过 10 MB 的文件，这需要 Attach Files 权限。有文件没发出去时，频道里会写明是哪个。

按子区分会话、身份和 Bot 发文件需要支持这些功能的 Kettu 版本；旧版本上插件照原来的方式工作。

一台电脑最多同时连接四个机器人。

它能做什么
它只能访问 Discord 的 API、长连接和附件地址，在你的 Discord 机器人和 Kettu Bot 之间传消息和文件。它读不到你电脑上的文件，Kettu 只把随回复发出的文件交给它。它不能运行命令，也不能在 Discord 里批准权限请求，批准只在 Kettu 里进行。

Discord 的名称和标志归其所有者，这里仅用来指明服务。
