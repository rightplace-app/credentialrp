// applets/credential/src/components/LockedState.tsx

import { Button } from "@rightplace/ui";
import { Lock } from "lucide-react";

export default function LockedState({
  notSetup,
  storeName,
  onAction,
}: {
  notSetup: boolean;
  storeName: string;
  onAction: () => void;
}) {
  return (
    <div className="comp-credential-store comp-credential-store--locked flex h-full items-center justify-center p-6 text-center">
      <div className="space-y-3 max-w-md">
        <Lock size={32} className="mx-auto opacity-70" />
        <div className="font-medium">
          {storeName || "This store"} is protected by Access Vault
        </div>
        <div className="opacity-70">
          {notSetup
            ? "Set up your Access Vault to open this store."
            : "Unlock your Access Vault to open this store. It relocks automatically when the vault locks."}
        </div>
        <Button onClick={onAction}>{notSetup ? "Set up Access Vault" : "Unlock Access Vault"}</Button>
      </div>
    </div>
  );
}
