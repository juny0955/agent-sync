import { GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES } from "../shared/git";
import { PROTECTION_ERROR_MESSAGES } from "../shared/protection";
import { SYNC_ERROR_MESSAGES } from "../shared/sync";

// Map only known server messages. Raw error text can contain URLs, paths or profile data.
function translations<T extends Record<string, string>>(ko: T, en: Record<keyof T, string>) {
  return Object.keys(ko).map(key => ({ ko: ko[key], en: en[key] }));
}

const known = [
  ...translations(GIT_ERROR_MESSAGES, {
    input: "Invalid Git settings.",
    settings: "Could not read Git settings. Reconnect the repository.",
    missing_git: "Install Git on this host.",
    timeout: "Git timed out. Check the network and try again.",
    host_key: "SSH could not verify the host key. Check known_hosts on this host.",
    auth: "Git authentication failed. Check the credentials or SSH key on this host.",
    permission: "Cannot write to this repository. Check permissions and branch protection.",
    not_found: "Repository missing or inaccessible. Check the URL and permissions.",
    branch: "The remote repository has no main branch.",
    tls: "Could not verify the Git server’s TLS certificate.",
    network: "Cannot reach the Git server. Check the URL and network.",
    conflict: "Local and remote changes conflict. Your local changes are intact.",
    checkout: "Fetch remote changes to prepare the local repository.",
    unknown: "Git failed. Check Git settings on this host.",
  }),
  ...translations(GIT_INPUT_MESSAGES, {
    url_required: "Enter a repository URL.",
    url_credentials: "Remove credentials from the URL. Use Git authentication on this host.",
    url_invalid: "Enter an HTTPS or SSH repository URL.",
    branch_invalid: "Only main is supported. Reconnect the repository.",
  }),
  ...translations(SYNC_ERROR_MESSAGES, {
    busy: "Another operation is in progress. Try again when it finishes.",
    stale: "Settings or profiles have changed. Review the changes again.",
    selection: "Cannot read or save the profile selection. Check file permissions on this host.",
    selection_stale: "The profile selection has changed. Refresh and select again.",
    resolution: "Choose the local or remote version for each conflict.",
    local: "Check local profiles for sensitive data or unsupported settings.",
    remote: "Check the remote profiles folder for invalid files.",
    backup: "Backup failed. Sync stopped before making any changes.",
    too_large: "Profiles exceed the 8 MiB limit. Reduce their size.",
    unsupported: "Cannot apply a profile on this host. Check for legacy provider settings.",
    partial: "Some changes may have been applied. Review changes again before retrying.",
    unknown: "Sync failed. Review the changes again.",
  }),
  ...translations(PROTECTION_ERROR_MESSAGES, {
    retention: "Could not read or save the backup retention period.",
    cleanup: "Retention saved, but cleanup was incomplete. Check host permissions.",
    backup: "Backup failed. Check disk space and permissions on this host.",
    list: "Could not list backups. Check permissions on this host.",
    missing: "Backup not found. Refresh the list.",
    damaged: "This backup is damaged or uses an unsupported format.",
    stale: "Profiles have changed. Review the restore plan again.",
    unsupported: "Restore stopped because a profile is incompatible with this host.",
    duplicate: "Duplicate profile IDs on this host. Resolve them in Paseo settings.",
    unverified: "Saved profiles differ from the backup. Check your current profiles.",
    unknown: "Could not process the backup. Check your profiles before retrying.",
  }),
].sort((a, b) => b.ko.length - a.ko.length); // More specific messages can end with a shorter one.

export function safeErrorText(error: Pick<Error, "message">, fallback: string, locale: string) {
  const entry = known.find(({ ko }) => error.message.endsWith(ko));
  return entry ? (/^ko(-|$)/i.test(locale) ? entry.ko : entry.en) : fallback;
}
