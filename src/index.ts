// applets/credential/src/index.ts
//
// Bundle entry. Two distinct surfaces live in this applet:
//   1. Per-project credential STORES — a resource tab renders
//      CredentialStorePage (list / add / reveal / vault-wrap), backed by
//      the credential_store_* Rust commands via store-ops.ts wrappers.
//   2. The vault-global credential surface (list/get/create/... + the
//      metadata-only agent hooks) that operates on Settings → Access Vault.
//
// CARDINAL RULE: plaintext secrets MUST NEVER traverse MCP. listEntries /
// the metadata hooks are metadata-only; the only secret-releasing method
// (getSecret) is defaultEnabled:false and automation-only.

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";

import { CredentialPage } from "./mount.js";
import CredentialStorePage from "./pages/CredentialStorePage.js";

const APPLET_ID = "@rightplace/credential";
const BUNDLE_ID = "rightplace-core-applets";

export const CREDENTIAL_APPLET_ID = APPLET_ID;

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: [],
  events: [],
  resourceTypes: ["credential"],
  render: ({ ctx, tabPath }) => {
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    // A resource tab = a specific project store → the store page.
    if (ctx.resourceId) return createElement(CredentialStorePage, { ctx });
    // No resource (e.g. a stray type tab) → the pointer notice.
    return createElement(CredentialPage);
  },
}).mount;
