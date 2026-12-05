# RxReality

@AGENTS.md

## Working notes for Claude Code

- Read `AGENTS.md` first: the rules, the verify commands and the quality gate are there and are binding.
- One ticket at a time, each on its own branch `feat/<N>-<slug>` (or `fix/`, `data/`, `docs/`) from `origin/main`, each ending in a PR with `Closes #<N>`. Never commit to `main`.
- The user runs installs, pushes, merges and Discussion/LinkedIn posts. You write code, tests, ticket/commit/PR texts and tell them the exact commands.
- Windows + PowerShell 5.1: no `&&` in PowerShell, no `-AsPlainText`. The Bash tool is Git Bash.
- Before handing over push commands, run `/code-review` on the committed branch and fix what it finds (see AGENTS.md quality gate). CodeRabbit may review the PR afterwards; it is a second pass, not a replacement.
- The page design is the RawWeights design system (`site/includes/brand.css`, a synced dev copy). Do not invent colours.
