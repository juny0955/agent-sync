# Agent Sync

**English** · [한국어](README.ko.md) · [Plugin overview](OVERVIEW.md)

Sync Paseo agent profiles across hosts using a private Git repository. For example, you can keep all your profiles on a laptop and sync only the Developer profile to a VPS. Review changes before applying them, or enable automatic sync on each host.

[Install](#install) · [Connect a repository](#connect-a-repository) · [Choose profiles](#choose-profiles-per-host) · [Troubleshooting](#troubleshooting)

![Agent Sync showing three selected profiles and where each profile is available](assets/profiles-en.png)

## Requirements

Check these requirements on **each host** running a Paseo daemon.

- Paseo 0.23.0 or later. Check with `paseo --version`.
- Git and [non-interactive authentication](#git-authentication) with read and write access to the profile repository.
- The `daemon.manage` permission to use Agent Sync.

Create a separate **private repository** for your profiles. This public repository contains the plugin code. Your profiles can include system prompts and notes that anyone with access to the profile repository can read.

> [!WARNING]
> Paseo plugins run without a sandbox and have the daemon user's permissions. Review the code before installing.

## Install

In **Settings → Plugins**, turn on **Enable plugins**. On a headless host, set `"pluginsEnabled": true` at the top level of the daemon's `config.json` (usually `~/.paseo/config.json`), then run `paseo reload --json`. This enables all installed plugins unless you have disabled them individually.

Run these commands on each host to install [v0.2.1](https://github.com/juny0955/paseo-sync/releases/tag/v0.2.1) and check its status.

```sh
paseo plugin install github:juny0955/paseo-sync --ref v0.2.1
paseo plugin ls paseo-sync
```

For a laptop and a VPS, run the commands on your laptop, then SSH into the VPS and repeat them as the user running the daemon. Each host has its own installation and settings.

If your CLI already connects to a remote daemon, you can target it directly. Check that `PASEO_HOST` points to the intended daemon first.

```sh
paseo --host "$PASEO_HOST" plugin install github:juny0955/paseo-sync --ref v0.2.1
paseo --host "$PASEO_HOST" plugin ls paseo-sync
```

Open **Agent Sync** in the sidebar. The interface uses Korean when the Paseo app language is Korean and English otherwise. Daemon notifications include both languages.

## Update

Agent Sync was called Paseo Sync until v0.2.1. The plugin ID remains `paseo-sync`. Check that `paseo plugin ls paseo-sync` shows `juny0955/paseo-sync` or `juny0955/sync` before updating. Update in place to keep your settings and backups. For a registry installation, use `paseo plugin update paseo-sync` once the release is approved.

For installations from GitHub, run this on each host.

```sh
paseo plugin update paseo-sync --ref v0.2.1
paseo plugin ls paseo-sync
```

An explicit `--ref` **applies the update without a confirmation prompt**. The ref used at installation only selects the initial version. Without `--ref`, `paseo plugin update` and `paseo plugin update --all` offer the latest commit on the default branch.

For a [local directory installation](#development-and-testing), update the source files in that directory and run `paseo plugin reload paseo-sync`.

### Check status and logs

```sh
paseo plugin ls paseo-sync      # Installation and runtime status
paseo plugin logs paseo-sync    # Recent plugin output
paseo plugin reload paseo-sync  # Reload the plugin
```

Use `paseo plugin disable paseo-sync` to disable the plugin and `paseo plugin enable paseo-sync` to enable it again. For a remote daemon, put `--host "$PASEO_HOST"` before `plugin`.

## Git authentication

Git runs on the **daemon host** under the daemon user's account. Configure that account to authenticate without a prompt, even if Git already works on the device running the Paseo app. Keep tokens and passwords out of repository URLs.

### SSH

For an SSH URL such as `git@github.com:OWNER/PRIVATE-REPO.git`, configure the daemon user's SSH access.

- Register the daemon user's SSH key with GitHub. If you use a deploy key, grant it write access.
- For a passphrase-protected key, load it into an `ssh-agent` that the daemon can access.
- Run `ssh -T git@github.com` and compare the host key with [GitHub's published fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) before accepting it into `known_hosts`.

### HTTPS

For an address such as `https://github.com/OWNER/PRIVATE-REPO.git`, use a Git credential helper. With GitHub CLI, run `gh auth login` followed by `gh auth setup-git`.

### Test access

Replace the example URL with your private repository URL and run the command as the daemon user.

```sh
GIT_TERMINAL_PROMPT=0 git ls-remote --heads 'git@github.com:OWNER/PRIVATE-REPO.git'
```

An empty repository can return no output on success. If the terminal works but the plugin fails, check the daemon's environment variables and access to the SSH agent.

## Connect a repository

1. Use a private repository dedicated to profiles. It must be empty or have a `main` branch. Agent Sync only uses `main` and does not check repository visibility.
2. In **Agent Sync → Settings**, enter the repository URL and select **Test and save**. The **Sync** tab also offers this step on first use.
3. Connect each additional host to the same repository. To reuse the URL, choose **Settings → Use on another host**, switch hosts at the top of the screen, then check and save the suggested URL. Sharing puts the repository address in the screen URL.

Branch protection or server hooks can still reject a push after a successful connection check.

## Choose profiles per host

By default, each host syncs **all profiles**, including new ones. Upgrading from v0.1.0 preserves this behavior.

1. Select a host, open **Profiles**, and choose **Selected only**.
2. Check profiles from the host or repository, then select **Save**. An empty selection syncs nothing. Add new profiles to the selection manually.
3. Open **Sync → Review changes** and verify the direction of each change. Changing the selection turns off auto-sync on that host.

Selections apply to both uploads and downloads, whether manual or automatic. Each host stores its selection by profile ID and keeps it when you change repositories. Profiles created independently with the same name can have different IDs.

**Deselecting a profile leaves both copies intact.** When you select it again, Agent Sync compares it as a new profile. If only one side has a copy, it offers to copy it to the other side. If both copies exist and differ, it reports a conflict.

Git fetches the repository snapshot for comparison, including excluded profiles. Use repository permissions to control access. Local backups and restores also cover excluded profiles.

## First sync

Leave auto-sync off for the first sync. Avoid editing profiles in Paseo settings while a sync or restore is running.

1. On your **laptop**, choose **Sync → Review changes**. Check the profiles to upload, remove sensitive information from notes and system prompts, then review again and apply.
2. On the **VPS**, check the profile selection and review changes. Resolve any conflicts before applying.
3. Back on the **laptop**, review again to pick up any profiles uploaded from the VPS.

![Reviewing a profile upload before applying it to the main branch](assets/review-en.png)

## Automatic sync

Auto-sync starts **off** on each host. In **Sync**, turn on **Enable auto-sync**, check the host, selection, and repository, then choose **Agree and enable auto-sync**. Choose a check interval of 1, 5 (default), 15, 30, or 60 minutes.

Once enabled, auto-sync transfers changes in both directions without further confirmation, including system prompts and notes.

- A conflict or pending deletion pauses all automatic changes on that host. Review and apply the changes to resume.
- After an error, the daemon retries at the next scheduled check.
- Changing repositories, changing the profile selection, or restoring a backup turns off auto-sync. Enable it again when ready.

### Sync history

Open **Sync → Show history** to see the last 100 manual sync, automatic sync, and restore results on this host. Each entry records the time, operation, outcome, and count. History stays local. Automatic checks with no changes leave no entry. A failure to record history does not undo a sync.

## Conflicts, backups, and restores

In **Resolve conflicts**, choose which version to keep for each profile. If one side deleted a profile, keeping that side also deletes the other copy. Check your choices before applying. If the remote commit changes or a local edit is detected before saving, review the changes again.

Before a sync or restore applies changes, Agent Sync saves a backup in the host's plugin data directory. **Backups** shows the latest 50 backups. Select **Preview restore** to review additions, replacements, and deletions.

> [!IMPORTANT]
> **Restoring deletes profiles missing from the backup**, including profiles excluded from sync. Profiles with settings that cannot be backed up are left untouched. A restore changes only the current host and turns off auto-sync. Review the next sync carefully because it can propagate restored changes to Git.

### Backup retention

In **Backups → Keep backups for**, choose **Forever** (default), **7 days**, **30 days**, or **90 days** per host.

After you confirm a retention period, the plugin **permanently deletes** expired backups immediately, at startup, and daily. It keeps the most recent readable backup even if it has expired. Automatic cleanup skips damaged files.

## Privacy and limitations

- Anyone with repository access can read synced profiles, including system prompts and notes. **Earlier versions remain in Git history after edits or deletion.** Revoke and replace any exposed credentials.
- The plugin checks for unsupported fields and values that resemble API keys or tokens. These checks cannot detect every secret.
- Local backups are unencrypted. File permissions restrict access to the owner.
- The plugin checks profiles before and after saving. Another writer can still overwrite changes between the last check and the write. A push can also succeed while the local update fails. If the result is uncertain, check both sides and review changes again.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Installation fails | Check `paseo --version`, the release tag, and GitHub access from the daemon host. |
| Agent Sync is missing from the sidebar | Check **Enable plugins**, the selected host, `paseo plugin ls paseo-sync`, and `paseo plugin logs paseo-sync`. |
| Sync controls are disabled | Check for an operation in progress, verify `daemon.manage`, and select **Check again**. |
| Git authentication fails | Check the daemon user's [SSH key or credential helper](#git-authentication). |
| SSH host key verification fails | Check the daemon user's `known_hosts`. |
| Git rejects a push | Check repository permissions, deploy key write access, and branch protection. |
| The remote has no `main` branch | Create `main` if the repository already contains commits. |
| A local profile cannot sync | Inspect prompts, notes, and options for secrets or unsupported settings. |
| A remote file is invalid | Check for manual edits in the repository's `profiles/` directory. |
| The preview is stale | Select **Review changes** again. |
| Auto-sync has paused | Check **Sync** for conflicts, pending deletions, or errors. |

Remove private information such as repository URLs before sharing logs.

## Development and testing

Install Node.js and Git, then run the following commands from the project root.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

`npm test` clears previous build output, compiles the tests in `tests/`, and runs them with `node --test`.

To test a local checkout, install it by absolute path on the daemon host. If the same plugin ID is already installed, use a separate test daemon. Reload the plugin after editing the source.

```sh
paseo plugin install /absolute/path/to/paseo-sync
paseo plugin reload paseo-sync
```
