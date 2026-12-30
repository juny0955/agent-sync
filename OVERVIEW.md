# Paseo Sync

Sync Paseo agent profiles between hosts through a Git repository you control, manually or on a schedule, with per-host profile selection and local backups. The interface follows the Paseo app language, with Korean support and English as the default. Daemon notifications include both languages.

## How it works

Each host compares its profiles with the `main` branch of your repository and with the state of its last successful sync.

- **Manual sync** shows uploads, downloads, deletions, and conflicts for review before anything is applied. You pick a side for every conflict.
- **Automatic sync** is off by default and is enabled separately on each host, after you consent to unattended transfer. It runs in the daemon every 1, 5, 15, 30, or 60 minutes (default 5) and applies changes in both directions without review. Any conflict or deletion pauses it until you review and apply. It notifies you about pauses and errors.
- Each host syncs all profiles by default, including new profiles. In the **Profiles** tab, you can limit sync to selected profiles. Excluding a profile deletes nothing. Changing the selection or the repository turns automatic sync off.

## Setup

- Each host needs Paseo 0.23.0 or later and Git.
- A private repository used only for profiles, either empty or with a `main` branch. The plugin does not check that it is private.
- An HTTPS or SSH address without embedded tokens or passwords. The daemon user on each host must already be able to read and push without a prompt (credential helper, or SSH key and known host). SSH support assumes OpenSSH.
- Connect each host to the repository separately. A successful connection check does not guarantee that branch protection or server hooks will accept a push.

See the [repository README](https://github.com/juny0955/paseo-sync#readme) (Korean) for details.

## Data, permissions, and risks

Plugins are trusted, unsandboxed code that runs with the daemon user's access. Review the source before trusting it.

- Using the plugin requires `daemon.manage`.
- The plugin reads and writes agent profiles on this host. It stores settings, sync state, history, and backups locally.
- Selected profile contents, **including system prompts and notes**, go to your Git repository. Anyone with access can read them. Edited or deleted content stays in Git history.
- Sync stops on values that look like API keys or tokens and on unsupported fields. It cannot detect every secret. If one is pushed, revoke it.
- The plugin fetches the latest snapshot of the entire main branch, including excluded profiles. Sharing the repository address with another host puts it in the screen URL.
- Avoid editing profiles during sync or restore. Concurrent edits can be overwritten. A failure can leave changes applied on one side only, so check the result and compare again.

## Backups, restore, and history

- A local backup is saved before a sync or restore changes anything. Backups cover the whole host regardless of selection, except profiles that cannot be synced. They are **not encrypted** (owner-only file permissions) and are never sent to Git. They are not an off-host backup.
- **Restore deletes profiles that are not in the backup**, keeping those that cannot be synced. It turns automatic sync off, and a later sync can carry the restored state to the repository.
- Backups are kept indefinitely by default. You can choose 7, 30, or 90 days per host. Older backups are then **permanently deleted**, immediately and on later cleanups, while the newest readable one is kept.
- The list shows the latest 50 backups. History keeps the latest 100 results (time, type, outcome, and count only) on the host.
- The 8 MiB limit applies to each side’s profile set, including excluded profiles.
