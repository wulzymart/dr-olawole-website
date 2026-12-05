import { BufferSource, EncodedPacketSink, Input, MP4, WEBM } from "mediabunny";

export function* isoBoxes(file: Buffer) {
  for (let offset = 0; offset < file.length;) {
    if (offset + 8 > file.length) throw new Error("Truncated ISO box header");
    const type = file.toString("latin1", offset + 4, offset + 8);
    let length = file.readUInt32BE(offset);
    let header = 8;
    if (length === 1) {
      header = 16;
      if (offset + header > file.length) throw new Error("Truncated ISO box size");
      length = Number(file.readBigUInt64BE(offset + 8));
    } else if (length === 0) {
      length = file.length - offset;
    }
    if (length < header || length > file.length - offset) throw new Error("Invalid ISO box size");
    yield { type, start: offset + header, end: offset + length };
    offset += length;
  }
}

function isMp4Container(file: Buffer): boolean {
  if (file.toString("latin1", 4, 8) !== "ftyp") return false;
  let movie = false;
  let data = false;
  for (const box of isoBoxes(file)) {
    if (box.type === "moov" && box.end > box.start) movie = true;
    if (box.type === "mdat" && box.end > box.start) data = true;
  }
  return movie && data;
}

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
const SEGMENT_CHILDREN = new Set([
  TRACKS, CLUSTER, 0x114d9b74, 0x1549a966, 0x1c53bb6b, 0x1941a469, 0x1043a770, 0x1254c367,
]);

function ebmlInteger(file: Buffer, start: number, end: number, id: boolean) {
  const first = start < end ? file[start] : 0;
  if (!first) throw new Error("Invalid EBML integer");
  const width = Math.clz32(first) - 23;
  const next = start + width;
  if (next > end || (id && width > 4)) throw new Error("Truncated EBML integer");

  const mask = 0xff >>> width;
  let value = id ? first : first & mask;
  let unknownSize = !id && value === mask;
  for (let offset = start + 1; offset < next; offset++) {
    value = value * 256 + file[offset];
    unknownSize &&= file[offset] === 0xff;
  }
  if (!unknownSize && !Number.isSafeInteger(value)) throw new Error("EBML size is out of range");
  return { value, next, unknownSize };
}

function ebmlElement(file: Buffer, start: number, end: number) {
  const id = ebmlInteger(file, start, end, true);
  const length = ebmlInteger(file, id.next, end, false);
  if (!length.unknownSize && length.value > end - length.next) throw new Error("Truncated EBML element");
  return { id: id.value, start: length.next, end: length.unknownSize ? undefined : length.next + length.value };
}

function clusterEnd(file: Buffer, start: number, end: number, unknownLength: boolean) {
  let offset = start;
  while (offset < end) {
    // A following level-one element terminates a streamed cluster of unknown size.
    const id = ebmlInteger(file, offset, end, true).value;
    if (unknownLength && SEGMENT_CHILDREN.has(id)) return offset;
    const child = ebmlElement(file, offset, end);
    if (child.end === undefined) throw new Error("Invalid cluster field");
    offset = child.end;
  }
  return offset;
}

function isWebmContainer(file: Buffer): boolean {
  const header = ebmlElement(file, 0, file.length);
  if (header.id !== EBML_HEADER || header.end === undefined || header.end > 4096) return false;
  let webm = false;
  for (let offset = header.start; offset < header.end;) {
    const field = ebmlElement(file, offset, header.end);
    if (field.end === undefined) return false;
    if (field.id === 0x4282) webm = file.toString("latin1", field.start, field.end) === "webm";
    offset = field.end;
  }
  if (!webm) return false;
  const segment = ebmlElement(file, header.end, file.length);
  if (segment.id !== SEGMENT || (segment.end !== undefined && segment.end !== file.length)) return false;

  let tracks = false;
  let cluster = false;
  for (let offset = segment.start; offset < file.length;) {
    const child = ebmlElement(file, offset, file.length);
    if (child.id === CLUSTER) {
      cluster = true;
      offset = clusterEnd(file, child.start, child.end ?? file.length, child.end === undefined);
    } else {
      if (child.end === undefined) return false;
      tracks ||= child.id === TRACKS;
      offset = child.end;
    }
  }
  return tracks && cluster;
}

export async function isValidVideo(file: Buffer, type: "video/mp4" | "video/webm"): Promise<boolean> {
  const mp4 = type === "video/mp4";
  if (mp4 ? !isMp4Container(file) : !isWebmContainer(file)) return false;

  // Read the encoded samples without running a decoder or trusting only container metadata.
  using input = new Input({ formats: [mp4 ? MP4 : WEBM], source: new BufferSource(file) });
  const video = await input.getPrimaryVideoTrack();
  if (!video || !await video.getCodec() || await video.getCodedWidth() <= 0 || await video.getCodedHeight() <= 0) {
    return false;
  }
  const maxPackets = 300_000;
  const expected = await video.computePacketStats(maxPackets + 1, { metadataOnly: true, skipLiveWait: true });
  if (expected.packetCount === 0 || expected.packetCount > maxPackets) return false;
  let packets = 0;
  let bytes = 0;
  let hasKeyPacket = false;
  for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, {
    skipLiveWait: true,
    verifyKeyPackets: true,
  })) {
    hasKeyPacket ||= packet.type === "key";
    bytes += packet.data.byteLength;
    // Guard against malformed sample tables or repeated samples pointing to the same bytes.
    if (++packets > expected.packetCount || !packet.data.byteLength || bytes > file.length) return false;
  }
  return hasKeyPacket && packets === expected.packetCount;
}
