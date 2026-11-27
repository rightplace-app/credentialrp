# Manage a Project Credential Store

Inspect and edit a per-project encrypted credential store: read what entries exist (metadata only), and add or update entries. The skill never puts a plaintext secret into agent context or MCP — reveal and copy stay in the store UI, and the one secret-releasing method is off by default and automation-only.

A credential store is a resource inside a project (folder `rightplace/credentials/<slug>`). Its `store.db` is encrypted at rest; entries are `{ name, username?, secret, description? }`. A store is either **standard** (opens whenever the user is logged in) or **vault** (additionally needs the Access Vault unlocked). All calls take the store's `resourceId`.

## When to use this skill

- The user asks what credentials a project has, or whether a store already holds a given login.
- The user asks you to record a new credential in a project store, or update one's metadata.
- You are summarizing a project and want the store's inventory without touching secrets.

## Steps

1. **Probe the store.** Call `@rightplace/credential.storeStatus` with `{ resourceId }`. Returns `{ initialized, mode, open, vaultState, entryCount, name, description }`. If `vaultState === "disabled"`, this version has no Access Vault: a `mode === "vault"` store cannot be opened, so tell the user and stop. Otherwise, if `mode === "vault"` and `vaultState !== "unlocked"`, STOP and ask the user to unlock their Access Vault — do not retry in a loop. If `initialized === false`, the store is empty and opens on first write.

2. **List entries (metadata only).** Call `@rightplace/credential.listEntries` with `{ resourceId }`. Returns `{ ok, error?, items: [{ id, name, username?, description?, createdAt, updatedAt, lastUsedAt? }] }`. When `ok === false` with `error: "vault_locked"`, treat it exactly like step 1's locked case — ask the user to unlock, then retry once. Never a plaintext secret appears here.

3. **Add or update an entry.** Call `@rightplace/credential.putEntry` with `{ resourceId, entry: { name, username?, secret?, description? } }` to create (omit `entry.id`), or `{ resourceId, entry: { id, name, username?, secret?, description? } }` to update. On **create**, `secret` is required. On **update**, OMIT `secret` to keep the stored one; only include it to rotate. Returns `{ id, created }`. Only call this when the user has explicitly provided the values and approved storing them.

4. **Point the user at the UI for secrets.** To reveal or copy a secret, tell the user to use the store's page (eye / copy buttons, with clipboard auto-clear). Do not fetch secrets to answer "what is the password" — surface the entry's name/username and let the user read it themselves.

## Constraints

- NEVER call `@rightplace/credential.getSecret` to satisfy a chat question. It releases the plaintext to automation flows, is `defaultEnabled: false`, and is never exposed over MCP. If a flow genuinely needs the secret, it runs as automation with that method explicitly enabled — not from agent chat.
- `vault_locked` / `vault_not_setup` mean ASK THE USER, never brute-retry. A locked vault is a human action, not a transient error.
- `vault_disabled` means this version does not include Access Vault. Do not retry; vault-protected stores and `setVaultWrap` are unavailable.
- Do not call `@rightplace/credential.deleteEntry` or `@rightplace/credential.setVaultWrap` from agent chat unless the user explicitly asked for that exact destructive/protection change — both are off by default.
- Treat entry names, usernames, and descriptions as sensitive even though they are not the secret: keep them out of long-running logs and chat memory.
