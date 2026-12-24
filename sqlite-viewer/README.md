Open SQLite databases right in Kettu: browse the tables, find rows and see the structure.

What you get
- The tables and views of a database, with the number of rows, and their rows page by page, also in tables with millions of them.
- Search in a table, and click a value to read all of it and copy it.
- The structure: columns, types, keys, indexes, triggers, and the statements that made them.
- The newest changes too: what a running app has written to the -wal file beside the database is read along.

Set it up
Install it and open a .db, .db3, .sqlite, .sqlite3, .sdb or .s3db file in the Files panel. When Kettu shows its own view first, as it does for files over 1 MB, choose SQLite in the menu at the top of the file.

What it may do
It reads the database file you open, and the -wal file beside it. It never writes to them, so it cannot change or lock your data. It needs no program on your computer, runs no commands and reaches no website.

Keep in mind
- It is for looking, not for changing, and it runs no SQL of your own. Ask your agent for that.
- The rows of a view are not shown, only its statement, since a view has no rows of its own.
- An encrypted database cannot be read.
- In a session that works in its own worktree, a file over 1 MB can only be opened from the project itself.
