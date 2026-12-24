Work with the issues of Jira from Kettu, on Jira Cloud or on a server of your own.

What you get
- A panel beside the session. At the top is the issue your branch is named after, such as fix/SHOP-12-total. Below are the issues assigned to you by how far they are, the current sprint, the open issues of the project, a search that takes words, a key or JQL, and your projects.
- A page for each issue with its fields, description, related issues and comments. Move it to another status, take it over, or write a comment in Markdown.
- Start a session on an issue: a new session begins in the project you have open, with the issue as its first message.
- New issues, with a type and a description in Markdown.
- Mention one: type @ in the message box and pick it. The agent reads its fields, text and comments.
- References: an atlassian.net address of an issue in a reply is drawn as a link with its title and status.
- Tools for agents: search, read, create, change and move issues, and add a comment. Kettu asks you before an agent uses them, as it does for any tool.
- Markdown on both sides: what agents write becomes Jira's own markup, with code, tables and lists, and what they read is Markdown.

Set it up
1. Enter the address of your Jira on the plugin's page in the Marketplace, such as https://your-team.atlassian.net or that of your own server. An address in your own network works.
2. Jira Cloud: enter the email address of your account, and an API token without scopes from id.atlassian.com under Security.
3. Your own server, version 8.14 or later: enter a personal access token from your profile, and leave the email address empty. On an older one, enter your user name and your password in their place.
4. Open Jira in the sidebar or beside a session, and pick a project under Projects. It is remembered for the project you have open in Kettu.

What it may do
It talks to the one Jira you entered, and your token goes nowhere else. It reads the branch of the project in front to find its issue, and the folder of the project to start a session there. It starts a session only when you press the button, and adds to a message only what you mention. It cannot run commands or change your files.

Keep in mind
- It sees and does what your account may.
- The title, text and comments of an issue go to the agent you mention it to. They are marked as written by others.
- Pictures and other attachments are named and not shown.
- When Jira asks for more fields to create or move an issue, it says which. Fill them in there.
- Addresses of your own server are not drawn as links with a title; mentions and tools do work with them.

Jira is a trademark of Atlassian. The name is used here only to identify the service.
