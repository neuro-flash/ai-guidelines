# Setup

Keep one checkout per developer. Use the same checkout for all clients. Adapt paths and quoting to the local shell. Never delete or reset existing files.

## Install or update

If `~/.nf-ai-guidelines` is absent, clone the public repository. SSH also works if configured.

```sh
git clone --branch main https://github.com/neuro-flash/ai-guidelines.git "$HOME/.nf-ai-guidelines"
```

For an existing directory, check that it is the root of a clean checkout of this repository on `main`. Check the origin URL and any local commits before running setup. Stop on conflicts or local edits. For an older non-Git installation, preserve it as a separate backup before cloning. Keep custom instructions.

```sh
git -C "$HOME/.nf-ai-guidelines" pull --ff-only --quiet origin main
```

Keep using the last successful checkout when offline. Report an update failure. The following hooks only refresh an existing installation. Use a single refresh method per client.

## Claude Code

Add a `SessionStart` hook to `~/.claude/settings.json`. It updates the checkout and adds the files to the context of every session:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "d=\"$HOME/.nf-ai-guidelines\"; if [ -e \"$d/.git\" ] && [ \"$(git -C \"$d\" branch --show-current)\" = main ] && [ -z \"$(git -C \"$d\" status --porcelain)\" ]; then git -C \"$d\" pull --ff-only --quiet origin main; fi; for f in GLOBAL go typescript; do cat \"$d/$f.md\"; echo; done"
          }
        ]
      }
    ]
  }
}
```

Merge it into existing `hooks` if there are any, replacing the hook of an older setup. Don't additionally import the files in `CLAUDE.md`, or they're loaded twice.

## Other AI clients

1. If the client has session start hooks, run the update command there.
2. Without hooks, use the client's global instructions to refresh once per session. If the client cannot run shell commands, refresh manually.
3. Merge these instructions into the client's user settings (for example `~/.codex/AGENTS.md` or `~/.gemini/GEMINI.md`). Keep unrelated settings. Skip the update instruction when a hook already handles it.

   ```
   Always follow ~/.nf-ai-guidelines/GLOBAL.md. At the start of every session, read it.
   Before reading, update the clean main checkout using the fast-forward command in
   ~/.nf-ai-guidelines/SETUP.md if shell access is available.
   For local reviews read ~/.nf-ai-guidelines/skills/local-review/SKILL.md.
   For neuroflash PR titles and descriptions read ~/.nf-ai-guidelines/skills/nf-pr/SKILL.md.
   ```

   If the client supports file imports (e.g. Gemini CLI: `@~/.nf-ai-guidelines/GLOBAL.md`), use an import instead. It's more reliable than asking the AI to read the file, but a refresh only applies from the next session on.

When a new file is added to this repo that must be loaded in every session, add it to the Claude Code hook above.

## Pull request skills

After setting up the checkout above, run this once per developer in a shell with Node.js 22+, Git 2.41+, npm and GitHub CLI signed in to github.com.

```sh
node "$HOME/.nf-ai-guidelines/setup-review.mjs"
```

For a client without these skill folders, use the global instructions above and add `--no-links` to the setup and check commands. This installs the same review tools without creating links. For clients with a custom skill directory you can also link the two skill folders there. Avoid duplicate registrations. If the agent cannot start reviewers, see the headless options in the skill. Report a missing review capability before running a review.

Restart the client. Try "Review this PR and show the draft" with a PR URL, "Review my commits before I push" or "Draft the title and description for this PR".

- [local-review](skills/local-review/SKILL.md) reviews committed changes, records a local git note and previews GitHub comments. [nf-pr](skills/nf-pr/SKILL.md) formats neuroflash PRs. Publishing requires explicit approval.
- The command links both skills into `~/.claude/skills` and `~/.agents/skills`. The usual guidelines pull updates both. Other clients can read the files by absolute path. Keep the checkout in place. If a client has cached an old version, restart it.
- The script recognizes the original unmodified team ZIP by its content, moves it into the client's `skill-backups` directory and prints the backup path. For any other existing copy it stops before changing skills. Inspect the differences first. Rerun with `--migrate` to back up and link all conflicting copies. Local edits stay in the backups. To revert, move the new links aside and move the backups back. Project copies and explicit project paths still need separate review.
- The script reuses ocr 1.14.5 or installs it privately with npm under `~/.nf-review/1.14.5`. It downloads the matching delegate instructions from the upstream release and checks their SHA-256. Existing global tools and shell profiles stay unchanged. Run the same command with `--check` to verify setup without installing anything. Rerun setup after a tool pin change.
- No project files or hooks are needed. Existing rules and hooks still apply. To learn from answered reviews, ask "Learn local review rules from this repository's Greptile comments". This reads the comment history once per request. [Learning rules](skills/local-review/learn-rules.md) explains the minimum sample, local cache and optional sharing.
