import { Select } from "@arg/ui";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { metadataFields } from "../../../files";

type Props = {
  doc: ArgumentDocument;
  fields: Record<string, string>;
  locked: boolean;
  canEdit: boolean;
  onUpdate: (key: string, value: string) => void;
};

export function MetadataPanel({
  doc,
  fields,
  locked,
  canEdit,
  onUpdate,
}: Props) {
  return (
    <div className="inset case-fields">
      <label className="field">
        文书类型
        <Select
          disabled={locked || !canEdit}
          value={doc.metadata.kind}
          onChange={(event) => onUpdate("kind", event.currentTarget.value)}
        >
          {Object.keys(metadataFields).map((kind) => (
            <option key={kind}>{kind}</option>
          ))}
        </Select>
      </label>
      {Object.entries(fields).map(([key, name]) => (
        <label className="field" key={key}>
          {name}
          <input
            disabled={locked || !canEdit}
            value={doc.metadata[key] || ""}
            onChange={(event) => onUpdate(key, event.currentTarget.value)}
          />
        </label>
      ))}
    </div>
  );
}
