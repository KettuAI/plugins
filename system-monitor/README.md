See how busy the computer Kettu runs on is, and which program holds a port.

What you get
- Overview: processor, memory, swap and disks, with a chart of the last minutes.
- Ports: every port a program waits on, with the program, its folder, and whether it is open to the network or to this computer only. Open it in the browser, or stop the program that holds it.
- Processes: what uses the most processor time and the most memory. Stop one, and force it only if it does not end by itself.
- A page in the sidebar, a panel beside the session, and a widget for the menu bar panel.

Handy when a dev server says its port is taken, when an agent left a server running, or when the fans spin up and you wonder why.

Set it up
Install it and open System monitor in the sidebar. There is nothing to set.

What it may do
It runs the tools your system comes with to read the load, the processes and the ports: ps, lsof, df and similar on macOS and Linux, PowerShell on Windows. It stops a process only when you ask it to and confirm. It reaches no website and keeps nothing.

Keep in mind
- It shows the computer Kettu runs on. When you use Kettu from another device, that is not the device in your hand.
- It reads while it is on screen, not all the time.
- Programs of other users and of the system may be missing or cannot be stopped, because the system does not allow it.
- Kettu's own process and those it runs in are marked, and cannot be stopped here.
