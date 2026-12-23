/**
 * java.util.UUID (#118), a 128-bit number: random ones (version 4), those
 * made from a name's MD5 digest (version 3), and one read from its text.
 */

import { type JavaValue, isJavaArray, javaInt, javaLong, javaValueToNumber } from '../types';
import { type StdlibContext, StdlibError } from './context';
import { defineClass, makeObject } from './registry';

const half = (n: bigint) => BigInt.asIntN(64, n);
const uuid = (n: bigint, ctx: StdlibContext) => makeObject('UUID', n, ctx);
/** The version in its 13th hex digit, and the variant every Java UUID has. */
const marked = (n: bigint, version: bigint) => (n & ~(0xfn << 76n) & ~(3n << 62n)) | (version << 76n) | (2n << 62n);

/** MD5 (RFC 1321) of some bytes, as a 128-bit number. */
export function md5(bytes: readonly number[]): bigint {
  const shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
  const data = [...bytes, 0x80];
  while (data.length % 64 !== 56) data.push(0);
  // The length in bits, its low byte first.
  for (let i = 0n; i < 8n; i++) data.push(Number(((BigInt(bytes.length) * 8n) >> (8n * i)) & 0xffn));
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let block = 0; block < data.length; block += 64) {
    const words = Array.from({ length: 16 }, (_, i) => data[block + 4 * i] | (data[block + 4 * i + 1] << 8) | (data[block + 4 * i + 2] << 16) | (data[block + 4 * i + 3] << 24));
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
      const word = words[[i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16];
      const sum = (a + mixed + Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) + word) | 0;
      const s = shifts[round][i % 4];
      [a, d, c, b] = [d, c, b, (b + ((sum << s) | (sum >>> (32 - s)))) | 0];
    }
    [a, b, c, d].forEach((v, i) => { state[i] = (state[i] + v) | 0; });
  }
  return state.flatMap(w => [w, w >>> 8, w >>> 16, w >>> 24]).reduce((n, byte) => (n << 8n) | BigInt(byte & 0xff), 0n);
}

function parseUuid(text: string): bigint {
  if (text.length > 36) throw new StdlibError('IllegalArgumentException: UUID string too large');
  const parts = text.split('-');
  if (parts.length !== 5) throw new StdlibError(`IllegalArgumentException: Invalid UUID string: ${text}`);
  // Each part keeps its last digits, as many as it has room for.
  return parts.reduce((n, part, i) => {
    const digits = /^[+-]?[0-9a-fA-F]*/.exec(part)![0];
    if (digits !== part || !/[0-9a-fA-F]/.test(digits)) throw new StdlibError(`NumberFormatException: ${part ? `Error at index ${digits.length} in: "${part}"` : ''}`);
    const bits = [32n, 16n, 16n, 16n, 48n][i];
    return (n << bits) | BigInt.asUintN(Number(bits), BigInt(`0x${part.replace(/^[+-]/, '')}`));
  }, 0n);
}

defineClass('UUID', {
  package: 'java.util',
  supertypes: ['Comparable', 'Serializable'],
  immutable: true,
  value: true,
  create: ([most, least], ctx) => uuid((BigInt.asUintN(64, BigInt((most as { value: bigint }).value)) << 64n) | BigInt.asUintN(64, BigInt((least as { value: bigint }).value)), ctx),
  statics: {
    randomUUID(_args, ctx) {
      let n = 0n;
      for (let i = 0; i < 8; i++) n = (n << 16n) | BigInt(Math.floor(ctx.random() * 65536));
      return uuid(marked(n, 4n), ctx);
    },
    nameUUIDFromBytes([v]: JavaValue[], ctx) {
      const array = v.kind === 'arrayRef' ? ctx.heap.get(v.heapId) : undefined;
      if (!array || !isJavaArray(array)) throw new StdlibError('NullPointerException');
      return uuid(marked(md5(array.elements.map(b => javaValueToNumber(b) & 0xff)), 3n), ctx);
    },
    fromString([v], ctx) {
      if (v.kind !== 'string') throw new StdlibError('NullPointerException');
      return uuid(parseUuid(v.value), ctx);
    },
  },
  text: obj => (obj.native as bigint).toString(16).padStart(32, '0').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
  equals: (a, b) => a.native === b.native,
  hash(obj) {
    const n = obj.native as bigint;
    return Number(BigInt.asIntN(32, (n >> 96n) ^ (n >> 64n) ^ (n >> 32n) ^ n));
  },
  // The halves are compared as signed longs.
  compare(a, b) {
    const [x, y] = [a.native as bigint, b.native as bigint];
    const [p, q] = half(x >> 64n) === half(y >> 64n) ? [half(x), half(y)] : [half(x >> 64n), half(y >> 64n)];
    return p < q ? -1 : p > q ? 1 : 0;
  },
  nullCompared: 'Cannot read field "mostSigBits" because "val" is null',
  call({ obj }, method) {
    const n = obj.native as bigint;
    switch (method) {
      case 'getMostSignificantBits': return javaLong(half(n >> 64n));
      case 'getLeastSignificantBits': return javaLong(half(n));
      case 'version': return javaInt(Number((n >> 76n) & 0xfn));
      case 'variant': { const top = Number((n >> 61n) & 7n); return javaInt(top < 4 ? 0 : top < 6 ? 2 : top); }
    }
    return undefined;
  },
});
