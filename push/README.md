Get the Kettu notices you pick on your phone or in your group chat, through the push service you already use.

What you get
- Seven places to send to: ServerChan (Turbo and ServerChan 3), Bark (also on a server of your own), PushPlus, a WeCom group robot, a DingTalk group robot (with or without a signing secret), a Slack incoming webhook, and a webhook of your own.
- Each place is a channel of its own. Send permission requests to your phone and finished turns to a group, for example.
- Your own webhook can get JSON, a form, plain text or a GET request, with the address and the body as you write them.
- A page that shows which services are set up, with a test notice for each.

Set it up
1. Install the plugin and fill in the service you use on its page in the Marketplace. For ServerChan it is the SendKey, for Bark the device key, for PushPlus the token, and for a group robot its webhook address. Leave the others empty.
2. On the same page, choose which kinds of notices go to that service: permission requests, a turn that ended, errors, routines and plan limits. None go until you choose.
3. Open Services and send a test notice.

Your own webhook
In the address and the body, {{title}}, {{text}} and {{kind}} stand for the notice and {{secret}} for the secret you entered. With an empty body it sends title, text and kind. A body for a Discord webhook, for example, is {"content": "{{title}}\n{{text}}"}.

What it may do
It reads the words of the notices you send, such as a session's title or the command a permission request asks for, and sends them to the services you set up. It may reach the addresses of those services, and the server and webhook you enter. It does not run commands and cannot read your files. Keys and webhook addresses are kept as secrets on your computer.

Keep in mind
- The notices go through the service you choose, which can read them. In a group chat, everyone in the group sees them.
- Long notices are cut to what the service takes, and say so.
- The free plans of these services have limits of their own, such as a number of messages a day. When a service refuses a notice, the plugin's page says why.

The names and logos of the services belong to their owners and are used here only to identify them.
