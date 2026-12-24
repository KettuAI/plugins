Opens JSON and log files in Kettu the way they are easiest to read: JSON as a tree or a table, logs by their entries, with filters for what matters.

What you get for JSON
- A tree you can open and close, with a search through keys and values that shows only what matches.
- A table for every list of objects: sort by a column, find rows, and go from a cell to its place in the tree.
- The path of a value, such as $.orders[3].customer, to copy with one click, and the value itself.
- JSON inside a text opens as JSON of its own, and a number that is a time shows the date.
- Numbers stay as they are written, however long. Comments and trailing commas are fine, and a damaged file shows what comes before the mistake and where it is.
- JSON Lines, with one value on each line, are read line by line, so one bad line hides nothing.

What you get for logs
- Errors, warnings, info and debug counted, and shown alone with a click. Stack traces stay with the entry they belong to.
- A filter for words, "a phrase", -without, or a regular expression, and a way back to what happened around an entry.
- The colors of a terminal, and logs written as JSON in readable lines.
- When a program writes on, the view follows and keeps your filter.

Setup
None. Open a .json, .jsonl or .log file in the Files panel and pick "Tree and table" or "Log" in the menu at its top. Kettu remembers the choice for files of that kind.

What it may do
It reads the file you open and nothing else. It never writes to a file, keeps nothing, and sends nothing anywhere.

Keep in mind
- It is for reading. To change a file, pick "Kettu" in the same menu.
- JSON opens up to 64 MB. Of a longer log or JSON Lines file the end is read first, and you can read more from before, up to 64 MB.
- The level of a log entry is told from how common loggers write it. A program with a way of its own may show under Other.
- Files over 1 MB need Kettu 0.1.103 or newer and a folder that is one of your projects.
- The phone apps show the text without the tree and the filters.
