// Credential resource type — no-resource fallback notice.
//
// A real credential store (a resource instance) renders CredentialStorePage
// via index.ts. This component only shows when the type tab opens with no
// resourceId, so it points at project stores (Access Vault is hidden).

import { Key } from "lucide-react";

export interface MountReturn {
  unmount: () => void;
}

export function CredentialPage() {
  return (
    <div className="comp-credential-applet flex h-full w-full items-center justify-center text-foreground/70 p-4 text-center">
      <div className="space-y-2">
        <Key size={32} className="mx-auto opacity-50" />
        <div className="font-medium">Credential store</div>
        <div className="opacity-70">
          Open a credential store from a project.
        </div>
      </div>
    </div>
  );
}
