# Changelog draft: a backup model for Pocket Agents

For `CHANGELOG.md`. The version, date and build number are set at release.

## [x.y.z] — YYYY-MM-DD · build N

- **A backup model for Pocket Agents.** When an agent's assignment run can't start or its model fails, Pocket can run the same event once more on a second model. It is the same assignment, standing instructions, folder and access.
- **Off until you turn it on:** Settings → Unattended work → *Backup model for agents*.
- **Every agent gets a default.** A Claude agent falls back to the newest GPT Astra, and a Codex agent to the newest Opus. In the agent's settings, **Backup model** lets you choose another or switch it off. OpenRouter agents have no default.
- **A usage limit no longer means waiting** for an agent that has a backup: the backup starts at once.
- **Careful about doing things twice.** When the first run failed partway, the backup is told to check what was already done before it sends, pays, deletes or changes anything. It does not run after you stop a run or deny an approval.
- **You hear how it ended.** A push says it finished on the backup, or why it did not finish. Run rows name the model and say what happened.
- Not changed: your chats with agents and job keys have no backup. With the setting off, runs, pushes and pauses work as before.
- Worth knowing: when a backup runs, the task and any email or webhook text go to the backup's provider, with the agent's access, Full access included. It counts toward your daily limit of unattended replies and obeys Pause all, the plan ceilings and the longest unattended reply.
- For agents: `pocket-agent create`, `update` and `propose-change` take `--backup off|default`, `--backup-engine`, `--backup-model` and `--backup-effort`, and `show` prints a `Backup:` line.
- For operators: `POCKET_AUTOMATION_AGENT_BACKUP` presets the setting.
- Migration: none. An agent's profile gains up to four optional backup fields. An older release ignores them, and drops them when that agent is next saved.
- Tests: `test/agent-backup.test.mjs`, `test/agent-backup-store.test.mjs`, `test/agent-backup-cli.test.mjs` and `test/agent-backup-browser.mjs`.
