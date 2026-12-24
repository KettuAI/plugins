在 Kettu 里处理 Gitee 的 Issue 和 Pull Request。

能做什么
- 会话旁边的面板列出项目仓库的 Issue 和 Pull Request。打开一个可以看正文和评论，也可以关闭 Issue。
- 提及 Issue 或 Pull Request：在输入框里输入 @ 选择一个，智能体会读到标题、状态、标签、作者和正文。
- 引用：回复里的 gitee.com Issue 或 Pull Request 地址会显示成带标题和状态的链接，鼠标指向时显示详情。
- 从当前分支创建 Pull Request。
- 给智能体的工具：列出、读取、创建和更新 Issue，列出、读取和创建 Pull Request，以及发表评论。和其他工具一样，智能体使用前 Kettu 会先问你。

怎么设置
1. 打开一个 Git 远端在 gitee.com 的项目。公开仓库可以直接读取。
2. 要读取私有仓库，或者要创建和评论，请在 gitee.com 的“设置 > 私人令牌”里生成令牌，勾选 issues、pull_requests、notes 和 projects，然后粘贴到 Marketplace 里这个插件的页面。
3. 可以填写一个默认仓库（格式是 owner/repo），用于不在 Gitee 上的项目。

它可以做什么
它只访问 gitee.com，填了令牌时会带上令牌，不访问其他网站。它读取当前项目的远端和分支，用来确定是哪个仓库。只有你提及的内容才会加进消息。它不能运行命令、修改你的文件或推送。

需要留意
- 它能看到和能做的，取决于令牌的权限。没有令牌时，Gitee 每小时只允许少量请求。
- 创建 Pull Request 之前，请先推送分支。
- 只支持 gitee.com，不支持企业自建的 Gitee。

Gitee 标志归其所有者所有，这里仅用于标识该服务。
