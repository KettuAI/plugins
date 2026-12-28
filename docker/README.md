See the Docker containers of the computer Kettu runs on, follow what they write, and start, stop or clean them up.

What you get
- Containers: all of them by project, with their state, ports, processor time and memory. One that ended with an error shows its exit code.
- A page for each: its last log lines, ports, volumes and when it started. Start, stop, restart or remove it, open its port in the browser, or start and stop its whole compose project.
- Live logs: lines come in as they are written. Show only those with a word, show the times, and see warnings and errors marked.
- Images and disk use: what images, volumes and the build cache take, what uses them, and buttons to free up space.
- In a message, type @ and a container's name to give your agent its state and its last 200 log lines.
- A page in the sidebar, and a panel beside the session.

Handy when an agent started a database or a server for you, when a service does not come up and you want its log in the message, or when the disk is full of old images.

Set it up
Install it and open Docker in the sidebar. It finds the docker command of Docker Desktop, OrbStack, your system, or a running WSL 2 distribution on Windows by itself. If you want a specific binary or WSL 2 distribution, configure it in the settings.

What it may do
It runs the docker command: to list and read while a page of it is open or while you search with @, and to start, stop or remove something only when you press the button for it. It asks first before it stops or removes anything. It opens a container's port in your browser when you ask it to, and adds a container's log to a message only when you pick it. It never reads the environment variables of a container, sends nothing anywhere and keeps nothing.

Keep in mind
- Logs may hold private data. Look at them before you hand them to an agent.
- It shows the containers of the computer Kettu runs on. When you use Kettu from another device, a port opens only on that computer.
- An image or volume in use cannot be removed. A deleted volume does not come back.
- It uses the Docker context that is set on the computer.
- Docker has to be running; the page says so when it is not, and fills by itself once it is.
