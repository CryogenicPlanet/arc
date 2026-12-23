// A WebSocket client that waits as long as it takes for the other side to accept. ArcMod only answers once the person
// has chosen Allow or Cancel, and Bun's own client gives up after two minutes, which looks like a Cancel.
import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";

export interface PatientSocket {
  // False if the connection ended without being accepted.
  readonly opened: Promise<boolean>;
  readonly isOpen: () => boolean;
  readonly send: (message: string) => boolean;
  readonly close: () => void;
}
const maxLength = 512 * 1024 * 1024;

// The mask only matters to proxies on the way, and there are none, so it's zero and the text goes out as it is.
const frame = (opcode: number, payload: Buffer): Buffer => {
  const size = payload.length;
  const head = Buffer.alloc((size < 126 ? 2 : size < 65_536 ? 4 : 10) + 4);
  head[0] = 0x80 | opcode;
  head[1] = 0x80 | (size < 126 ? size : size < 65_536 ? 126 : 127);
  if (size >= 65_536) head.writeBigUInt64BE(BigInt(size), 2);
  else if (size >= 126) head.writeUInt16BE(size, 2);
  return Buffer.concat([head, payload]);
};

export const openPatiently = (port: number, path: string, on: { readonly message: (text: string) => void; readonly close: () => void }): PatientSocket => {
  const key = randomBytes(16).toString("base64");
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  const opened = Promise.withResolvers<boolean>();
  const state: { phase: "asking" | "open" | "closed"; needed: number; length: number } = { phase: "asking", needed: 1, length: 0 };
  // What has arrived but isn't used yet, and the parts of a message that comes in several frames.
  const chunks: Buffer[] = [];
  const parts: Buffer[] = [];

  // One message per turn of the event loop, as in any WebSocket: whoever waits for an answer goes on before the next
  // message arrives. Otherwise an event could overtake the answer that was sent before it.
  const inbox: (string | undefined)[] = [];
  const deliver = (): void => {
    const next = inbox[0];
    try { if (next === undefined) on.close(); else on.message(next); } finally {
      inbox.shift();
      if (inbox.length > 0) setImmediate(deliver);
    }
  };
  // Without a message, the connection is over.
  const receive = (message?: string): void => { if (inbox.push(message) === 1) setImmediate(deliver); };

  const socket = connect({ host: "127.0.0.1", port });
  socket.on("connect", () => {
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`);
  });
  const finish = (): void => {
    if (state.phase === "closed") return;
    state.phase = "closed";
    socket.destroy();
    opened.resolve(false);
    receive();
  };
  const take = (data: Buffer, used: number): Buffer => {
    const rest = data.subarray(used);
    chunks.splice(0, chunks.length, ...(rest.length > 0 ? [rest] : []));
    state.length = rest.length;
    return rest;
  };

  // Reads the answer to the request. Returns whether it was all there.
  const readAnswer = (data: Buffer): boolean => {
    const end = data.indexOf("\r\n\r\n");
    if (end < 0) { state.needed = data.length + 1; if (data.length > 65_536) finish(); return false; }
    const [status = "", ...headers] = data.subarray(0, end).toString("latin1").split("\r\n");
    const accepted = headers.some((line) => /^sec-websocket-accept:/i.test(line) && line.slice(line.indexOf(":") + 1).trim() === accept);
    if (!status.startsWith("HTTP/1.1 101 ") || !accepted) { finish(); return false; }
    take(data, end + 4);
    state.phase = "open";
    opened.resolve(true);
    return true;
  };
  // Reads one frame. Returns whether it was all there.
  const readFrame = (data: Buffer): boolean => {
    const wait = (size: number): false => { state.needed = size; return false; };
    if (data.length < 2) return wait(2);
    const [first = 0, second = 0] = data;
    const short = second & 0x7f;
    const start = short === 126 ? 4 : short === 127 ? 10 : 2;
    if (data.length < start) return wait(start);
    const size = short === 126 ? data.readUInt16BE(2) : short === 127 ? Number(data.readBigUInt64BE(2)) : short;
    // A server doesn't mask, and nothing was agreed that would use the reserved bits.
    if ((second & 0x80) !== 0 || (first & 0x70) !== 0 || size > maxLength) { finish(); return false; }
    if (data.length < start + size) return wait(start + size);
    const payload = data.subarray(start, start + size);
    take(data, start + size);
    const opcode = first & 0x0f;
    if (opcode === 8) { socket.write(frame(8, payload)); finish(); return false; }
    if (opcode === 9) socket.write(frame(10, payload));
    if (opcode <= 2) {
      parts.push(payload);
      if (parts.reduce((sum, part) => sum + part.length, 0) > maxLength) { finish(); return false; }
      if ((first & 0x80) !== 0) receive(Buffer.concat(parts.splice(0)).toString("utf8"));
    }
    return true;
  };

  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    state.length += chunk.length;
    // Joins the pieces only once there's enough, so that a large message isn't copied for every piece.
    while (state.phase !== "closed" && state.length >= state.needed && state.length > 0) {
      state.needed = 1;
      const data = chunks.length === 1 && chunks[0] !== undefined ? chunks[0] : Buffer.concat(chunks);
      chunks.splice(0, chunks.length, data);
      if (!(state.phase === "asking" ? readAnswer(data) : readFrame(data))) break;
    }
  });
  socket.on("error", finish);
  socket.on("close", finish);
  return {
    opened: opened.promise,
    isOpen: () => state.phase === "open",
    send: (message) => {
      if (state.phase !== "open") return false;
      socket.write(frame(1, Buffer.from(message)));
      return true;
    },
    close: () => {
      if (state.phase === "open") socket.write(frame(8, Buffer.alloc(0)));
      finish();
    },
  };
};
