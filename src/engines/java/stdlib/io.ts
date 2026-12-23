/**
 * java.io's readers and writers (#118): BufferedReader over System.in or a
 * string, StringWriter, PrintWriter and BufferedWriter over System.out or a
 * StringWriter, and the byte arrays' streams. There are no files.
 *
 * What a reader reads is a ScannerInput: every reader and Scanner on
 * System.in shares one (`systemInput`), as when the input is typed, so a
 * helper that makes a new BufferedReader for each call reads the next line.
 * (With piped input, `java` would give the first one everything.)
 *
 * What a writer writes goes through the buffers it goes through in Java, so
 * a PrintWriter on System.out that is never flushed or closed prints
 * nothing, or only as much as overflowed them.
 */

import {
  type JavaObject, type JavaObjectRef, type JavaPrimitive, type JavaValue, type ScannerInput,
  isJavaArray, javaBool, javaChar, javaInt, javaNull, javaString, javaValueToBoolean, javaValueToNumber, javaValueToString,
} from '../types';
import { charsetName, decodeBytes, encodeText } from './charsets';
import { type StdlibContext, StdlibError } from './context';
import { formatPieces } from './format';
import { formatHooks } from './hashing';
import { type LibraryClass, defineClass, makeObject } from './registry';
import { generatedStream } from './streams';
import { newStringBuilder, stringBuilderMethod } from './strings';
import { charArrayText } from './util';

/** System.out, System.err and System.in: heap objects there from the start, drawn where a variable refers to one. */
export const SYSTEM_OUT_ID = 'out';
export const SYSTEM_ERR_ID = 'err';
export const SYSTEM_IN_ID = 'in';

export function addStandardStreams(ctx: StdlibContext): void {
  const add = (id: string, className: string, native: unknown) => ctx.heap.set(id, { className, fields: new Map(), builtin: true, native });
  add(SYSTEM_OUT_ID, 'PrintStream', { kind: 'console', stream: 'stdout' } satisfies Sink);
  add(SYSTEM_ERR_ID, 'PrintStream', { kind: 'console', stream: 'stderr' } satisfies Sink);
  add(SYSTEM_IN_ID, 'InputStream', () => systemInput(ctx));
}

/** System.in as everything that reads it shares it (#65). */
export function systemInput(ctx: StdlibContext): ScannerInput {
  return (ctx.systemIn ??= { text: ctx.stdin, pos: 0, closed: false });
}

const objectOf = (value: JavaValue | undefined, ctx: Pick<StdlibContext, 'heap'>) => (value?.kind === 'objectRef' ? ctx.heap.get(value.heapId) as JavaObject | undefined : undefined);
const arrayOf = (value: JavaValue, ctx: StdlibContext): JavaValue[] => {
  const array = value.kind === 'arrayRef' ? ctx.heap.get(value.heapId) : undefined;
  if (!array || !isJavaArray(array)) throw new StdlibError('NullPointerException');
  return array.elements;
};
const closedStream = () => new StdlibError('IOException: Stream closed');
const byte = (b: number): JavaPrimitive => ({ kind: 'primitive', javaType: 'byte', value: (b << 24) >> 24 });
const text = (v: JavaValue, ctx: StdlibContext) => ctx.stringify?.(v) ?? javaValueToString(v, ctx.heap);
const unsignedByte = (v: JavaValue) => javaValueToNumber(v) & 0xff;

/** Objects.checkFromIndexSize, as read(array, off, len) and write(array, off, len) check their range. */
function checkRange(off: number, len: number, size: number): void {
  if (off < 0 || len < 0 || off + len > size) throw new StdlibError(`IndexOutOfBoundsException: Range [${off}, ${off} + ${len}) out of bounds for length ${size}`);
}

// ── Readers ──

interface ReaderState {
  input: ScannerInput;
  closed: boolean;
  /** The reader a BufferedReader reads from, unless they share System.in: its text is taken into `input` a buffer at a time. */
  from?: ReaderState;
  size?: number;
  mark?: number;
  /** A StringReader is always ready(), even at its end. */
  alwaysReady?: boolean;
}

const ownInput = (s = ''): ScannerInput => ({ text: s, pos: 0, closed: false });
const left = (r: ReaderState) => r.input.text.length - r.input.pos;

/** What reads the characters of System.in, a ByteArrayInputStream or another reader. */
function readerState(source: JavaValue, ctx: StdlibContext, charsetArg?: JavaValue): ReaderState {
  if (source.kind === 'null') throw new StdlibError('NullPointerException');
  if (source.kind === 'objectRef' && source.heapId === SYSTEM_IN_ID) return { input: systemInput(ctx), closed: false };
  const obj = objectOf(source, ctx)!;
  if (source.kind === 'objectRef' && source.className === 'ByteArrayInputStream') {
    const s = obj.native as BytesIn;
    const input = ownInput(decodeBytes(s.bytes.slice(s.pos), charsetName(charsetArg, ctx)));
    s.pos = s.bytes.length;
    return { input, closed: false };
  }
  return obj.native as ReaderState;
}

/** What a Scanner on an object reads (`new Scanner(new BufferedReader(…))`). */
export function scannerSource(source: JavaValue, ctx: StdlibContext): ScannerInput {
  const r = readerState(source, ctx);
  while (r.from && fill(r));
  return r.input;
}

/** More of what a BufferedReader reads from; false at its end. */
function fill(r: ReaderState): boolean {
  if (!r.from) return false;
  while (r.from.from && left(r.from) === 0 && fill(r.from));
  if (r.from.closed || r.from.input.closed) throw closedStream();
  const taken = r.from.input.text.slice(r.from.input.pos, r.from.input.pos + (r.size ?? 8192));
  r.from.input.pos += taken.length;
  if (r.mark === undefined) r.input = ownInput(r.input.text.slice(r.input.pos) + taken);
  else r.input.text += taken;
  return taken !== '';
}

function requireOpen(r: ReaderState): void {
  if (r.closed || r.input.closed) throw closedStream();
}

/** The next character's code, or -1 at the end. */
function readChar(r: ReaderState): number {
  if (left(r) === 0 && !fill(r)) return -1;
  return r.input.text.charCodeAt(r.input.pos++);
}

/** The next line without its end (`\n`, `\r` or `\r\n`), undefined at the end of the input. */
function readLine(r: ReaderState): string | undefined {
  requireOpen(r);
  let line = '';
  for (let any = false; ; any = true) {
    const c = readChar(r);
    if (c < 0) return any ? line : undefined;
    if (c === 10) return line;
    if (c === 13) {
      if ((left(r) > 0 || fill(r)) && r.input.text[r.input.pos] === '\n') r.input.pos++;
      return line;
    }
    line += String.fromCharCode(c);
  }
}

function readerMethod(ref: JavaValue, r: ReaderState, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  if (method === 'close') {
    r.closed = true;
    // Closing one on System.in closes System.in, and a BufferedReader what it reads from.
    r.input.closed = true;
    if (r.from) r.from.closed = r.from.input.closed = true;
    return javaNull();
  }
  switch (method) {
    case 'readLine': {
      const line = readLine(r);
      return line === undefined ? javaNull() : javaString(line);
    }
    case 'lines': return generatedStream('ref', 'reader.lines()', undefined, ref, () => {
      const line = readLine(r);
      return line === undefined ? undefined : javaString(line);
    }, ctx);
    case 'read': {
      requireOpen(r);
      if (args.length === 0) return javaInt(readChar(r));
      const into = arrayOf(args[0], ctx);
      const [off, len] = args.length === 3 ? [javaValueToNumber(args[1]), javaValueToNumber(args[2])] : [0, into.length];
      checkRange(off, len, into.length);
      let n = 0;
      // As much as is there: a BufferedReader's buffer, then what is ready to fill it.
      for (; n < len; n++) {
        const c = readChar(r);
        if (c < 0) break;
        into[off + n] = javaChar(c);
      }
      return javaInt(n === 0 && len > 0 ? -1 : n);
    }
    case 'ready': requireOpen(r); return javaBool(r.alwaysReady === true || left(r) > 0 || (r.from !== undefined && (r.from.alwaysReady === true || left(r.from) > 0)));
    case 'skip': {
      requireOpen(r);
      const n = javaValueToNumber(args[0]);
      if (n < 0 && !r.alwaysReady) throw new StdlibError('IllegalArgumentException: skip value is negative');
      let skipped = 0;
      while (skipped < n && readChar(r) >= 0) skipped++;
      return { kind: 'primitive', javaType: 'long', value: BigInt(skipped) };
    }
    case 'markSupported': return javaBool(r.from !== undefined || r.alwaysReady === true || r.size !== undefined);
    case 'mark':
      requireOpen(r);
      if (r.from === undefined && !r.alwaysReady && r.size === undefined) throw new StdlibError('IOException: mark() not supported');
      r.mark = r.input.pos;
      return javaNull();
    case 'reset':
      requireOpen(r);
      if (r.mark === undefined && !r.alwaysReady) throw new StdlibError(r.size === undefined ? 'IOException: reset() not supported' : 'IOException: Stream not marked');
      r.input.pos = r.mark ?? 0;
      return javaNull();
  }
  return undefined;
}

const remaining = (obj: JavaObject): [string, JavaValue][] => {
  const r = obj.native as ReaderState;
  return [['remaining', javaString(r.closed || r.input.closed ? '' : r.input.text.slice(r.input.pos) + (r.from ? r.from.input.text.slice(r.from.input.pos) : ''))]];
};

function defineReader(name: string, supertypes: string[], create: NonNullable<LibraryClass['create']>): void {
  defineClass(name, {
    package: 'java.io',
    supertypes,
    queries: new Set(['ready', 'markSupported']),
    create,
    call: ({ ref, obj }, method, args, ctx) => readerMethod(ref, obj.native as ReaderState, method, args, ctx),
    draw: remaining,
  });
}

defineClass('Reader', { package: 'java.io', supertypes: ['Readable', 'Closeable'] });
defineReader('InputStreamReader', ['Reader'], (args, ctx) => makeObject('InputStreamReader', readerState(args[0], ctx, args[1]), ctx));
defineReader('StringReader', ['Reader'], (args, ctx) => {
  if (args[0].kind === 'null') throw new StdlibError('NullPointerException: Cannot invoke "String.length()" because "s" is null');
  return makeObject('StringReader', { input: ownInput(text(args[0], ctx)), closed: false, alwaysReady: true } satisfies ReaderState, ctx);
});
defineReader('BufferedReader', ['Reader'], (args, ctx) => {
  const from = readerState(args[0], ctx), size = args[1] ? javaValueToNumber(args[1]) : 8192;
  if (size <= 0) throw new StdlibError('IllegalArgumentException: Buffer size <= 0');
  const shared = from.input === ctx.systemIn;
  return makeObject('BufferedReader', (shared ? { input: from.input, closed: false, size } : { input: ownInput(), closed: false, from, size }) satisfies ReaderState, ctx);
});

// ── Input streams ──

/** System.in's methods: bytes, of which a character may have several. */
export function systemInMethod(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const input = systemInput(ctx);
  if (method === 'close') { input.closed = true; return javaNull(); }
  if (input.closed) throw closedStream();
  const pending = (input.bytes ??= []);
  const next = () => {
    if (pending.length) return pending.shift()!;
    const c = input.text.codePointAt(input.pos);
    if (c === undefined) return -1;
    const one = String.fromCodePoint(c);
    input.pos += one.length;
    pending.push(...encodeText(one));
    return pending.shift()!;
  };
  return inputMethod(method, args, next, () => pending.length + encodeText(input.text.slice(input.pos)).length, ctx);
}

function inputMethod(method: string, args: JavaValue[], next: () => number, available: () => number, ctx: StdlibContext): JavaValue | undefined {
  switch (method) {
    case 'read': {
      if (args.length === 0) return javaInt(next());
      const into = arrayOf(args[0], ctx);
      const [off, len] = args.length === 3 ? [javaValueToNumber(args[1]), javaValueToNumber(args[2])] : [0, into.length];
      checkRange(off, len, into.length);
      let n = 0;
      for (; n < len; n++) {
        const b = next();
        if (b < 0) break;
        into[off + n] = byte(b);
      }
      return javaInt(n === 0 && len > 0 ? -1 : n);
    }
    case 'available': return javaInt(available());
    case 'readAllBytes': {
      const all: JavaValue[] = [];
      for (let b = next(); b >= 0; b = next()) all.push(byte(b));
      return { kind: 'arrayRef', heapId: ctx.allocArray('byte', all) };
    }
    case 'skip': {
      let n = 0;
      while (n < javaValueToNumber(args[0]) && next() >= 0) n++;
      return { kind: 'primitive', javaType: 'long', value: BigInt(n) };
    }
  }
  return undefined;
}

interface BytesIn { bytes: number[]; pos: number }

defineClass('InputStream', {
  package: 'java.io',
  supertypes: ['Closeable'],
  label: () => 'InputStream System.in',
  draw: obj => { const input = (obj.native as () => ScannerInput)(); return [['remaining', javaString(input.closed ? '' : input.text.slice(input.pos))]]; },
});
defineClass('ByteArrayInputStream', {
  package: 'java.io',
  supertypes: ['InputStream'],
  queries: new Set(['available', 'close']),
  create: (args, ctx) => makeObject('ByteArrayInputStream', { bytes: arrayOf(args[0], ctx).map(unsignedByte), pos: 0 } satisfies BytesIn, ctx),
  call({ obj }, method, args, ctx) {
    const s = obj.native as BytesIn;
    if (method === 'close') return javaNull();
    return inputMethod(method, args, () => s.bytes[s.pos++] ?? (s.pos--, -1), () => s.bytes.length - s.pos, ctx);
  },
  draw: obj => { const s = obj.native as BytesIn; return [['remaining', javaInt(s.bytes.length - s.pos)]]; },
});

/** System.setIn(stream): what everything made on System.in from then on reads. */
export function setSystemIn(stream: JavaValue, ctx: StdlibContext): void {
  if (stream.kind === 'objectRef' && stream.heapId !== SYSTEM_IN_ID) ctx.systemIn = readerState(stream, ctx).input;
}

// ── Writers ──

/** Where text goes, and through which buffers. */
type Sink =
  /** System.out or System.err. */
  | { kind: 'console'; stream: 'stdout' | 'stderr' }
  /** A StringWriter's StringBuffer, which getBuffer() gives. */
  | { kind: 'string'; buffer: JavaObject; ref: JavaObjectRef }
  /** A ByteArrayOutputStream's bytes. */
  | { kind: 'bytes'; bytes: number[] }
  /** A BufferedWriter: `size` characters at a time. */
  | { kind: 'buffer'; to: Sink; text: string; size: number; closed?: boolean }
  /** An OutputStreamWriter: bytes, from 512 at a time up to 8192 where what is written is long. */
  | { kind: 'encoder'; to: Sink; charset: string; text: string; used: number; size: number; closed?: boolean }
  /** A PrintWriter or PrintStream, which never throws an IOException; `closed` it prints nothing more. */
  | { kind: 'print'; to: Sink; autoFlush: boolean; closed?: boolean; trouble?: boolean };

const isClosed = (s: Sink) => 'closed' in s && s.closed === true;

function put(sink: Sink, s: string, ctx: StdlibContext): void {
  if (isClosed(sink)) {
    if (sink.kind !== 'print') throw closedStream();
    sink.trouble = true;
    return;
  }
  switch (sink.kind) {
    case 'console': ctx.print?.(s, sink.stream); return;
    case 'string': stringBuilderMethod(sink.ref, 'append', [javaString(s)], ctx); return;
    case 'bytes': for (const b of encodeText(s)) sink.bytes.push(b); return;
    case 'print': put(sink.to, s, ctx); return;
    case 'buffer':
      for (let at = 0; at < s.length;) {
        const n = Math.min(sink.size - sink.text.length, s.length - at);
        sink.text += s.slice(at, at + n);
        at += n;
        if (sink.text.length === sink.size) drain(sink, ctx);
      }
      return;
    case 'encoder':
      sink.size = Math.min(8192, Math.max(sink.size, s.length * 3));
      for (const c of s) {
        const bytes = encodeText(c, sink.charset).length;
        if (sink.used + bytes > sink.size) drain(sink, ctx);
        sink.text += sink.charset === 'UTF-8' ? c : decodeBytes(encodeText(c, sink.charset), sink.charset);
        sink.used += bytes;
      }
  }
}

/** A buffer's text on to what it writes to. */
function drain(sink: Sink & { kind: 'buffer' | 'encoder' }, ctx: StdlibContext): void {
  const held = sink.text;
  sink.text = '';
  if (sink.kind === 'encoder') sink.used = 0;
  if (held) put(sink.to, held, ctx);
}

function flush(sink: Sink, ctx: StdlibContext): void {
  if (isClosed(sink)) {
    if (sink.kind === 'print') return;
    throw closedStream();
  }
  if (sink.kind === 'buffer' || sink.kind === 'encoder') drain(sink, ctx);
  if ('to' in sink) flush(sink.to, ctx);
  if (sink.kind === 'console') ctx.print?.('', sink.stream);
}

function close(sink: Sink, ctx: StdlibContext): void {
  if (isClosed(sink)) return;
  if (sink.kind === 'console') { ctx.closeOutput?.(sink.stream); return; }
  if (!('to' in sink)) return;
  flush(sink, ctx);
  sink.closed = true;
  close(sink.to, ctx);
}

function sinkOf(value: JavaValue, ctx: StdlibContext): Sink {
  if (value.kind === 'null') throw new StdlibError('NullPointerException');
  return objectOf(value, ctx)!.native as Sink;
}

/** Text to a PrintStream or PrintWriter: printStackTrace(out). */
export function writeText(to: JavaValue, s: string, ctx: StdlibContext): void {
  const sink = sinkOf(to, ctx);
  put(sink, s, ctx);
  if (sink.kind === 'print' && sink.autoFlush) flush(sink, ctx);
}

/** What write(…) writes: a character by its code, a String or char[], or part of one. */
function written(args: JavaValue[], ctx: StdlibContext): string {
  const [what] = args;
  if (what.kind === 'primitive') return String.fromCharCode(javaValueToNumber(what) & 0xffff);
  if (what.kind === 'null') throw new StdlibError('NullPointerException');
  const all = charArrayText(what, ctx) ?? text(what, ctx);
  if (args.length === 1) return all;
  const [off, len] = [javaValueToNumber(args[1]), javaValueToNumber(args[2])];
  checkRange(off, len, all.length);
  return all.slice(off, off + len);
}

/** append(…): any CharSequence, null as `null`, or part of one, or a char. */
function appended(args: JavaValue[], ctx: StdlibContext): string {
  const all = text(args[0], ctx);
  if (args.length === 1) return all;
  const [start, end] = [javaValueToNumber(args[1]), javaValueToNumber(args[2])];
  if (start < 0 || start > end || end > all.length) throw new StdlibError(`StringIndexOutOfBoundsException: begin ${start}, end ${end}, length ${all.length}`);
  return all.slice(start, end);
}

/** print, println, printf, format, write and append, of a PrintWriter, a PrintStream, System.out and System.err. */
export function printMethod(ref: JavaValue, method: string, args: JavaValue[], write: (s: string) => void, endLine: () => void, ctx: StdlibContext): JavaValue | undefined {
  const shown = () => (args.length > 0 ? charArrayText(args[0], ctx) ?? text(args[0], ctx) : '');
  switch (method) {
    case 'println': write(`${shown()}\n`); endLine(); return javaNull();
    case 'print': write(shown()); return javaNull();
    case 'printf': case 'format': {
      // printf(Locale, …) formats as the US does (#71).
      if (args[0]?.kind === 'objectRef' && args[0].className === 'Locale') args = args.slice(1);
      if (args[0].kind === 'null') throw new StdlibError('NullPointerException: Cannot invoke "String.length()" because "s" is null');
      // Each piece is printed as it is made, so what comes before a bad argument shows (#114).
      for (const piece of formatPieces(text(args[0], ctx), args.slice(1), ctx.heap, formatHooks(ctx))) write(piece);
      endLine();
      return ref;
    }
    case 'append': write(appended(args, ctx)); return ref;
  }
  return undefined;
}

function writerMethod(ref: JavaValue, sink: Sink, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  switch (method) {
    case 'write': put(sink, written(args, ctx), ctx); return javaNull();
    case 'append': put(sink, appended(args, ctx), ctx); return ref;
    case 'newLine': put(sink, '\n', ctx); return javaNull();
    case 'flush': flush(sink, ctx); return javaNull();
    case 'close': close(sink, ctx); return javaNull();
  }
  return undefined;
}

/** A buffer's text that has not gone on yet, wherever between the object and what it writes to. */
function waiting(sink: Sink): string {
  return sink.kind === 'print' ? waiting(sink.to) : sink.kind === 'buffer' || sink.kind === 'encoder' ? waiting(sink.to) + sink.text : '';
}

/** What a writer shows: what it writes to, and the text it still holds. */
const drawWriter = (obj: JavaObject): [string, JavaValue][] => [...obj.fields, ['unflushed', javaString(waiting(obj.native as Sink))]];

const encoder = (to: Sink, charset = 'UTF-8'): Sink => ({ kind: 'encoder', to, charset, text: '', used: 0, size: 512 });
const WRITER_TYPES = ['Writer'];

defineClass('Writer', { package: 'java.io', supertypes: ['Appendable', 'Closeable', 'Flushable'] });
defineClass('OutputStream', { package: 'java.io', supertypes: ['Closeable', 'Flushable'] });

const writtenText = (obj: JavaObject) => ((obj.native as Sink & { kind: 'string' }).buffer.fields.get('value') as { value: string }).value;

defineClass('StringWriter', {
  package: 'java.io',
  supertypes: WRITER_TYPES,
  queries: new Set(['toString', 'getBuffer', 'flush', 'close']),
  create(args, ctx) {
    if (args[0] && javaValueToNumber(args[0]) < 0) throw new StdlibError('IllegalArgumentException: Negative buffer size');
    const ref = newStringBuilder('StringBuffer', args, ctx);
    return makeObject('StringWriter', { kind: 'string', buffer: objectOf(ref, ctx)!, ref: ref as JavaObjectRef } satisfies Sink, ctx);
  },
  call: ({ ref, obj }, method, args, ctx) => (method === 'getBuffer' ? (obj.native as Sink & { kind: 'string' }).ref : writerMethod(ref, obj.native as Sink, method, args, ctx)),
  text: writtenText,
  draw: obj => [['text', javaString(writtenText(obj))]],
});

defineClass('BufferedWriter', {
  package: 'java.io',
  supertypes: WRITER_TYPES,
  create(args, ctx) {
    const size = args[1] ? javaValueToNumber(args[1]) : 8192;
    if (size <= 0) throw new StdlibError('IllegalArgumentException: Buffer size <= 0');
    return makeObject('BufferedWriter', { kind: 'buffer', to: sinkOf(args[0], ctx), text: '', size } satisfies Sink, ctx, drawnTarget(args[0]));
  },
  call: ({ ref, obj }, method, args, ctx) => writerMethod(ref, obj.native as Sink, method, args, ctx),
  draw: drawWriter,
});

defineClass('OutputStreamWriter', {
  package: 'java.io',
  supertypes: WRITER_TYPES,
  create: (args, ctx) => makeObject('OutputStreamWriter', encoder(sinkOf(args[0], ctx), charsetName(args[1], ctx)), ctx, drawnTarget(args[0])),
  call: ({ ref, obj }, method, args, ctx) => writerMethod(ref, obj.native as Sink, method, args, ctx),
  draw: drawWriter,
});

/** The object a writer writes to, as its field. */
const drawnTarget = (to: JavaValue): [string, JavaValue][] => [['out', to]];

const isWriter = (value: JavaValue) => value.kind === 'objectRef' && ['StringWriter', 'BufferedWriter', 'OutputStreamWriter', 'PrintWriter'].includes(value.className);

for (const name of ['PrintWriter', 'PrintStream']) {
  defineClass(name, {
    package: 'java.io',
    supertypes: name === 'PrintWriter' ? WRITER_TYPES : ['OutputStream', 'Appendable'],
    create(args, ctx) {
      const out = sinkOf(args[0], ctx);
      // A PrintWriter on a stream has a BufferedWriter and an OutputStreamWriter of its own; a PrintStream's text goes right on.
      const to: Sink = name === 'PrintWriter' && !isWriter(args[0]) ? { kind: 'buffer', to: encoder(out), text: '', size: 8192 } : out;
      return makeObject(name, { kind: 'print', to, autoFlush: args[1] !== undefined && javaValueToBoolean(args[1]) } satisfies Sink, ctx, drawnTarget(args[0]));
    },
    call({ ref, obj }, method, args, ctx) {
      const sink = obj.native as Sink & { kind: 'print' };
      if (method === 'checkError') {
        if (!sink.closed) flush(sink, ctx);
        return javaBool(sink.trouble === true);
      }
      if (method === 'write' && name === 'PrintStream') {
        put(sink, bytesText(args, ctx), ctx);
        return javaNull();
      }
      return printMethod(ref, method, args, s => put(sink, s, ctx), () => { if (sink.autoFlush) flush(sink, ctx); }, ctx) ?? writerMethod(ref, sink, method, args, ctx);
    },
    ...(name === 'PrintWriter' ? { draw: drawWriter } : { label: (obj: JavaObject) => { const s = obj.native as Sink; return s.kind === 'console' ? `PrintStream System.${s.stream.slice(3)}` : name; } }),
  });
}

/** The bytes of write(int), write(bytes) or write(bytes, off, len), as text. */
export function bytesText(args: JavaValue[], ctx: StdlibContext): string {
  if (args[0].kind === 'primitive') return decodeBytes([unsignedByte(args[0])]);
  const all = arrayOf(args[0], ctx);
  const [off, len] = args.length === 3 ? [javaValueToNumber(args[1]), javaValueToNumber(args[2])] : [0, all.length];
  checkRange(off, len, all.length);
  return decodeBytes(all.slice(off, off + len).map(unsignedByte));
}

defineClass('ByteArrayOutputStream', {
  package: 'java.io',
  supertypes: ['OutputStream'],
  queries: new Set(['toString', 'size', 'toByteArray', 'flush', 'close']),
  create: (_args, ctx) => makeObject('ByteArrayOutputStream', { kind: 'bytes', bytes: [] } satisfies Sink, ctx),
  call({ obj }, method, args, ctx) {
    const { bytes } = obj.native as Sink & { kind: 'bytes' };
    switch (method) {
      case 'write': case 'writeBytes': {
        if (args[0].kind === 'primitive') { bytes.push(unsignedByte(args[0])); return javaNull(); }
        const all = arrayOf(args[0], ctx);
        const [off, len] = args.length === 3 ? [javaValueToNumber(args[1]), javaValueToNumber(args[2])] : [0, all.length];
        checkRange(off, len, all.length);
        bytes.push(...all.slice(off, off + len).map(unsignedByte));
        return javaNull();
      }
      case 'size': return javaInt(bytes.length);
      case 'reset': bytes.length = 0; return javaNull();
      case 'toByteArray': return { kind: 'arrayRef', heapId: ctx.allocArray('byte', bytes.map(byte)) };
      case 'toString': return javaString(decodeBytes(bytes, charsetName(args[0], ctx)));
      case 'writeTo': put(sinkOf(args[0], ctx), decodeBytes(bytes), ctx); return javaNull();
      case 'flush': case 'close': return javaNull();
    }
    return undefined;
  },
  text: obj => decodeBytes((obj.native as Sink & { kind: 'bytes' }).bytes),
  draw: obj => { const { bytes } = obj.native as Sink & { kind: 'bytes' }; return [['count', javaInt(bytes.length)], ['text', javaString(decodeBytes(bytes))]]; },
});
