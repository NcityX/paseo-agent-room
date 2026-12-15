import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Client-generated idempotency key of one create request. The daemon derives the folder from its hash. */
export const CREATE_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export const roomPrepareFolderRpc = defineRpc({
  name: "room.folder.prepare",
  input: z.object({ key: z.string().regex(CREATE_KEY_PATTERN) }),
  output: z.object({ path: z.string().min(1) }),
});
