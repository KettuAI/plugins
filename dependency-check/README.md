Shows what your project is built from: which packages have known vulnerabilities, which are out of date, and above all which ones an agent has just added.

What you get
- New in this change: every package this branch brought, compared with the default branch and including what is not committed. It says when a package was first published, under which licence, and what speaks against it: known malware, a vulnerability, a version from the last three days, a package younger than a month, one that its authors gave up, or a name nobody knows.
- Known vulnerabilities: how serious each one is, the version that fixes them all, and through which of your packages it comes in. Click one for its advisories.
- Newer versions of the packages the project asks for itself, with patch, minor and major steps told apart. This is looked up when you ask for it.
- A line under the message box when a turn has added packages, in colour when one needs a look. The check runs by itself after a turn that changed a lock file.
- In the + menu of the message box, "Ask to fix dependencies" writes what was found into your message, ready for the agent.
- Two tools for agents. check_packages looks a package up before it is installed, so that a made-up or abandoned one is noticed first. check_dependencies checks the whole project.

What it reads
Lock files, since only they say which versions are really used: package-lock.json, pnpm-lock.yaml, yarn.lock and bun.lock; uv.lock, poetry.lock, pdm.lock, Pipfile.lock and requirements.txt with exact versions; Cargo.lock, go.mod, Gemfile.lock, composer.lock, packages.lock.json, pubspec.lock and gradle.lockfile. A project may have several. Those in test fixtures and vendored folders are left out.

What it sends, and where
The names and versions of packages go to OSV (api.osv.dev) and to deps.dev (api.deps.dev), two free public services run by Google. Nothing else does: no code, no file names, nothing about you or your project, and no account is needed. Packages from a registry that is not public are not looked up unless you allow it in the settings. Some lock files do not say where a package comes from, so name your private ones there too, such as @acme/*.

What it may do
It reads files and the Git history of your projects, to find the lock files and compare them. It changes nothing and installs nothing.

Keep in mind
- No known vulnerability does not mean that a package is safe. Only what has been published is found.
- A vulnerability in a package does not always reach your project. Read the advisory before you take a large step.
- For PHP and Dart there are vulnerabilities only, without dates, licences and newer versions.
- Git gives very large lock files only in part. Then only what was added to package.json is shown as new, and the page says so.
