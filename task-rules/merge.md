**Merge your own pull request once its checks pass.** That means all of this:

- Something really tested it: the pull request's checks on GitHub ran and are all green (`gh pr checks <link> --watch`), or, in a repo without them, the project's own tests ran here and passed. With neither, leave it open.
- The project's CLAUDE.md doesn't say that the user merges. Where it does, ask in this session once the checks are green: `{{rc}} task stuck {{id}} "<merge what?>"`, then `AskUserQuestion` with what the change does for the user and what wasn't tried. On a yes, `{{rc}} task start {{id}}`, and you merge it.
- It merges without conflicts, into the branch the task started from.

Otherwise leave the pull request open and use `{{rc}} task review`, with the reason in the note. If merging is refused, don't look for a way around it: use `review`.
