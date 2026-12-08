import type { PageMeta, Orientation } from "./types";

/** Scene units are CSS pixels at 96 DPI, so 1 mm = 96 / 25.4 units. */
export const MM = 96 / 25.4;
export const A5_SHORT_MM = 148;
export const A5_LONG_MM = 210;
/** Print/export resolution. */
export const PRINT_DPI = 300;
export const PRINT_SCALE = PRINT_DPI / 96;
/** Width of the disc-binding margin guide. */
export const BINDING_MARGIN_MM = 12;
/** Paper ruling spacing in mm. Rows start at the page's top edge; columns line up with the binding margin. */
export const RULING_MM = { dots: 5, lines: 7, grid: 5 } as const;

export const pageSizeMm = (orientation: Orientation) =>
  orientation === "portrait"
    ? { width: A5_SHORT_MM, height: A5_LONG_MM }
    : { width: A5_LONG_MM, height: A5_SHORT_MM };

/**
 * Where the ruling's columns (dots, grid lines) start, in mm from the page's left
 * edge: one column falls on the binding margin's edge, so the grid reads from
 * there rather than from the edge of the paper.
 */
export const rulingColumnOffsetMm = (meta: Pick<PageMeta, "orientation" | "binding" | "paper">) => {
  if (meta.paper === "blank") return 0;
  const edge =
    meta.binding === "left"
      ? BINDING_MARGIN_MM
      : meta.binding === "right"
        ? pageSizeMm(meta.orientation).width - BINDING_MARGIN_MM
        : 0;
  return edge % RULING_MM[meta.paper];
};

/** Page size in scene units. The page always sits at scene origin (0, 0). */
export const pageSize = (orientation: Orientation) => {
  const mm = pageSizeMm(orientation);
  return { width: mm.width * MM, height: mm.height * MM };
};

export const pagePixelSize = (orientation: Orientation) => {
  const { width, height } = pageSize(orientation);
  return { width: Math.round(width * PRINT_SCALE), height: Math.round(height * PRINT_SCALE) };
};

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

/** 15 characters of [a-z0-9]: the record id form PocketBase accepts. */
export const randomId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  // 252 is the largest multiple of 36 below 256; redraw above it to avoid bias.
  let out = "";
  for (const b of bytes) out += ID_CHARS[b % 36];
  return out.length === 15 && bytes.every((b) => b < 252) ? out : randomId();
};

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** SHA-1 of some bytes as lowercase hex: how Excalidraw names image files. */
export const sha1Hex = async (data: BufferSource) => hex(await crypto.subtle.digest("SHA-1", data));

/** Bytes of a data: URL. */
export const dataUrlBytes = (dataURL: string) => {
  const b64 = dataURL.slice(dataURL.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/**
 * A stable new-style id for an id from before v2 (UUIDs). The same old id
 * always maps to the same new one, so restoring an old backup after the
 * upgrade replaces the migrated pages instead of duplicating them.
 */
export async function legacyId(oldId: string) {
  if (/^[a-z0-9]{15}$/.test(oldId)) return oldId;
  const digest = await sha1Hex(new TextEncoder().encode(`a5x-legacy:${oldId}`));
  return BigInt(`0x${digest}`).toString(36).padStart(15, "0").slice(-15);
}

export const defaultPageTitle = () =>
  new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

export const safeFileName = (s: string) =>
  s.replace(/[\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "page";

export const pageLabel = (meta: PageMeta) => meta.title || "Untitled";
