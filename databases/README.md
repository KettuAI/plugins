Look into the PostgreSQL, MySQL and MariaDB databases of your projects without leaving Kettu: tables, their structure and SQL. Your agents can read them too, and never change them.

What you get
- It finds the databases by itself: from addresses such as DATABASE_URL in the .env files of your projects, and from running containers. You can add others in the settings.
- Data: the rows of a table, 100 at a time. Sort by a column, filter with a condition such as total > 100, and click a value to see all of it. From a foreign key you go straight to the row it refers to.
- Structure: columns, defaults, comments, indexes, foreign keys in both directions, conditions, and the definition of a view.
- SQL: write one or more statements, see each result with its time, copy it as CSV, and pick up earlier statements.
- Read-only until you agree: a statement that changes something shows first, with the server it goes to, and runs only after you press the button.
- For agents: three tools to list databases, read their structure and run one statement that only reads. So an agent checks the real columns before it writes a query or a migration.
- In a message, type @ and a table's name to give your agent its structure.

Set it up
Install it and open Databases in the sidebar. It works through the programs you already have: psql and mysql on this computer, or the ones inside the container of the database. If neither is there, the page says what to install.

What it may do
It reads the .env files in the folders of your 15 latest projects to find addresses; it leaves .env.production alone. It runs psql, mysql and docker to ask the databases. A password goes only to these programs, as a variable: never into a command line, a message, or to an agent. It keeps your last 50 statements and what was open last on this computer, and sends nothing anywhere else.

Keep in mind
- What an agent reads goes to its model. By default agents read only databases on this computer; allow all of them or none in the settings. A tunnel to another server counts as this computer.
- Reading runs in a read-only transaction, so the database itself refuses a change. A user of the database that may only read is still the best protection for important data.
- What you agree to runs at once and cannot be taken back here.
- Results are read up to about 4 MB, and the page shows the first 500 rows of a statement.
- For SQLite files there is the plugin SQLite viewer.
