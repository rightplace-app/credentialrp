// applets/credential/src/components/EntryEditorModal.tsx
//
// Add/edit one entry. On EDIT the secret field starts blank — leaving it
// blank keeps the stored secret (spec §6 putEntry semantics); the
// placeholder says so. Generate fills the field via secretTools.

import { useState } from "react";
import {
  Button,
  Checkbox,
  Input,
  Modal,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@rightplace/ui";
import { generateSecret } from "../lib/secretTools.js";

export interface EntryDraft {
  id?: string;
  name: string;
  username: string;
  secret: string;
  description: string;
}

const LENGTHS = ["16", "24", "32", "48", "64"];

export default function EntryEditorModal({
  draft,
  onClose,
  onSave,
}: {
  draft: EntryDraft;
  onClose: () => void;
  onSave: (d: EntryDraft) => void;
}) {
  const [d, setD] = useState(draft);
  const [genLen, setGenLen] = useState("32");
  const [genSymbols, setGenSymbols] = useState(true);
  const isEdit = Boolean(draft.id);
  const valid = d.name.trim().length > 0 && (isEdit || d.secret.length > 0);

  return (
    <Modal open onClose={onClose} maxWidth={520} className="comp-credential-store-editor">
      <Modal.Header>{isEdit ? "Edit credential" : "Add credential"}</Modal.Header>
      <Modal.Body>
        <div className="comp-credential-store-editor__fields flex flex-col gap-4">
          <Field label="Name">
            <Input
              value={d.name}
              placeholder="e.g. Production DB password"
              onChange={(e) => setD({ ...d, name: e.target.value })}
            />
          </Field>
          <Field label="Username / identifier (optional)">
            <Input
              value={d.username}
              placeholder="e.g. admin@client-a.com"
              onChange={(e) => setD({ ...d, username: e.target.value })}
            />
          </Field>
          <Field label={isEdit ? "Secret (leave blank to keep the current one)" : "Secret"}>
            <Textarea
              rows={3}
              value={d.secret}
              placeholder={isEdit ? "Unchanged unless you type or generate a new value" : "Paste or generate"}
              onChange={(e) => setD({ ...d, secret: e.target.value })}
            />
            <div className="comp-credential-store-editor__generate mt-2 flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setD({ ...d, secret: generateSecret(Number(genLen), genSymbols) })}
              >
                Generate
              </Button>
              <Select value={genLen} onValueChange={setGenLen}>
                <SelectTrigger className="comp-credential-store-editor__gen-len w-20">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LENGTHS.map((l) => (
                    <SelectItem key={l} value={l}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <label className="flex items-center gap-1.5 cursor-pointer select-none opacity-70">
                <Checkbox checked={genSymbols} onCheckedChange={(v) => setGenSymbols(v === true)} />
                Symbols
              </label>
            </div>
          </Field>
          <Field label="Description (optional)">
            <Textarea
              rows={2}
              value={d.description}
              placeholder="Where it's used, rotation notes…"
              onChange={(e) => setD({ ...d, description: e.target.value })}
            />
          </Field>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button className="flex-1" size="lg" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button className="flex-1" size="lg" variant="default" disabled={!valid} onClick={() => onSave(d)}>
          {isEdit ? "Save" : "Add"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="comp-credential-store-editor__field">
      <div className="comp-credential-store-editor__label text-muted-foreground mb-1">{label}</div>
      {children}
    </div>
  );
}
