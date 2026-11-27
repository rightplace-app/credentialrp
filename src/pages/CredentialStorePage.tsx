// applets/credential/src/pages/CredentialStorePage.tsx
//
// Store browse page (spec §7.2-7.3). Phases:
//   loading → open | locked | error
// Locked = vault-protected store with the Access Vault locked / not set up;
// the Unlock button bridges to the HOST VaultUnlockModal via the existing
// `rp-vault-action-request` window event (trusted-tier, same document),
// then we poll storeStatus until the vault opens.
//
// The open phase renders a SmartTable (global search, sortable columns,
// resize) with custom Secret + actions cells. Secrets never enter
// the table's data/accessor layer — the secret column's accessor is always
// "" so Cmd+C / "Copy cells" can never lift a revealed value; reveal/copy go
// through the gated getSecret method exactly as before.
//
// Name / Username / Description are inline-editable (double-click a cell);
// Secret, Updated, and the actions column are not. Edits buffer in the table
// and commit together via the toolbar "Save" button → one putEntry per
// changed row (mirrors wp-users' onChanges/onSave pattern). putEntry
// overwrites name/username/description in full, so each changed row is sent
// complete (base entry + edited-cell overlays); secret is omitted → the
// stored one is kept.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, useConfirm, useToast } from "@rightplace/ui";
import { SmartTable, type ColumnDef, type CellChange } from "@rightplace/smart-table";
import {
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import EntryEditorModal, { type EntryDraft } from "../components/EntryEditorModal.js";
import LockedState from "../components/LockedState.js";
import { copySecretWithAutoClear } from "../lib/secretTools.js";

export interface StoreStatus {
  initialized: boolean;
  mode: "standard" | "vault";
  open: boolean;
  // "disabled" = this desktop build has no Access Vault (Cargo feature off).
  vaultState: "unlocked" | "locked" | "not_setup" | "disabled";
  entryCount?: number | null;
  name: string;
  description: string;
}

export interface EntryMeta {
  id: string;
  name: string;
  username?: string | null;
  description?: string | null;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number | null;
}

type Methods = Record<string, (params: Record<string, unknown>) => Promise<unknown>>;
type Phase = "loading" | "open" | "locked" | "error";

const REVEAL_MS = 15_000;

function relTime(ms: number): string {
  if (!ms) return "—";
  const diff = Date.now() - ms;
  if (isNaN(diff) || diff < 0) return "—";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ms).toLocaleDateString();
}

export default function CredentialStorePage({ ctx }: { ctx: AppletCtx }) {
  const resourceId = ctx.resourceId ?? "";
  const methods = ctx.methods as unknown as Methods;
  const call = useCallback(
    <T,>(verb: string, params: Record<string, unknown> = {}) =>
      methods[`@rightplace/credential.${verb}`]!({ resourceId, ...params }) as Promise<T>,
    [methods, resourceId],
  );

  const confirm = useConfirm();
  const showToast = useToast();

  const [phase, setPhase] = useState<Phase>("loading");
  const [status, setStatus] = useState<StoreStatus | null>(null);
  const [entries, setEntries] = useState<EntryMeta[]>([]);
  const [errorMsg, setErrorMsg] = useState("");
  const [editing, setEditing] = useState<EntryDraft | null>(null);
  const [revealed, setRevealed] = useState<{ id: string; secret: string } | null>(null);
  const revealTimer = useRef<number | null>(null);

  const refreshEntries = useCallback(async () => {
    const res = await call<{ ok: boolean; error?: string; items: EntryMeta[] }>("listEntries");
    if (res.ok) setEntries(res.items);
  }, [call]);

  const openStore = useCallback(async () => {
    try {
      const st = await call<StoreStatus>("openStore");
      setStatus(st);
      await refreshEntries();
      setPhase("open");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("vault_locked") || msg.includes("vault_not_setup")) {
        try {
          setStatus(await call<StoreStatus>("storeStatus"));
        } catch {
          /* keep last */
        }
        setPhase("locked");
      } else {
        setErrorMsg(msg);
        setPhase("error");
      }
    }
  }, [call, refreshEntries]);

  // Boot: PROBE with storeStatus (a cheap read that never throws) and only
  // call openStore when it can't reject. A locked vault-protected store makes
  // openStore reject with vault_locked — which the host error bridge surfaces
  // as a global error toast even though we handle it — so we route straight to
  // the locked phase and never call openStore in that case.
  const bootStore = useCallback(async () => {
    let st: StoreStatus;
    try {
      st = await call<StoreStatus>("storeStatus");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
      setPhase("error");
      return;
    }
    setStatus(st);
    if (!st.open && st.mode === "vault" && st.vaultState === "disabled") {
      setErrorMsg("vault_disabled");
      setPhase("error");
      return;
    }
    if (!st.open && st.mode === "vault" && st.vaultState !== "unlocked") {
      setPhase("locked");
      return;
    }
    await openStore();
  }, [call, openStore]);

  useEffect(() => {
    void bootStore();
  }, [bootStore]);

  // While locked, poll — the user unlocks in the HOST modal, we notice here.
  useEffect(() => {
    if (phase !== "locked") return;
    const t = window.setInterval(async () => {
      try {
        const st = await call<StoreStatus>("storeStatus");
        setStatus(st);
        if (st.vaultState === "unlocked") void openStore();
      } catch {
        /* transient */
      }
    }, 1500);
    return () => window.clearInterval(t);
  }, [phase, call, openStore]);

  // Open the HOST vault modal (unlock input) / setup page. The host owns the
  // modal via this window event; the applet only asks.
  const requestVaultAction = useCallback((action: "unlock" | "setup") => {
    window.dispatchEvent(new CustomEvent("rp-vault-action-request", { detail: { action } }));
  }, []);

  // "Unlock, THEN continue" bridge. We can't hook the host modal's completion,
  // so after asking for unlock we poll storeStatus (vaultState is live in Rust)
  // until it flips to unlocked. Resolves false if the user dismisses (times
  // out) — the caller then simply doesn't proceed.
  const awaitingUnlockRef = useRef(false);
  const unlockPollRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (unlockPollRef.current) window.clearInterval(unlockPollRef.current);
    },
    [],
  );

  const unlockVaultInteractive = useCallback((): Promise<boolean> => {
    if (awaitingUnlockRef.current) return Promise.resolve(false);
    awaitingUnlockRef.current = true;
    requestVaultAction("unlock");
    return new Promise<boolean>((resolve) => {
      const STEP = 900;
      const MAX = 120_000;
      let elapsed = 0;
      const finish = (ok: boolean) => {
        if (unlockPollRef.current) window.clearInterval(unlockPollRef.current);
        unlockPollRef.current = null;
        awaitingUnlockRef.current = false;
        resolve(ok);
      };
      unlockPollRef.current = window.setInterval(async () => {
        elapsed += STEP;
        try {
          const st = await call<StoreStatus>("storeStatus");
          setStatus(st);
          if (st.vaultState === "unlocked") return finish(true);
        } catch {
          /* transient */
        }
        if (elapsed >= MAX) finish(false);
      }, STEP);
    });
  }, [call, requestVaultAction]);

  const clearReveal = useCallback(() => {
    if (revealTimer.current) window.clearTimeout(revealTimer.current);
    setRevealed(null);
  }, []);

  const revealSecret = useCallback(
    async (entry: EntryMeta) => {
      if (revealed?.id === entry.id) {
        clearReveal();
        return;
      }
      const { secret } = await call<{ secret: string }>("getSecret", { entryId: entry.id });
      setRevealed({ id: entry.id, secret });
      if (revealTimer.current) window.clearTimeout(revealTimer.current);
      revealTimer.current = window.setTimeout(() => setRevealed(null), REVEAL_MS);
    },
    [call, clearReveal, revealed],
  );

  const copySecret = useCallback(
    async (entry: EntryMeta) => {
      const { secret } = await call<{ secret: string }>("getSecret", { entryId: entry.id });
      await copySecretWithAutoClear(secret);
      showToast({ title: "Secret copied", message: "Clipboard clears in 30 seconds.", severity: "success" });
    },
    [call, showToast],
  );

  const openEditor = useCallback((entry?: EntryMeta) => {
    setEditing(
      entry
        ? {
            id: entry.id,
            name: entry.name,
            username: entry.username ?? "",
            secret: "",
            description: entry.description ?? "",
          }
        : { name: "", username: "", secret: "", description: "" },
    );
  }, []);

  async function saveEntry(draft: EntryDraft) {
    await call("putEntry", {
      entry: {
        id: draft.id,
        name: draft.name.trim(),
        username: draft.username.trim() || null,
        // Editing with the secret field left blank keeps the stored secret.
        secret: draft.secret ? draft.secret : draft.id ? null : draft.secret,
        description: draft.description.trim() || null,
      },
    });
    setEditing(null);
    clearReveal();
    await refreshEntries();
  }

  const deleteEntry = useCallback(
    async (entry: EntryMeta) => {
      const ok = await confirm({
        title: `Delete "${entry.name}"?`,
        description: "The entry is removed from this store permanently. This cannot be undone.",
        confirmLabel: "Delete",
        variant: "danger",
      });
      if (!ok) return;
      await call("deleteEntry", { entryId: entry.id });
      clearReveal();
      await refreshEntries();
    },
    [call, clearReveal, confirm, refreshEntries],
  );

  async function toggleVaultWrap() {
    if (!status) return;
    const enabling = status.mode === "standard";

    // Enabling stores a key INSIDE the vault, so the vault must be unlocked
    // first. Drive the unlock (or setup) flow BEFORE the confirm prompt, so
    // the user unlocks once and then lands straight on "Protect this store?"
    // — instead of confirming, failing, and being told to unlock.
    if (enabling) {
      let vaultState = status.vaultState;
      try {
        vaultState = (await call<StoreStatus>("storeStatus")).vaultState;
      } catch {
        /* fall back to last-known */
      }
      if (vaultState === "not_setup") {
        showToast({
          title: "Set up your Access Vault first",
          message: "Protection stores a key inside the vault.",
          severity: "error",
        });
        requestVaultAction("setup");
        return;
      }
      if (vaultState === "locked") {
        const unlocked = await unlockVaultInteractive();
        if (!unlocked) return; // user dismissed the unlock modal
      }
    }

    const ok = await confirm({
      title: enabling ? "Protect this store with Access Vault?" : "Remove Access Vault protection?",
      description: enabling
        ? "Opening this store will additionally require your Access Vault to be unlocked. A key is stored inside your vault — if you ever lose your vault master password, this store becomes PERMANENTLY unreadable."
        : "The store will open with your account key alone (still encrypted at rest). The vault-held key is removed.",
      confirmLabel: enabling ? "Protect store" : "Remove protection",
      variant: enabling ? "default" : "danger",
    });
    if (!ok) return;
    try {
      setStatus(await call<StoreStatus>("setVaultWrap", { enabled: enabling }));
      showToast({
        title: enabling ? "Vault protection enabled" : "Vault protection removed",
        severity: "success",
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("vault_locked") || msg.includes("vault_not_setup")) {
        // Vault re-locked between unlock and confirm (or removal needs it open).
        showToast({
          title: "Unlock your Access Vault first",
          message: "Toggling protection needs the vault open.",
          severity: "error",
        });
        requestVaultAction("unlock");
      } else {
        showToast({ title: "Could not change protection", message: msg, severity: "error" });
      }
    }
  }

  async function lockNow() {
    await call("lockStore");
    setEntries([]);
    clearReveal();
    setPhase("locked");
  }

  // ── Inline edits: buffer via onChanges, commit on the Save button ──────
  // onSave() gets no args, so the latest change list lives in a ref. Each
  // changed row is rebuilt whole (base entry + this row's edited columns)
  // because putEntry overwrites name/username/description; secret stays null
  // so the stored secret is kept. SmartTable clears its buffer after onSave
  // resolves, and throwing keeps the edits for retry.
  const changesRef = useRef<CellChange[]>([]);
  const handleChanges = useCallback((changes: CellChange[]) => {
    changesRef.current = changes;
  }, []);

  const saveEdits = useCallback(async () => {
    const changes = changesRef.current;
    if (changes.length === 0) return;

    const overlays = new Map<string, Record<string, string>>();
    for (const c of changes) {
      const o = overlays.get(c.rowKey) ?? {};
      o[c.columnId] = String(c.newValue ?? "");
      overlays.set(c.rowKey, o);
    }

    const byId = new Map(entries.map((e) => [e.id, e]));
    // Validate first so a blanked name aborts the whole save cleanly.
    for (const [id, o] of overlays) {
      const base = byId.get(id);
      if (!base) continue;
      if (!("name" in o ? o.name : base.name).trim()) {
        showToast({ title: "Name can't be empty", severity: "error" });
        throw new Error("empty_name");
      }
    }

    for (const [id, o] of overlays) {
      const base = byId.get(id);
      if (!base) continue;
      const name = ("name" in o ? o.name : base.name).trim();
      const username = ("username" in o ? o.username : base.username ?? "").trim();
      const description = ("description" in o ? o.description : base.description ?? "").trim();
      await call("putEntry", {
        entry: { id, name, username: username || null, secret: null, description: description || null },
      });
    }
    clearReveal();
    await refreshEntries();
  }, [entries, call, refreshEntries, clearReveal, showToast]);

  const columns = useMemo<ColumnDef<EntryMeta>[]>(
    () => [
      {
        id: "name",
        header: "Name",
        accessorKey: "name",
        width: 220,
        sortable: true,
        editable: true,
        editType: "text",
        cell: ({ value }) => (
          <span className="comp-credential-store__name block truncate font-medium">{String(value ?? "")}</span>
        ),
      },
      {
        id: "username",
        header: "Username",
        accessorFn: (row) => row.username ?? "",
        width: 180,
        sortable: true,
        editable: true,
        editType: "text",
      },
      {
        id: "secret",
        header: "Secret",
        // Accessor is ALWAYS empty — secrets never enter the table's
        // data/copy/filter layer. Reveal/copy go through getSecret.
        accessorFn: () => "",
        width: 240,
        editable: false,
        cell: ({ row }) => (
          <div className="comp-credential-store__secret flex min-w-0 items-center gap-1">
            <span className="comp-credential-store__secret-value min-w-0 flex-1 truncate">
              {revealed?.id === row.id ? revealed.secret : "••••••••"}
            </span>
            <button
              type="button"
              className="comp-credential-store__reveal-btn inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
              title={revealed?.id === row.id ? "Hide" : "Reveal (auto-hides in 15s)"}
              onClick={(e) => {
                e.stopPropagation();
                void revealSecret(row);
              }}
            >
              {revealed?.id === row.id ? (
                <EyeOff size={13} className="opacity-70" />
              ) : (
                <Eye size={13} className="opacity-70" />
              )}
            </button>
            <button
              type="button"
              className="comp-credential-store__copy-btn inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
              title="Copy secret (clipboard clears in 30s)"
              onClick={(e) => {
                e.stopPropagation();
                void copySecret(row);
              }}
            >
              <Copy size={13} className="opacity-70" />
            </button>
          </div>
        ),
      },
      {
        id: "description",
        header: "Description",
        accessorFn: (row) => row.description ?? "",
        width: 280,
        sortable: true,
        editable: true,
        editType: "textarea",
      },
      {
        id: "updated",
        header: "Updated",
        accessorKey: "updatedAt",
        width: 110,
        align: "right",
        sortable: true,
        editable: false,
        cell: ({ value }) => {
          const ms = typeof value === "number" ? value : 0;
          return (
            <span className="comp-credential-store__updated" title={ms ? new Date(ms).toLocaleString() : undefined}>
              {relTime(ms)}
            </span>
          );
        },
      },
      {
        id: "_actions",
        header: "",
        accessorFn: () => "",
        width: 72,
        align: "center",
        resizable: false,
        editable: false,
        cell: ({ row }) => (
          <div className="comp-credential-store__row-actions flex items-center justify-center gap-1">
            <button
              type="button"
              className="comp-credential-store__edit-btn inline-flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/10"
              title="Edit"
              onClick={(e) => {
                e.stopPropagation();
                openEditor(row);
              }}
            >
              <Pencil size={13} className="opacity-70" />
            </button>
            <button
              type="button"
              className="comp-credential-store__delete-btn inline-flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/10"
              title="Delete"
              onClick={(e) => {
                e.stopPropagation();
                void deleteEntry(row);
              }}
            >
              <Trash2 size={13} className="opacity-70" />
            </button>
          </div>
        ),
      },
    ],
    [revealed, revealSecret, copySecret, deleteEntry, openEditor],
  );

  if (phase === "loading") {
    return (
      <div className="comp-credential-store comp-credential-store--loading flex h-full items-center justify-center">
        <Loader2 size={20} className="animate-spin opacity-70" />
      </div>
    );
  }

  if (phase === "locked") {
    return (
      <LockedState
        notSetup={status?.vaultState === "not_setup"}
        storeName={status?.name ?? ""}
        onAction={() => requestVaultAction(status?.vaultState === "not_setup" ? "setup" : "unlock")}
      />
    );
  }

  if (phase === "error") {
    return (
      <div className="comp-credential-store comp-credential-store--error flex h-full items-center justify-center p-6 text-center">
        <div className="space-y-2 max-w-md">
          <KeyRound size={28} className="mx-auto opacity-70" />
          <div className="font-medium">This store can't be opened</div>
          <div className="opacity-70">
            {errorMsg.includes("keyfile_missing")
              ? "Its key file is missing. Without a synced or backed-up copy of the store folder, the data is unrecoverable."
              : errorMsg.includes("vault_disabled")
                ? "This store is protected by Access Vault, which is not available in this version. Its data is kept unchanged."
                : errorMsg.includes("wrap_entry_missing")
                ? "Its key was deleted from the Access Vault. The store is unrecoverable."
                : errorMsg ||
                  "If the app was recently updated, the desktop binary may be older than this applet."}
          </div>
          <Button
            variant="outline"
            onClick={() => {
              setPhase("loading");
              void bootStore();
            }}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="comp-credential-store flex h-full flex-col">
      {status?.description ? (
        <div className="comp-credential-store__description border-b border-border px-3 py-2 opacity-70">
          {status.description}
        </div>
      ) : null}

      <div className="comp-credential-store__table flex-1 min-h-0">
        <SmartTable<EntryMeta>
          data={entries}
          columns={columns}
          rowKey="id"
          sortable
          resizable
          searchable
          editable
          showSaveButton
          onSave={saveEdits}
          onChanges={handleChanges}
          fitParent
          emptyMessage={
            entries.length === 0
              ? "No credentials yet — use “Add entry” to store the first one."
              : "No matches."
          }
          rowAnchor={(row) => ({
            type: "credential.entry",
            label: row.name,
            source: resourceId,
          })}
          toolbarRight={
            <div className="comp-credential-store__toolbar flex items-center gap-2">
              {status?.mode === "vault" && (
                <span className="comp-credential-store__vault-pill inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 text-emerald-400">
                  <ShieldCheck size={12} /> Vault-protected
                </span>
              )}
              {status?.mode === "vault" && (
                <Button size="sm" variant="outline" onClick={() => void lockNow()} title="Lock this store">
                  <Lock size={14} />
                </Button>
              )}
              {status?.vaultState !== "disabled" && (
                <Button size="sm" variant="outline" onClick={() => void toggleVaultWrap()} title="Vault protection">
                  <ShieldCheck size={14} />
                </Button>
              )}
              <Button size="sm" className="comp-credential-store__add-entry" onClick={() => openEditor()}>
                <Plus size={14} /> Add entry
              </Button>
            </div>
          }
        />
      </div>

      {editing && (
        <EntryEditorModal
          draft={editing}
          onClose={() => setEditing(null)}
          onSave={(d) => void saveEntry(d)}
        />
      )}
    </div>
  );
}
