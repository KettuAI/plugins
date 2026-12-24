Send the requests written in your project's .http and .rest files from Kettu, and read what comes back.

What you get
- A panel beside the session with every request of the project, file by file. Click one to open it, or send it from its menu; its status and time stay on the row.
- A page for each request: the body, set out when it is JSON, the headers, and what was sent. Pictures are shown as pictures.
- The same in the Files panel, when you open a .http or .rest file.
- Environments from http-client.env.json and http-client.private.env.json, to pick at the top of the page.
- Variables: @name = value in the file, {{$dotenv NAME}} from a .env file, {{$uuid}}, {{$timestamp}} and the like, and values from an earlier answer, such as {{login.response.body.$.token}} for the request with # @name login. The page asks for those that have no value.
- Forms and uploads: a line such as < ./photo.png sends that file.
- Mention an answer: type @ in the message box and pick it. The agent reads its status, headers and body.
- Two tools for agents: list the requests, and send one. Kettu asks you before an agent uses them, as it does for any tool.

Set it up
1. Write a file such as api.http in your project, with ### between requests. An agent can write it for you.
2. Open HTTP requests from the + menu of the side panel, or from Search.
3. To reach a server on this computer or in your network, enter its address with the port on the plugin's page in the Marketplace, such as http://localhost:3000. Public addresses work right away.

What it may do
It reads files of the project in front, and sends a request only when you or an agent say so, to the address the request names. Nothing goes anywhere else. It cannot change files or run commands. The last 30 answers are kept in memory until Kettu quits.

Keep in mind
- Values from private environment files, .env and secret fields are covered on the page, in mentions and in what an agent gets. The server a request goes to does get them, so read a request before you send it.
- Scripts in a request, between {% and %}, are not run.
- GraphQL, gRPC and WebSocket requests are not supported. An answer that never ends is read for 5 seconds.
