// Messages between the two extensions, through the native host on each side and a Unix socket:
//   page → ArcMod extension → host (arcmod) → socket → host (chrome) → Chrome extension → and back.
export const HOST_NAME = "wtf.cryo.arcmod.passkeys";

export type Kind = "get" | "create";
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export interface PasskeyRequest {
  readonly type: "request";
  readonly id: string;
  readonly kind: Kind;
  /** Set by ArcMod's extension from what the browser reports for the frame, never by the page. */
  readonly origin: string;
  /** Path of the asking page, for sites whose robots.txt can't host the request. */
  readonly path: string;
  /** PublicKeyCredential{Creation,Request}OptionsJSON. */
  readonly options: string;
  /** Where the asking window is, so Chrome's window can open over it. */
  readonly anchor: Rect | null;
}
export interface Cancel { readonly type: "cancel"; readonly id: string }
export interface StatusRequest { readonly type: "status"; readonly id: string }
/** Chrome's extension asks its host to bring Chrome to the front. */
export interface Activate { readonly type: "activate" }

export type Outcome =
  | { readonly tag: "credential"; readonly json: string }
  | { readonly tag: "error"; readonly name: string; readonly message: string }
  /** Nothing was asked of the user, so the browser's own passkey dialog should handle it. */
  | { readonly tag: "unavailable"; readonly reason: string };
export interface Result { readonly type: "result"; readonly id: string; readonly outcome: Outcome }
export interface Status { readonly type: "status"; readonly id: string; readonly available: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9:-]{1,120}$/.test(value);
const rect = (value: unknown): Rect | null => {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))
    ? { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } : null;
};

/** The exact origin, if passkeys are allowed there: https, or http on localhost for development. */
export const passkeyOrigin = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const allowed = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
  return allowed && url.origin === value ? value : undefined;
};

export const parseToChrome = (value: unknown): PasskeyRequest | Cancel | StatusRequest | undefined => {
  if (!isRecord(value) || !isId(value.id)) return undefined;
  const { id } = value;
  if (value.type === "cancel") return { type: "cancel", id };
  if (value.type === "status") return { type: "status", id };
  const origin = passkeyOrigin(value.origin);
  if (value.type !== "request" || origin === undefined || (value.kind !== "get" && value.kind !== "create")) return undefined;
  if (typeof value.options !== "string" || typeof value.path !== "string" || !value.path.startsWith("/")) return undefined;
  return { type: "request", id, kind: value.kind, origin, path: value.path, options: value.options, anchor: rect(value.anchor) };
};

export const parseOutcome = (value: unknown): Outcome | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.tag === "credential" && typeof value.json === "string") return { tag: "credential", json: value.json };
  if (value.tag === "error" && typeof value.name === "string" && typeof value.message === "string") return { tag: "error", name: value.name, message: value.message };
  if (value.tag === "unavailable" && typeof value.reason === "string") return { tag: "unavailable", reason: value.reason };
  return undefined;
};

export const parseFromChrome = (value: unknown): Result | Status | undefined => {
  if (!isRecord(value) || !isId(value.id)) return undefined;
  if (value.type === "status") return { type: "status", id: value.id, available: value.available === true };
  const outcome = parseOutcome(value.outcome);
  return value.type === "result" && outcome !== undefined ? { type: "result", id: value.id, outcome } : undefined;
};
