/** A stretch of samples from one channel, in the sensor's raw counts. */
export interface Samples {
  /** LOCATION_B_S_SS, such as "_H_N_Z". */
  channel: string;
  startMs: number;
  rate: number;
  data: Float64Array;
}

const signed = (v: number, bits: number) => (v << (32 - bits)) >> (32 - bits);

/** How many differences each Steim-2 word holds and how wide they are, by its two marker codes. */
const STEIM2: Record<string, [count: number, bits: number]> = {
  "2,1": [1, 30], "2,2": [2, 15], "2,3": [3, 10], "3,0": [5, 6], "3,1": [6, 5], "3,2": [7, 4],
};

/** Steim compression stores differences between samples in 64-byte frames. */
function steim(v: DataView, offset: number, length: number, count: number, version: 1 | 2): Float64Array {
  const diffs: number[] = [];
  const first = v.getInt32(offset + 4);
  const last = v.getInt32(offset + 8);
  for (let frame = offset; frame + 64 <= offset + length && diffs.length < count; frame += 64) {
    const codes = v.getUint32(frame);
    for (let w = 1; w < 16 && diffs.length < count; w++) {
      const code = (codes >>> (30 - 2 * w)) & 3;
      if (code === 0) continue; // empty, or the first and last sample values
      const at = frame + w * 4;
      const word = v.getUint32(at);
      if (code === 1) for (let i = 0; i < 4; i++) diffs.push(v.getInt8(at + i));
      else if (version === 1) {
        if (code === 2) diffs.push(v.getInt16(at), v.getInt16(at + 2));
        else diffs.push(v.getInt32(at));
      } else {
        const layout = STEIM2[`${code},${word >>> 30}`];
        if (!layout) throw new Error("bad Steim-2 word");
        const [n, bits] = layout;
        for (let i = n - 1; i >= 0; i--) diffs.push(signed(word >>> (i * bits), bits));
      }
    }
  }
  if (diffs.length < count) throw new Error("record is shorter than it says");
  const out = new Float64Array(count);
  out[0] = first;
  for (let i = 1; i < count; i++) out[i] = out[i - 1]! + diffs[i]!;
  if (out[count - 1] !== last) throw new Error("record failed its check value");
  return out;
}

/** Reads one miniSEED 2 record. Throws if it is damaged or uses an encoding we don't expect. */
export function readRecord(bytes: Uint8Array): Samples {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = v.getUint16(20) > 2100; // the year only makes sense in the right byte order
  const u16 = (o: number) => v.getUint16(o, little);
  const factor = v.getInt16(32, little);
  const multiplier = v.getInt16(34, little);
  const rate = (factor > 0 ? factor : -1 / factor) * (multiplier > 0 ? multiplier : -1 / multiplier);
  const count = u16(30);
  const dataAt = u16(44);

  let encoding = -1;
  let micros = 0;
  for (let at = u16(46), guard = 0; at >= 48 && at < dataAt && guard < 10; at = u16(at + 2), guard++) {
    if (u16(at) === 1000) encoding = v.getUint8(at + 4);
    if (u16(at) === 1001) micros = v.getInt8(at + 5);
  }
  const startMs = Date.UTC(u16(20), 0, u16(22), v.getUint8(24), v.getUint8(25), v.getUint8(26)) + u16(28) / 10 + micros / 1000;
  const text = (from: number, to: number) => new TextDecoder().decode(bytes.subarray(from, to)).trim();
  const channel = `${text(13, 15)}_${[...text(15, 18)].join("_")}`;
  if (!count || !(rate > 0)) return { channel, startMs, rate: 1, data: new Float64Array() };

  let data: Float64Array;
  if (encoding === 10 || encoding === 11) data = steim(v, dataAt, bytes.byteLength - dataAt, count, encoding === 10 ? 1 : 2);
  else if (encoding === 3) data = Float64Array.from({ length: count }, (_, i) => v.getInt32(dataAt + i * 4, little));
  else if (encoding === 4) data = Float64Array.from({ length: count }, (_, i) => v.getFloat32(dataAt + i * 4, little));
  else throw new Error(`encoding ${encoding} is not supported`);
  return { channel, startMs, rate, data };
}
