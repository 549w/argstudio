import { z } from "zod";
import { get, post, id } from "./http.ts";
import { uid, valid, requireThat } from "./db.ts";
// Keep original materials private. Extraction and human correction belong to the workbench.
export const uploads = [
  post(
    "/uploads",
    "uploadMaterials",
    z.strictObject({
      onBehalfOf: id.optional(),
      files: z
        .array(
          z.strictObject({
            name: z.string().regex(/^[^/\\:\p{Cc}]{1,160}\.(pdf|docx?|txt)$/iu),
            base64: z.base64(),
          }),
        )
        .min(1)
        .max(50),
    }),
    async ({ db, user }, b) => {
      if (b.onBehalfOf)
        requireThat(
          (
            await db.query(
              "select 1 from delegations where actor=$1 and owner_id=$2 and upload for share",
              [user, b.onBehalfOf],
            )
          ).rowCount,
        );
      const result = [];
      for (const f of b.files) {
        const bytes = Buffer.from(f.base64, "base64"),
          key = uid();
        valid(bytes.length);
        const extension = f.name.split(".").pop()!.toLowerCase();
        if (extension === "pdf")
          valid(bytes.subarray(0, 5).toString() === "%PDF-");
        if (extension === "docx")
          valid(bytes.subarray(0, 4).toString("hex") === "504b0304");
        if (extension === "doc")
          valid(bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1");
        if (extension === "txt") valid(!bytes.includes(0));
        await db.query(
          "insert into uploads(id,actor,name,content,uploaded_by) values($1,$2,$3,$4,$5)",
          [key, b.onBehalfOf ?? user, f.name, bytes, user],
        );
        result.push({ id: key, name: f.name });
      }
      return result;
    },
  ),
  get("/uploads/:id", "readMaterial", async ({ db, user, params: p }) => {
    const row = (
      await db.query(
        "select name,content from uploads where actor=$1 and id=$2",
        [user, p.id],
      )
    ).rows[0];
    requireThat(row);
    return { name: row.name, base64: row.content.toString("base64") };
  }),
];
