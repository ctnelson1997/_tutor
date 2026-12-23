/**
 * Static utility classes: Math, the primitive wrappers, Arrays, Objects,
 * System, String statics, and Collections.
 *
 * `callStaticMethod` returns `undefined` when the class/method pair is not
 * recognized, so the interpreter can say the method isn't supported (#75).
 * `getStaticField` resolves constants like `Math.PI` / `Integer.MAX_VALUE`.
 * The methods that work on a number's bits or need exact integer arithmetic
 * are in numbers.ts.
 */

import {
  BOXES,
  type JavaValue,
  isJavaArray,
  defaultValue,
  javaValueToNumber,
  javaValueToBoolean,
  javaValueToString,
  javaInt,
  javaDouble,
  javaLong,
  javaFloat,
  javaBool,
  javaChar,
  javaString,
  javaNull,
  qualifiedLibraryName,
} from '../types';
import {
  type NumericType,
  type NumericValue,
  isNumericType,
  unaryPromotion,
  binaryPromotion,
  convertNumber,
  negate,
  numericValue,
  parseIntegerText,
  parseFloatingText,
  rint,
  floatToString,
  compareFloating,
  INT_MIN,
  INT_MAX,
  LONG_MIN,
  LONG_MAX,
} from '../numeric';
import { JavaRuntimeError } from '../errors';
import { assignmentConversion } from '../references';
import { currentMillis, nanoTime } from './clock';
import { type StdlibContext, HaltSignal, StdlibError } from './context';
import {
  compareWith,
  isComparator,
  libraryComparator,
  valuesEqual,
  elementsOf,
  charArrayText,
  allocCollection,
  builtinObject,
} from './util';
import { javaFormat } from './format';
import { boxedHashCode, charRange, compareStrings } from './strings';
import { CHARACTER_TESTS, toUpperCaseChar, toLowerCaseChar, numericValue as characterValue, digitValue } from './characters';
import { hashCodeOf, formatHooks, identityHashOf } from './hashing';
import { applyFunction, comparing, functionStatic, optionalStatic } from './functional';
import {
  type Width,
  hypot,
  strictSinh,
  strictCosh,
  strictTanh,
  strictCbrt,
  ieeeRemainder,
  getExponent,
  ulp,
  nextAfter,
  copySign,
  scalb,
  hexString,
  doubleBits,
  bitsToDouble,
  floatBits,
  bitsToFloat,
  exact,
  absExact,
  ceilDivision,
  clamp,
  bitMethod,
  radixString,
  unsignedString,
  unsignedOp,
  parseUnsigned,
  decode,
  strictExpm1,
  strictLog1p,
  strictAsin,
  strictAcos,
  strictAtan,
  strictAtan2,
} from './numbers';
import { streamStatic } from './streams';
import { constantOf, definedClass } from './registry';
import { setSystemIn } from './io';
import { timSort } from './timsort';
import {
  callInstanceMethod,
  immutableList,
  immutableSet,
  immutableMap,
  immutableEntry,
  fixedSizeList,
  unmodifiableView,
  rewriteList,
  swapElements,
  enumSet,
  enumeration,
  libraryIterator,
  newKeySet,
} from './collections';

/** A numeric argument's type, or int for anything else (javac rejects that). */
function numericTypeOf(v: JavaValue | undefined): NumericType {
  return v?.kind === 'primitive' && isNumericType(v.javaType) ? v.javaType : 'int';
}

/** A numeric argument converted to `type`. */
function numberAs(v: JavaValue | undefined, type: NumericType): NumericValue {
  return v?.kind === 'primitive' && typeof v.value !== 'boolean' ? convertNumber(v.value, type) : convertNumber(javaValueToNumber(v ?? javaNull()), type);
}

export function getStaticField(className: string, field: string, ctx?: StdlibContext): JavaValue | undefined {
  switch (className) {
    case 'Locale': {
      // A Locale is its tag (#71); formatting ignores it and always uses the US conventions.
      const tags: Record<string, string> = { US: 'en_US', UK: 'en_GB', ENGLISH: 'en', ROOT: '', CANADA: 'en_CA' };
      if (ctx && field in tags) return { kind: 'objectRef', heapId: ctx.allocObject('Locale', new Map([['tag', javaString(tags[field])]])), className: 'Locale' };
      break;
    }
    case 'String':
      if (field === 'CASE_INSENSITIVE_ORDER' && ctx) return libraryComparator('caseInsensitive', undefined, ctx);
      break;
    case 'Math':
      if (field === 'PI') return javaDouble(Math.PI);
      if (field === 'E') return javaDouble(Math.E);
      if (field === 'TAU') return javaDouble(Math.PI * 2);
      break;
    case 'Integer':
      if (field === 'MAX_VALUE') return javaInt(INT_MAX);
      if (field === 'MIN_VALUE') return javaInt(INT_MIN);
      if (field === 'SIZE') return javaInt(32);
      if (field === 'BYTES') return javaInt(4);
      break;
    case 'Long':
      if (field === 'MAX_VALUE') return javaLong(LONG_MAX);
      if (field === 'MIN_VALUE') return javaLong(LONG_MIN);
      if (field === 'SIZE') return javaInt(64);
      if (field === 'BYTES') return javaInt(8);
      break;
    case 'Short':
      if (field === 'MAX_VALUE') return numericValue('short', 32767);
      if (field === 'MIN_VALUE') return numericValue('short', -32768);
      break;
    case 'Byte':
      if (field === 'MAX_VALUE') return numericValue('byte', 127);
      if (field === 'MIN_VALUE') return numericValue('byte', -128);
      break;
    case 'Double':
      if (field === 'MAX_VALUE') return javaDouble(Number.MAX_VALUE);
      if (field === 'MIN_VALUE') return javaDouble(Number.MIN_VALUE);
      if (field === 'POSITIVE_INFINITY') return javaDouble(Number.POSITIVE_INFINITY);
      if (field === 'NEGATIVE_INFINITY') return javaDouble(Number.NEGATIVE_INFINITY);
      if (field === 'NaN') return javaDouble(Number.NaN);
      if (field === 'MIN_NORMAL') return javaDouble(2 ** -1022);
      if (field === 'MAX_EXPONENT') return javaInt(1023);
      if (field === 'MIN_EXPONENT') return javaInt(-1022);
      break;
    case 'Float':
      if (field === 'MAX_VALUE') return javaFloat(3.4028235e38);
      if (field === 'MIN_VALUE') return javaFloat(1.4e-45);
      if (field === 'POSITIVE_INFINITY') return javaFloat(Number.POSITIVE_INFINITY);
      if (field === 'NEGATIVE_INFINITY') return javaFloat(Number.NEGATIVE_INFINITY);
      if (field === 'NaN') return javaFloat(Number.NaN);
      if (field === 'MIN_NORMAL') return javaFloat(2 ** -126);
      if (field === 'MAX_EXPONENT') return javaInt(127);
      if (field === 'MIN_EXPONENT') return javaInt(-126);
      break;
    case 'Character':
      if (field === 'MAX_VALUE') return javaChar(65535);
      if (field === 'MIN_VALUE') return javaChar(0);
      if (field === 'MIN_RADIX') return javaInt(2);
      if (field === 'MAX_RADIX') return javaInt(36);
      break;
    case 'Boolean':
      if (field === 'TRUE') return javaBool(true);
      if (field === 'FALSE') return javaBool(false);
      break;
  }
  return ctx && constantOf(className, field, ctx);
}

export function callStaticMethod(
  className: string,
  method: string,
  args: JavaValue[],
  ctx: StdlibContext,
): JavaValue | undefined {
  switch (className) {
    case 'Math': return mathMethod(method, args);
    case 'Integer': case 'Long': case 'Short': case 'Byte':
      return integerWrapper(className, method, args, ctx);
    case 'Double': case 'Float':
      return floatWrapper(className, method, args, ctx);
    case 'Boolean': return booleanWrapper(method, args, ctx);
    case 'Character': return characterWrapper(method, args, ctx);
    case 'String': return stringStatic(method, args, ctx);
    case 'System': return systemMethod(method, args, ctx);
    case 'Arrays': return arraysMethod(method, args, ctx);
    case 'Objects': return objectsMethod(method, args, ctx);
    case 'Collections': return collectionsMethod(method, args, ctx);
    case 'List': case 'Set': case 'Map':
      return factoryOf(className, method, args, ctx);
    case 'EnumSet': return enumSetOf(method, args, ctx);
    case 'ConcurrentHashMap': return method === 'newKeySet' && !args.length ? newKeySet(ctx) : undefined;
    case 'Locale': return method === 'getDefault' ? getStaticField('Locale', 'US', ctx) : undefined;
    case 'Comparator':
      if (method === 'naturalOrder') return libraryComparator('natural', undefined, ctx);
      if (method === 'reverseOrder') return libraryComparator('reverse', undefined, ctx);
      if (method === 'nullsFirst' || method === 'nullsLast') return libraryComparator(method, args[0]?.kind === 'null' ? undefined : args[0], ctx);
      if (method === 'comparing' || method === 'comparingInt' || method === 'comparingDouble' || method === 'comparingLong') {
        return comparing(args[0], args[1], method, ctx);
      }
      break;
    case 'Function': case 'UnaryOperator': case 'Predicate': case 'BinaryOperator': case 'Entry':
    case 'IntUnaryOperator': case 'LongUnaryOperator': case 'DoubleUnaryOperator':
      return functionStatic(className, method, args, ctx);
    case 'Optional': case 'OptionalInt': case 'OptionalLong': case 'OptionalDouble':
      return optionalStatic(className, method, args, ctx);
    case 'Stream': case 'IntStream': case 'LongStream': case 'DoubleStream': case 'Collectors':
      return streamStatic(className, method, args, ctx);
  }
  const defined = definedClass(className)?.statics;
  return defined && Object.hasOwn(defined, method) ? defined[method](args, ctx) : undefined;
}

function mathMethod(method: string, args: JavaValue[]): JavaValue | undefined {
  const a = args.length > 0 ? javaValueToNumber(args[0]) : 0;
  const b = args.length > 1 ? javaValueToNumber(args[1]) : 0;
  switch (method) {
    case 'abs': {
      // abs keeps the (promoted) type: Math.abs(-5L) is a long. abs of the minimum int or long is itself.
      const type = unaryPromotion(numericTypeOf(args[0]));
      const x = numberAs(args[0], type);
      return numericValue(type, x < 0 || Object.is(x, -0) ? negate(x, type) : x);
    }
    case 'max': case 'min': {
      const type = binaryPromotion(numericTypeOf(args[0]), numericTypeOf(args[1]));
      const x = numberAs(args[0], type), y = numberAs(args[1], type);
      if (type === 'float' || type === 'double') {
        // Math.max and min treat NaN and -0.0 as Java does.
        return numericValue(type, method === 'max' ? Math.max(x as number, y as number) : Math.min(x as number, y as number));
      }
      return numericValue(type, (method === 'max' ? x > y : x < y) ? x : y);
    }
    case 'pow': return javaDouble(Math.pow(a, b));
    case 'sqrt': return javaDouble(Math.sqrt(a));
    case 'cbrt': return javaDouble(strictCbrt(a));
    // fdlibm's, as StrictMath has it (V8's Math.hypot rounds otherwise, #75).
    case 'hypot': return javaDouble(hypot(a, b));
    // StrictMath's fdlibm, which these are in the JDK too: a browser's own (Chrome 151's) differ in the last bit for 1 to 2% of inputs (#75).
    case 'sinh': return javaDouble(strictSinh(a));
    case 'cosh': return javaDouble(strictCosh(a));
    case 'tanh': return javaDouble(strictTanh(a));
    case 'log1p': return javaDouble(strictLog1p(a));
    case 'expm1': return javaDouble(strictExpm1(a));
    case 'IEEEremainder': return javaDouble(ieeeRemainder(a, b));
    case 'ulp': case 'nextUp': case 'nextDown': case 'nextAfter': case 'copySign': case 'getExponent': case 'scalb': {
      // A float's own versions for a float (nextAfter(float, double) too).
      const float = numericTypeOf(args[0]) === 'float';
      const result = (v: number) => (float ? javaFloat(v) : javaDouble(v));
      switch (method) {
        case 'ulp': return result(ulp(a, float));
        case 'nextUp': return result(nextAfter(a, Infinity, float));
        case 'nextDown': return result(nextAfter(a, -Infinity, float));
        case 'nextAfter': return result(nextAfter(a, b, float));
        case 'copySign': return result(copySign(a, b, float));
        case 'getExponent': return javaInt(getExponent(a, float));
        default: return result(scalb(a, b | 0, float));
      }
    }
    case 'addExact': case 'subtractExact': case 'multiplyExact': case 'incrementExact': case 'decrementExact': case 'negateExact':
    case 'toIntExact': case 'absExact': case 'divideExact': case 'floorDivExact': case 'ceilDivExact':
      return exactMethod(method, args);
    case 'ceilDiv': case 'ceilMod': {
      // ceilMod(long, int) is an int: the remainder has the divisor's type.
      const width: Width = method === 'ceilMod' ? (numericTypeOf(args[1]) === 'long' ? 'long' : 'int') : args.some(v => numericTypeOf(v) === 'long') ? 'long' : 'int';
      const r = ceilDivision(numberAs(args[0], 'long') as bigint, numberAs(args[1], 'long') as bigint, method === 'ceilMod');
      return width === 'long' ? javaLong(BigInt.asIntN(64, r)) : javaInt(Number(BigInt.asIntN(32, r)));
    }
    case 'clamp': {
      // clamp(long, int, int) is an int, clamp(long, long, long) a long, and the floating ones their type.
      const first = numericTypeOf(args[0]);
      const type = first === 'double' || first === 'float' ? first : numericTypeOf(args[1]) === 'int' ? 'int' : 'long';
      const work = type === 'int' ? 'long' : type;
      const r = clamp(numberAs(args[0], work), numberAs(args[1], work), numberAs(args[2], work), type);
      return numericValue(type, convertNumber(r, type));
    }
    case 'multiplyFull': return javaLong(BigInt(numberAs(args[0], 'int')) * BigInt(numberAs(args[1], 'int')));
    case 'multiplyHigh': return javaLong(BigInt.asIntN(64, ((numberAs(args[0], 'long') as bigint) * (numberAs(args[1], 'long') as bigint)) >> 64n));
    case 'exp': return javaDouble(Math.exp(a));
    case 'log': return javaDouble(Math.log(a));
    case 'log10': return javaDouble(Math.log10(a));
    case 'floor': return javaDouble(Math.floor(a));
    case 'ceil': return javaDouble(Math.ceil(a));
    case 'rint': return javaDouble(rint(a));
    // Math.round(double) is a long and Math.round(float) an int, rounding half up.
    case 'round': return numericTypeOf(args[0]) === 'float'
      ? javaInt(convertNumber(Math.round(a), 'int') as number)
      : javaLong(convertNumber(Math.round(a), 'long') as bigint);
    case 'signum': return numericTypeOf(args[0]) === 'float' ? javaFloat(Math.sign(a)) : javaDouble(Math.sign(a));
    case 'random': return javaDouble(Math.random());
    // HotSpot's intrinsics, which aren't fdlibm: the browser's own come closest (Chrome 151's, on 3,313 of 3,324 inputs and more, #75).
    case 'sin': return javaDouble(Math.sin(a));
    case 'cos': return javaDouble(Math.cos(a));
    case 'tan': return javaDouble(Math.tan(a));
    // StrictMath's, as the JDK's Math has them.
    case 'asin': return javaDouble(strictAsin(a));
    case 'acos': return javaDouble(strictAcos(a));
    case 'atan': return javaDouble(strictAtan(a));
    case 'atan2': return javaDouble(strictAtan2(a, b));
    // The JDK multiplies by these constants (#75): a * Math.PI / 180 is off in the last digit for some angles.
    case 'toRadians': return javaDouble(a * 0.017453292519943295);
    case 'toDegrees': return javaDouble(a * 57.29577951308232);
    case 'floorDiv': case 'floorMod': return floorDivision(method, args);
    case 'PI': return javaDouble(Math.PI);
    case 'E': return javaDouble(Math.E);
  }
  return undefined;
}

/**
 * The *Exact methods (#75): the exact result if it fits the type (a long if
 * either operand is one, toIntExact's an int), else Java's
 * ArithmeticException, `integer overflow` or `long overflow`.
 */
function exactMethod(method: string, args: JavaValue[]): JavaValue {
  const width: Width = method !== 'toIntExact' && args.some(v => numericTypeOf(v) === 'long') ? 'long' : 'int';
  const x = numberAs(args[0], 'long') as bigint, y = args.length > 1 ? numberAs(args[1], 'long') as bigint : 0n;
  const result = (v: bigint) => numericValue(width, exact(v, width));
  switch (method) {
    case 'addExact': return result(x + y);
    case 'subtractExact': return result(x - y);
    case 'multiplyExact': return result(x * y);
    case 'incrementExact': return result(x + 1n);
    case 'decrementExact': return result(x - 1n);
    case 'negateExact': return result(-x);
    case 'toIntExact': return result(x);
    case 'absExact': return numericValue(width, absExact(x, width));
    default: {
      // divideExact truncates, floorDivExact rounds down, ceilDivExact up; only MIN_VALUE / -1 overflows.
      if (y === 0n) throw new StdlibError('ArithmeticException: / by zero');
      const q = x / y, inexact = q * y !== x, sameSign = (x < 0n) === (y < 0n);
      if (method === 'floorDivExact') return result(inexact && !sameSign ? q - 1n : q);
      if (method === 'ceilDivExact') return result(inexact && sameSign ? q + 1n : q);
      return result(q);
    }
  }
}

/** Math.floorDiv and Math.floorMod on ints or longs: division rounding toward negative infinity, and its remainder (floorMod(long, int) an int). */
function floorDivision(method: 'floorDiv' | 'floorMod', args: JavaValue[]): JavaValue {
  const type = binaryPromotion(numericTypeOf(args[0]), numericTypeOf(args[1])) === 'long' ? 'long' : 'int';
  const x = numberAs(args[0], type), y = numberAs(args[1], type);
  if (y === 0 || y === 0n) throw new JavaRuntimeError('ArithmeticException', '/ by zero', 0);
  if (type === 'long') {
    const a = x as bigint, b = y as bigint, remainder = a % b;
    const adjust = remainder !== 0n && (remainder < 0n) !== (b < 0n);
    if (method === 'floorMod' && numericTypeOf(args[1]) !== 'long') return javaInt(Number(adjust ? remainder + b : remainder));
    return javaLong(method === 'floorDiv' ? a / b - (adjust ? 1n : 0n) : adjust ? remainder + b : remainder);
  }
  const a = x as number, b = y as number;
  return javaInt(method === 'floorDiv' ? Math.floor(a / b) | 0 : a - Math.floor(a / b) * b);
}

/**
 * Integer, Long, Short and Byte statics. Long's methods work on longs; the
 * others on ints, except that parse and valueOf give the class's own type.
 */
function integerWrapper(cls: string, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const type = cls === 'Long' ? 'long' : cls === 'Short' ? 'short' : cls === 'Byte' ? 'byte' : 'int';
  const work = type === 'long' ? 'long' : 'int';
  const str = args.length > 0 ? javaValueToString(args[0], ctx.heap) : '';
  const x = numberAs(args[0], work), y = numberAs(args[1], work);
  const result = (v: NumericValue) => numericValue(work, v);
  const radix = args.length > 1 ? javaValueToNumber(args[1]) | 0 : 10;
  const unsigned = (r: number) => javaString(typeof x === 'bigint' ? BigInt.asUintN(64, x).toString(r) : ((x as number) >>> 0).toString(r));
  // Integer's and Long's own bit and unsigned methods (#75); Short's and Byte's are only toUnsignedInt/Long and compareUnsigned.
  const wide = type === 'int' || type === 'long';
  switch (method) {
    case 'parseInt': case 'parseLong': case 'parseShort': case 'parseByte':
      if (args[0]?.kind === 'null') throw new JavaRuntimeError('NumberFormatException', 'Cannot parse null string', 0);
      return numericValue(type, parseIntegerText(str, radix, type));
    case 'valueOf':
      if (args[0]?.kind === 'null') throw new JavaRuntimeError('NumberFormatException', 'Cannot parse null string', 0);
      if (args[0]?.kind === 'string') return numericValue(type, parseIntegerText(str, radix, type));
      return numericValue(type, numberAs(args[0], type));
    case 'toString':
      // A radix outside 2 to 36 is 10 (#75).
      return javaString(args.length > 1 ? radixString(x, radix) : String(x));
    case 'reverse': case 'reverseBytes': case 'highestOneBit': case 'lowestOneBit': case 'rotateLeft': case 'rotateRight':
      return wide ? result(bitMethod(method, x, radix, work)!) : undefined;
    case 'numberOfLeadingZeros': case 'numberOfTrailingZeros':
      return wide ? javaInt(Number(bitMethod(method, x, 0, work))) : undefined;
    case 'decode':
      if (args[0]?.kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "String.isEmpty()" because "nm" is null', 0);
      return wide ? result(decode(str, work)) : undefined;
    case 'toUnsignedString': return wide ? javaString(unsignedString(x, radix, work)) : undefined;
    case 'parseUnsignedInt': case 'parseUnsignedLong':
      return result(parseUnsigned(args[0]?.kind === 'null' ? null : str, radix, work));
    case 'toUnsignedLong': case 'toUnsignedInt': {
      const bits = BigInt.asUintN(type === 'byte' ? 8 : type === 'short' ? 16 : 32, BigInt(x));
      return method === 'toUnsignedInt' ? javaInt(Number(bits)) : javaLong(bits);
    }
    case 'compareUnsigned':
      // Short's and Byte's give the difference, Integer's and Long's -1, 0 or 1.
      if (!wide) return javaInt(Number(BigInt.asUintN(type === 'byte' ? 8 : 16, BigInt(x)) - BigInt.asUintN(type === 'byte' ? 8 : 16, BigInt(y))));
      return javaInt(Number(unsignedOp(method, x, y, work)));
    case 'divideUnsigned': case 'remainderUnsigned':
      return wide ? result(unsignedOp(method, x, y, work)!) : undefined;
    case 'toBinaryString': return unsigned(2);
    case 'toHexString': return unsigned(16);
    case 'toOctalString': return unsigned(8);
    // Short.compare and Byte.compare return the difference; Integer's and Long's return -1, 0 or 1.
    case 'compare': return javaInt(type === 'short' || type === 'byte' ? (x as number) - (y as number) : x < y ? -1 : x > y ? 1 : 0);
    case 'max': return result(x > y ? x : y);
    case 'min': return result(x < y ? x : y);
    case 'sum': return result(typeof x === 'bigint' ? BigInt.asIntN(64, x + (y as bigint)) : ((x as number) + (y as number)) | 0);
    case 'signum': return javaInt(x > 0 ? 1 : x < 0 ? -1 : 0);
    case 'hashCode': return javaInt(boxedHashCode(numericValue(work, x)));
    case 'bitCount': {
      let bits = typeof x === 'bigint' ? BigInt.asUintN(64, x) : BigInt((x as number) >>> 0);
      let count = 0;
      while (bits) { count += Number(bits & 1n); bits >>= 1n; }
      return javaInt(count);
    }
    case 'MAX_VALUE': case 'MIN_VALUE': return getStaticField(cls, method);
  }
  return undefined;
}



/** Double and Float statics; Float's work on floats. */
function floatWrapper(cls: string, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const type = cls === 'Float' ? 'float' : 'double';
  const a = numberAs(args[0], type) as number;
  const b = numberAs(args[1], type) as number;
  const result = (v: number) => numericValue(type, type === 'float' ? Math.fround(v) : v);
  switch (method) {
    case 'parseDouble': case 'parseFloat': case 'valueOf': {
      if (method === 'valueOf' && args[0]?.kind !== 'string' && args[0]?.kind !== 'null') return result(a);
      // Java's grammar, not JavaScript's parseFloat, which reads a prefix (#65): "3.5abc" is a NumberFormatException.
      if (args[0]?.kind !== 'string') throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "String.trim()" because "in" is null', 0);
      return result(parseFloatingText(args[0].value, type));
    }
    case 'toString': return javaString(type === 'float' ? floatToString(a) : javaValueToString(javaDouble(a), ctx.heap));
    case 'isNaN': return javaBool(Number.isNaN(a));
    case 'isInfinite': return javaBool(!Number.isFinite(a) && !Number.isNaN(a));
    case 'isFinite': return javaBool(Number.isFinite(a));
    case 'hashCode': return javaInt(boxedHashCode(numericValue(type, a)));
    case 'compare': return javaInt(compareFloating(a, b));
    case 'max': return result(Math.max(a, b));
    case 'min': return result(Math.min(a, b));
    case 'sum': return result(a + b);
    // The bits (#75): doubleToLongBits and floatToIntBits make every NaN the canonical one.
    case 'doubleToLongBits': return javaLong(Number.isNaN(a) ? 0x7ff8000000000000n : doubleBits(a));
    case 'doubleToRawLongBits': return javaLong(doubleBits(a));
    case 'longBitsToDouble': return javaDouble(bitsToDouble(numberAs(args[0], 'long') as bigint));
    case 'floatToIntBits': return javaInt(Number.isNaN(a) ? 0x7fc00000 : floatBits(a));
    case 'floatToRawIntBits': return javaInt(floatBits(a));
    case 'intBitsToFloat': return javaFloat(bitsToFloat(numberAs(args[0], 'int') as number));
    case 'toHexString': return javaString(hexString(a, type === 'float'));
    case 'MAX_VALUE': case 'MIN_VALUE': case 'POSITIVE_INFINITY': case 'NEGATIVE_INFINITY': case 'NaN':
      return getStaticField(cls, method);
  }
  return undefined;
}

function booleanWrapper(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const str = args.length > 0 ? javaValueToString(args[0], ctx.heap) : '';
  const a = args.length > 0 ? javaValueToBoolean(args[0]) : false;
  const b = args.length > 1 ? javaValueToBoolean(args[1]) : false;
  switch (method) {
    case 'parseBoolean': return javaBool(str.toLowerCase() === 'true');
    case 'valueOf': return javaBool(args[0]?.kind === 'string' ? str.toLowerCase() === 'true' : a);
    case 'toString': return javaString(a ? 'true' : 'false');
    case 'hashCode': return javaInt(a ? 1231 : 1237);
    case 'compare': return javaInt(a === b ? 0 : a ? 1 : -1);
    case 'logicalAnd': return javaBool(a && b);
    case 'logicalOr': return javaBool(a || b);
    case 'logicalXor': return javaBool(a !== b);
  }
  return undefined;
}

/** Character's statics (#66): Unicode's tests and single-character case mappings, as the JDK defines them (characters.ts); digits and surrogates (#75). */
function characterWrapper(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const code = args.length > 0 ? Math.trunc(javaValueToNumber(args[0])) : 0;
  const ch = String.fromCharCode(code);
  // Own properties only: CHARACTER_TESTS.toString is Object's (Character.toString and valueOf broke on it).
  const test = Object.hasOwn(CHARACTER_TESTS, method) ? CHARACTER_TESTS[method] : undefined;
  if (test) return javaBool(test(code));
  // A char in, a char out; a code point (int) in, an int out.
  const sameKind = (v: number) => (args[0]?.kind === 'primitive' && args[0].javaType === 'int' ? javaInt(v) : javaChar(v));
  switch (method) {
    case 'toUpperCase': return sameKind(toUpperCaseChar(code));
    case 'toLowerCase': return sameKind(toLowerCaseChar(code));
    case 'getNumericValue': return javaInt(characterValue(code));
    case 'valueOf': return { ...javaChar(code), boxed: true };
    case 'toString': return javaString(args[0]?.kind === 'primitive' && args[0].javaType === 'int' ? String.fromCodePoint(code) : ch);
    case 'hashCode': return javaInt(code);
    case 'compare': return javaInt(code - Math.trunc(javaValueToNumber(args[1])));
    case 'digit': return javaInt(digitValue(code, javaValueToNumber(args[1]) | 0));
    case 'forDigit': {
      const radix = javaValueToNumber(args[1]) | 0;
      return javaChar(code >= radix || code < 0 || radix < 2 || radix > 36 ? 0 : code < 10 ? 48 + code : 87 + code);
    }
    case 'toChars': {
      if (code < 0 || code > 0x10ffff) throw new StdlibError(`IllegalArgumentException: Not a valid Unicode code point: 0x${(code >>> 0).toString(16).toUpperCase()}`);
      const s = String.fromCodePoint(code);
      return { kind: 'arrayRef', heapId: ctx.allocArray('char', Array.from({ length: s.length }, (_, i) => javaChar(s.charCodeAt(i)))) };
    }
    case 'charCount': return javaInt(code >= 0x10000 ? 2 : 1);
    case 'isValidCodePoint': return javaBool(code >= 0 && code <= 0x10ffff);
    case 'isBmpCodePoint': return javaBool(code >= 0 && code <= 0xffff);
    case 'isSupplementaryCodePoint': return javaBool(code >= 0x10000 && code <= 0x10ffff);
    case 'isSurrogatePair': {
      const low = javaValueToNumber(args[1]);
      return javaBool(code >= 0xd800 && code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff);
    }
    case 'toCodePoint': return javaInt(((code - 0xd800) << 10) + (javaValueToNumber(args[1]) - 0xdc00) + 0x10000);
    case 'highSurrogate': return javaChar(((code >>> 10) + 0xd7c0) & 0xffff);
    case 'lowSurrogate': return javaChar((code & 0x3ff) + 0xdc00);
    case 'MIN_RADIX': case 'MAX_RADIX': return getStaticField('Character', method);
  }
  return undefined;
}

function stringStatic(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  switch (method) {
    case 'format': {
      // format(Locale, …) formats as the US does, whatever the locale (#71).
      if (args[0]?.kind === 'objectRef' && args[0].className === 'Locale') args = args.slice(1);
      if (args[0]?.kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "String.length()" because "s" is null', 0);
      const fmt = javaValueToString(args[0], ctx.heap);
      return javaString(javaFormat(fmt, args.slice(1), ctx.heap, formatHooks(ctx)));
    }
    case 'valueOf': case 'copyValueOf': {
      if (args.length === 0) return javaString('null');
      if (args[0].kind === 'string') return args[0]; // String.valueOf(s) is s itself
      const chars = charArrayText(args[0], ctx); // String.valueOf(char[]) is the characters, valueOf(char[], offset, count) some of them
      if (chars !== undefined && args.length >= 3) return javaString(charRange(chars, args[1], args[2]));
      return javaString(chars ?? (ctx.stringify ? ctx.stringify(args[0]) : javaValueToString(args[0], ctx.heap)));
    }
    case 'join': {
      if (args[0]?.kind === 'null') throw new JavaRuntimeError('NullPointerException', 'Cannot invoke "java.lang.CharSequence.toString()" because "delimiter" is null', 0);
      const delim = javaValueToString(args[0], ctx.heap);
      const rest = args.slice(1);
      if (rest.length === 1 && rest[0].kind === 'null') throw new StdlibError('NullPointerException');
      // join(delim, array) or join(delim, a, b, c)
      let parts: JavaValue[] = rest;
      if (rest.length === 1 && rest[0].kind === 'arrayRef') {
        const arr = ctx.heap.get(rest[0].heapId);
        if (arr && isJavaArray(arr)) parts = arr.elements;
      } else if (rest.length === 1 && rest[0].kind === 'objectRef') {
        parts = elementsOf(rest[0], ctx) ?? parts;
      }
      return javaString(parts.map(p => javaValueToString(p, ctx.heap)).join(delim));
    }
  }
  return undefined;
}

/** The system properties programs print: Java 21, in the browser. */
const PROPERTIES: Record<string, string> = {
  'java.version': '21', 'java.specification.version': '21', 'java.vm.specification.version': '21', 'java.class.version': '65.0', 'java.vendor': 'JavaTutor', 'java.vm.name': 'JavaTutor',
  'os.name': 'Browser', 'os.arch': 'web', 'os.version': '1', 'user.name': 'student', 'user.home': '/', 'user.dir': '/', 'java.io.tmpdir': '/tmp',
  'line.separator': '\n', 'file.separator': '/', 'path.separator': ':', 'file.encoding': 'UTF-8', 'stdout.encoding': 'UTF-8', 'user.language': 'en', 'user.country': 'US',
};

function systemMethod(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  switch (method) {
    case 'currentTimeMillis': return javaLong(BigInt(currentMillis(ctx)));
    // Never goes backwards (#133), from an origin of its own as Java's; browsers round it to 5 or 100 microseconds.
    case 'nanoTime': return javaLong(nanoTime(ctx));
    case 'lineSeparator': return javaString('\n');
    case 'exit': throw new HaltSignal();
    case 'identityHashCode': return javaInt(identityHashOf(args[0], ctx));
    case 'gc': return javaNull();
    case 'getenv':
      if (args[0].kind === 'null') throw new StdlibError('NullPointerException');
      return javaNull();
    case 'getProperty': {
      const key = args[0].kind === 'string' ? args[0].value : undefined;
      if (key === undefined) throw new StdlibError("NullPointerException: key can't be null");
      if (key === '') throw new StdlibError("IllegalArgumentException: key can't be empty");
      return Object.hasOwn(PROPERTIES, key) ? javaString(PROPERTIES[key]) : args[1] ?? javaNull();
    }
    case 'setIn': setSystemIn(args[0], ctx); return javaNull();
    case 'arraycopy':
      arraycopy(args[0], javaValueToNumber(args[1]) | 0, args[2], javaValueToNumber(args[3]) | 0, javaValueToNumber(args[4]) | 0, ctx);
      return javaNull();
  }
  return undefined;
}

function arraysMethod(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  if (method === 'stream') return streamStatic('Arrays', 'stream', args, ctx);
  const arrOf = (v: JavaValue) => (v?.kind === 'arrayRef' ? ctx.heap.get(v.heapId) : undefined);
  switch (method) {
    case 'toString': {
      // Elements print with their own toString() (#21).
      const arr = arrOf(args[0]);
      if (!arr || !isJavaArray(arr)) return javaString(args[0]?.kind === 'null' ? 'null' : '[]');
      return javaString('[' + arr.elements.map(e => text(e, ctx)).join(', ') + ']');
    }
    case 'deepToString': {
      const deep = (v: JavaValue): string => {
        if (v.kind === 'arrayRef') {
          const a = ctx.heap.get(v.heapId);
          if (a && isJavaArray(a)) return '[' + a.elements.map(deep).join(', ') + ']';
        }
        return text(v, ctx);
      };
      return javaString(deep(args[0]));
    }
    case 'hashCode': case 'deepHashCode': {
      const hash = (v: JavaValue): number => {
        const arr = arrOf(v);
        return arr && isJavaArray(arr) ? arr.elements.reduce((h, e) => (Math.imul(31, h) + (method === 'deepHashCode' ? hash(e) : hashCodeOf(e, ctx))) | 0, 1) : v?.kind === 'null' ? 0 : hashCodeOf(v, ctx);
      };
      return javaInt(hash(args[0]));
    }
    // #118's: setAll(a, i -> …), parallelPrefix(a, op), compare(a, b), mismatch(a, b).
    case 'setAll': case 'parallelPrefix': {
      const arr = arrOf(args[0]);
      if (!arr || !isJavaArray(arr) || args[1].kind === 'null') throw new StdlibError('NullPointerException');
      const { elements, elementType } = arr;
      const fn = elementType === 'int' ? 'applyAsInt' : elementType === 'long' ? 'applyAsLong' : elementType === 'double' ? 'applyAsDouble' : 'apply';
      const from = method === 'setAll' ? 0 : 1;
      for (let i = from; i < elements.length; i++) {
        const value = applyFunction(args[1], fn, method === 'setAll' ? [javaInt(i)] : [elements[i - 1], elements[i]], ctx);
        elements[i] = stored(value, elementType, ctx);
      }
      return javaNull();
    }
    case 'parallelSort': return arraysMethod('sort', args, ctx);
    case 'compare': case 'mismatch': {
      const [a, b] = [arrOf(args[0]), arrOf(args[1])];
      if (method === 'compare' && args[0].kind !== args[1].kind) return javaInt(args[0].kind === 'null' ? -1 : 1);
      if (!a || !b || !isJavaArray(a) || !isJavaArray(b)) {
        if (method === 'mismatch') throw new StdlibError('NullPointerException');
        return javaInt(0);
      }
      const cmp = args[2], n = Math.min(a.elements.length, b.elements.length);
      const primitive = isPrimitiveType(a.elementType);
      for (let i = 0; i < n; i++) {
        const [x, y] = [a.elements[i], b.elements[i]];
        if (method === 'mismatch') { if (!(x.kind === 'null' ? y.kind === 'null' : valuesEqual(x, y, ctx))) return javaInt(i); continue; }
        // A null element comes first; numbers as their wrapper's compare() has them, characters, shorts and bytes by their difference.
        const r = !cmp && (x.kind === 'null' || y.kind === 'null') ? (x.kind === y.kind ? 0 : x.kind === 'null' ? -1 : 1)
          : !cmp && x.kind === 'string' && y.kind === 'string' ? compareStrings(x.value, y.value)
          : primitive ? javaValueToNumber(callStaticMethod(BOXES[a.elementType], 'compare', [x, y], ctx)!) : compareWith(cmp, x, y, ctx);
        if (r !== 0) return javaInt(r);
      }
      return javaInt(method === 'mismatch' ? (a.elements.length === b.elements.length ? -1 : n) : a.elements.length - b.elements.length);
    }
    case 'sort': {
      // Arrays.sort(a), (a, cmp), (a, from, to) and (a, from, to, cmp).
      const arr = arrOf(args[0]);
      const cmp = isComparator(args[args.length - 1], ctx) ? args[args.length - 1] : undefined;
      const ranged = args.length >= 3;
      if (arr && isJavaArray(arr)) {
        if (ranged) {
          const from = javaValueToNumber(args[1]) | 0, to = javaValueToNumber(args[2]) | 0;
          rangeCheck(arr.elements.length, from, to);
          timSort(arr.elements, from, to, (a, b) => compareWith(cmp, a, b, ctx));
        } else {
          // Java's TimSort, whose comparisons a comparator or compareTo sees (#69).
          timSort(arr.elements, 0, arr.elements.length, (a, b) => compareWith(cmp, a, b, ctx));
        }
      }
      return javaNull();
    }
    case 'fill': {
      const arr = arrOf(args[0]);
      if (arr && isJavaArray(arr)) {
        if (args.length >= 4) {
          const from = javaValueToNumber(args[1]) | 0, to = javaValueToNumber(args[2]) | 0;
          rangeCheck(arr.elements.length, from, to);
          const value = stored(args[3], arr.elementType, ctx);
          for (let i = from; i < to; i++) arr.elements[i] = value;
        } else {
          const value = stored(args[1], arr.elementType, ctx);
          for (let i = 0; i < arr.elements.length; i++) arr.elements[i] = value;
        }
      }
      return javaNull();
    }
    case 'copyOf': case 'copyOfRange': {
      // A new array of the length asked for, then System.arraycopy of what the original has there, as the JDK does it (#67).
      const arr = arrOf(args[0]);
      if (!arr || !isJavaArray(arr)) throw new StdlibError('NullPointerException');
      const from = method === 'copyOf' ? 0 : javaValueToNumber(args[1]) | 0;
      const to = method === 'copyOf' ? javaValueToNumber(args[1]) | 0 : javaValueToNumber(args[2]) | 0;
      if (method === 'copyOf' && to < 0) throw new StdlibError(`NegativeArraySizeException: ${to}`);
      if (from > to) throw new StdlibError(`IllegalArgumentException: ${from} > ${to}`);
      const copy: JavaValue = { kind: 'arrayRef', heapId: ctx.allocArray(arr.elementType, Array.from({ length: to - from }, () => defaultValue(arr.elementType))) };
      arraycopy(args[0], from, copy, 0, Math.min(arr.elements.length - from, to - from), ctx);
      return copy;
    }
    case 'equals': case 'deepEquals': {
      // equals compares elements with equals(); deepEquals compares nested arrays by their elements too.
      const same = (a: JavaValue, b: JavaValue): boolean => {
        const x = arrOf(a), y = arrOf(b);
        if (!x || !isJavaArray(x) || !y || !isJavaArray(y)) return a.kind === 'null' && b.kind === 'null';
        if (x.elements.length !== y.elements.length) return false;
        return x.elements.every((e, i) => (method === 'deepEquals' && e.kind === 'arrayRef' && y.elements[i].kind === 'arrayRef'
          ? same(e, y.elements[i])
          : e.kind === 'null' ? y.elements[i].kind === 'null' : valuesEqual(e, y.elements[i], ctx)));
      };
      return javaBool(same(args[0], args[1]));
    }
    case 'binarySearch': {
      // (a, key), (a, key, cmp), (a, from, to, key) and (a, from, to, key, cmp)
      const arr = arrOf(args[0]);
      if (!arr || !isJavaArray(arr)) throw new StdlibError('NullPointerException');
      const ranged = args.length >= 4;
      const from = ranged ? javaValueToNumber(args[1]) | 0 : 0;
      const to = ranged ? javaValueToNumber(args[2]) | 0 : arr.elements.length;
      rangeCheck(arr.elements.length, from, to);
      const found = javaValueToNumber(binarySearch(arr.elements.slice(from, to), args[ranged ? 3 : 1], args[ranged ? 4 : 2], ctx));
      return javaInt(found >= 0 ? found + from : found - from);
    }
    case 'asList': {
      // A fixed-size list backed by the array (#21): Arrays.asList(array) writes through to it.
      // An int[] isn't an array of objects, so Arrays.asList(ints) is a list holding the one array.
      const a = args.length === 1 ? arrOf(args[0]) : undefined;
      if (a && isJavaArray(a) && !isPrimitiveType(a.elementType)) return fixedSizeList(args[0], ctx);
      return fixedSizeList({ kind: 'arrayRef', heapId: ctx.allocArray('Object', args.slice()) }, ctx);
    }
  }
  return undefined;
}

function objectsMethod(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  switch (method) {
    case 'equals': return javaBool(valuesEqual(args[0], args[1], ctx));
    case 'hashCode': return javaInt(hashCodeOf(args[0], ctx));
    case 'hash': {
      // Arrays.hashCode of the varargs array (#63): Objects.hash(1, 2) is 994; a null array's is 0.
      const values = varargValues(args, 0, ctx);
      if (!values) return javaInt(0);
      let h = 1;
      for (const a of values) h = (Math.imul(31, h) + hashCodeOf(a, ctx)) | 0;
      return javaInt(h);
    }
    case 'isNull': return javaBool(args[0]?.kind === 'null');
    case 'nonNull': return javaBool(args[0]?.kind !== 'null');
    case 'requireNonNull':
      if (args[0]?.kind === 'null') {
        // requireNonNull(obj, message) or (obj, messageSupplier), whose message is the supplier's (none for a null supplier).
        const message = args[1]?.kind === 'objectRef' ? applyFunction(args[1], 'get', [], ctx) : args[1];
        throw new StdlibError(message && message.kind !== 'null' ? `NullPointerException: ${javaValueToString(message, ctx.heap)}` : 'NullPointerException');
      }
      return args[0];
    // Java 9's (#75): the default when the value is null, which mustn't be null itself.
    case 'requireNonNullElse':
      if (args[0]?.kind !== 'null') return args[0];
      if (args[1]?.kind === 'null') throw new StdlibError('NullPointerException: defaultObj');
      return args[1];
    case 'requireNonNullElseGet': {
      if (args[0]?.kind !== 'null') return args[0];
      if (args[1]?.kind === 'null') throw new StdlibError('NullPointerException: supplier');
      const made = applyFunction(args[1], 'get', [], ctx);
      if (made.kind === 'null') throw new StdlibError('NullPointerException: supplier.get()');
      return made;
    }
    case 'checkIndex': {
      // Preconditions.outOfBoundsCheckIndex's message; a long index (and length) gives a long.
      const index = numberAs(args[0], 'long') as bigint, length = numberAs(args[1], 'long') as bigint;
      if (index < 0n || index >= length) throw new StdlibError(`IndexOutOfBoundsException: Index ${index} out of bounds for length ${length}`);
      return args[0];
    }
    case 'compare': {
      // compare(a, b, c): 0 for the same object (null included) without calling c.
      const [a, b] = args;
      const same = a === b || (a.kind === 'null' && b.kind === 'null') || (a.kind === 'objectRef' && b.kind === 'objectRef' && a.heapId === b.heapId);
      return javaInt(same ? 0 : compareWith(args[2], a, b, ctx));
    }
    case 'toString':
      return javaString(args[0]?.kind === 'null'
        ? (args.length > 1 ? javaValueToString(args[1], ctx.heap) : 'null')
        : text(args[0], ctx));
  }
  return undefined;
}

/** A value as String.valueOf prints it, with a user class's own toString(). */
const text = (value: JavaValue, ctx: StdlibContext) => (ctx.stringify ? ctx.stringify(value) : javaValueToString(value, ctx.heap));

const isPrimitiveType = (type: string) => ['int', 'long', 'short', 'byte', 'char', 'double', 'float', 'boolean'].includes(type);

/** A type as Java names it in a message: `int`, `java.lang.String`, `Main$Point`, `java.lang.Object[]`. */
function javaTypeName(type: string, ctx: StdlibContext): string {
  if (type.endsWith('[]')) return javaTypeName(type.slice(0, -2), ctx) + '[]';
  if (isPrimitiveType(type)) return type;
  const binary = ctx.binaryName?.(type) ?? type;
  return binary === type ? qualifiedLibraryName(type) : binary;
}

/**
 * System.arraycopy as the JVM checks it (#67): a null array is a
 * NullPointerException; then the arrays' types (both of one primitive type,
 * or both of objects); then the positions and length, with HotSpot's
 * messages; an array never changes its length. Objects are checked one by
 * one against the destination's element type, those before a mismatch
 * copied (an ArrayStoreException). Overlapping ranges copy as if through a
 * temporary array.
 */
export function arraycopy(src: JavaValue, srcPos: number, dest: JavaValue, destPos: number, length: number, ctx: StdlibContext): void {
  if (src?.kind === 'null' || dest?.kind === 'null') throw new StdlibError('NullPointerException');
  const typeOf = (v: JavaValue) => (v.kind === 'string' ? 'java.lang.String' : v.kind === 'objectRef' ? javaTypeName(v.className, ctx) : v.kind === 'primitive' ? v.javaType : 'Object');
  const s = src?.kind === 'arrayRef' ? ctx.heap.get(src.heapId) : undefined;
  const d = dest?.kind === 'arrayRef' ? ctx.heap.get(dest.heapId) : undefined;
  if (!s || !isJavaArray(s)) throw new StdlibError(`ArrayStoreException: arraycopy: source type ${typeOf(src)} is not an array`);
  if (!d || !isJavaArray(d)) throw new StdlibError(`ArrayStoreException: arraycopy: destination type ${typeOf(dest)} is not an array`);
  const kind = (a: { elementType: string }) => (isPrimitiveType(a.elementType) ? a.elementType : 'object array');
  if ((isPrimitiveType(s.elementType) || isPrimitiveType(d.elementType)) && s.elementType !== d.elementType) {
    throw new StdlibError(`ArrayStoreException: arraycopy: type mismatch: can not copy ${kind(s)}[] into ${kind(d)}[]`);
  }
  const bounds = (message: string) => new StdlibError(`ArrayIndexOutOfBoundsException: arraycopy: ${message}`);
  if (srcPos < 0) throw bounds(`source index ${srcPos} out of bounds for ${kind(s)}[${s.elements.length}]`);
  if (destPos < 0) throw bounds(`destination index ${destPos} out of bounds for ${kind(d)}[${d.elements.length}]`);
  if (length < 0) throw bounds(`length ${length} is negative`);
  if (srcPos + length > s.elements.length) throw bounds(`last source index ${srcPos + length} out of bounds for ${kind(s)}[${s.elements.length}]`);
  if (destPos + length > d.elements.length) throw bounds(`last destination index ${destPos + length} out of bounds for ${kind(d)}[${d.elements.length}]`);
  const copy = s.elements.slice(srcPos, srcPos + length);
  for (let i = 0; i < copy.length; i++) {
    if (!isPrimitiveType(d.elementType) && ctx.storeCheck?.(copy[i], d.elementType) !== undefined) {
      throw new StdlibError(`ArrayStoreException: arraycopy: element type mismatch: can not cast one of the elements of ${javaTypeName(s.elementType, ctx)}[] to the type of the destination array, ${javaTypeName(d.elementType, ctx)}`);
    }
    d.elements[destPos + i] = copy[i];
  }
}

/** Arrays.rangeCheck (#67): from after to is an IllegalArgumentException, either end outside the array an ArrayIndexOutOfBoundsException. */
function rangeCheck(length: number, from: number, to: number): void {
  if (from > to) throw new StdlibError(`IllegalArgumentException: fromIndex(${from}) > toIndex(${to})`);
  if (from < 0) throw new StdlibError(`ArrayIndexOutOfBoundsException: Array index out of range: ${from}`);
  if (to > length) throw new StdlibError(`ArrayIndexOutOfBoundsException: Array index out of range: ${to}`);
}

/** A value an array of this element type takes, or Java's ArrayStoreException naming the value's class (#67). */
function stored(value: JavaValue, elementType: string, ctx: StdlibContext): JavaValue {
  const refused = isPrimitiveType(elementType) ? undefined : ctx.storeCheck?.(value, elementType);
  if (refused !== undefined) throw new StdlibError(`ArrayStoreException: ${refused}`);
  return assignmentConversion(value, elementType);
}

/**
 * A variable-arity parameter's values, from position `from` (#63): the binder
 * packs a call's variable arguments into one array (or passes the array the
 * call gives), so they arrive as that array, whose elements they are;
 * undefined for a null array. Spread values (the stdlib's own callers and
 * tests) are taken as they are.
 */
function varargValues(args: JavaValue[], from: number, ctx: StdlibContext): JavaValue[] | undefined {
  if (args.length === from + 1) {
    const last = args[from];
    if (last.kind === 'null') return undefined;
    const arr = last.kind === 'arrayRef' ? ctx.heap.get(last.heapId) : undefined;
    if (arr && isJavaArray(arr) && !isPrimitiveType(arr.elementType)) return arr.elements;
  }
  return args.slice(from);
}

/** A collection's elements, for the methods that only read it; null is a NullPointerException. */
function listArg(value: JavaValue | undefined, ctx: StdlibContext): JavaValue[] {
  const els = elementsOf(value, ctx);
  if (!els) throw new StdlibError('NullPointerException');
  return els;
}

/** Collections.binarySearch and Arrays.binarySearch: the index, or -(insertion point) - 1. */
function binarySearch(els: JavaValue[], key: JavaValue, cmp: JavaValue | undefined, ctx: StdlibContext): JavaValue {
  let lo = 0, hi = els.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c = compareWith(cmp, els[mid], key, ctx);
    if (c < 0) lo = mid + 1;
    else if (c > 0) hi = mid - 1;
    else return javaInt(mid);
  }
  return javaInt(-(lo + 1));
}

/** `c.contains(e)`, through the collection's own contains(). */
const contains = (c: JavaValue, e: JavaValue, ctx: StdlibContext) => javaValueToBoolean(callInstanceMethod(c, 'contains', [e], ctx) ?? javaBool(false));

function collectionsMethod(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const index = (v: JavaValue) => javaValueToNumber(v) | 0;
  switch (method) {
    case 'sort':
      // list.sort(cmp): an immutable list refuses it, and ArrayList counts it as a change.
      if (args[0]?.kind !== 'objectRef') throw new StdlibError('NullPointerException');
      callInstanceMethod(args[0], 'sort', [args[1] ?? javaNull()], ctx);
      return javaNull();
    case 'reverseOrder':
      return libraryComparator('reverse', args[0], ctx);
    case 'reverse':
      rewriteList(args[0], ctx, els => els.reverse());
      return javaNull();
    case 'shuffle':
      // Java's: for i = size down to 2, swap i - 1 with rnd.nextInt(i), from the Random given (#68), so a seeded shuffle is the JDK's.
      rewriteList(args[0], ctx, els => {
        for (let i = els.length; i > 1; i--) {
          const j = args[1] ? javaValueToNumber(callInstanceMethod(args[1], 'nextInt', [javaInt(i)], ctx)!) : Math.floor(ctx.random() * i);
          [els[i - 1], els[j]] = [els[j], els[i - 1]];
        }
        return els;
      });
      return javaNull();
    case 'swap': swapElements(args[0], index(args[1]), index(args[2]), ctx); return javaNull();
    case 'fill':
      rewriteList(args[0], ctx, els => els.map(() => args[1]));
      return javaNull();
    case 'rotate':
      rewriteList(args[0], ctx, els => {
        const n = els.length;
        if (n === 0) return els;
        const d = ((index(args[1]) % n) + n) % n;
        return [...els.slice(n - d), ...els.slice(0, n - d)];
      });
      return javaNull();
    case 'max': case 'min': {
      const els = listArg(args[0], ctx);
      if (!els.length) throw new StdlibError('NoSuchElementException');
      const sign = method === 'max' ? 1 : -1;
      return els.reduce((m, e) => (sign * compareWith(args[1], e, m, ctx) > 0 ? e : m));
    }
    case 'frequency': {
      const o = args[1];
      return javaInt(listArg(args[0], ctx).filter(e => (o.kind === 'null' ? e.kind === 'null' : valuesEqual(o, e, ctx))).length);
    }
    case 'disjoint':
      return javaBool(!listArg(args[0], ctx).some(e => contains(args[1], e, ctx)));
    case 'nCopies': {
      const n = index(args[0]);
      if (n < 0) throw new StdlibError(`IllegalArgumentException: List length = ${n}`);
      return immutableList(Array.from({ length: n }, () => args[1]), ctx, 'nCopies');
    }
    case 'emptyList': return immutableList([], ctx, 'emptyList');
    case 'emptySet': return immutableSet([], false, ctx, method);
    case 'emptyMap': return immutableMap([], [], false, ctx, method);
    case 'singletonList': return immutableList([args[0]], ctx, 'singletonList');
    case 'singleton': return immutableSet([args[0]], false, ctx, method);
    case 'singletonMap': return immutableMap([args[0]], [args[1]], false, ctx, method);
    case 'binarySearch': return binarySearch(listArg(args[0], ctx), args[1], args[2], ctx);
    case 'unmodifiableList': case 'unmodifiableSet': case 'unmodifiableMap': case 'unmodifiableCollection':
    case 'unmodifiableSortedSet': case 'unmodifiableSortedMap': case 'unmodifiableNavigableSet': case 'unmodifiableNavigableMap':
      return unmodifiableView(args[0], ctx, method);
    case 'synchronizedList': case 'synchronizedSet': case 'synchronizedMap':
      return args[0]; // one thread, so the collection itself
    // #118's.
    case 'copy': {
      const [to, from] = [listArg(args[0], ctx), listArg(args[1], ctx).slice()];
      if (from.length > to.length) throw new StdlibError('IndexOutOfBoundsException: Source does not fit in dest');
      from.forEach((e, i) => callInstanceMethod(args[0], 'set', [javaInt(i), e], ctx));
      return javaNull();
    }
    case 'replaceAll': {
      let changed = false;
      listArg(args[0], ctx).slice().forEach((e, i) => {
        if (!(args[1].kind === 'null' ? e.kind === 'null' : valuesEqual(args[1], e, ctx))) return;
        callInstanceMethod(args[0], 'set', [javaInt(i), args[2]], ctx);
        changed = true;
      });
      return javaBool(changed);
    }
    case 'indexOfSubList': case 'lastIndexOfSubList': {
      const [source, target] = [listArg(args[0], ctx), listArg(args[1], ctx)];
      const at = (i: number) => target.every((t, j) => (t.kind === 'null' ? source[i + j].kind === 'null' : valuesEqual(t, source[i + j], ctx)));
      const places = Array.from({ length: Math.max(source.length - target.length + 1, 0) }, (_, i) => i);
      return javaInt((method === 'indexOfSubList' ? places : places.reverse()).find(at) ?? -1);
    }
    case 'enumeration': { const items = listArg(args[0], ctx); return enumeration(() => items, undefined, ctx); }
    case 'list': {
      const items: JavaValue[] = [];
      while (javaValueToBoolean(callInstanceMethod(args[0], 'hasMoreElements', [], ctx)!)) items.push(callInstanceMethod(args[0], 'nextElement', [], ctx)!);
      return allocCollection('ArrayList', items, 'Object', ctx);
    }
    case 'emptyIterator': return libraryIterator([][Symbol.iterator](), ctx);
    case 'addAll': {
      // Collections.addAll(c, elements...): each element of the varargs array (#63) through c.add().
      const elements = varargValues(args, 1, ctx);
      if (args[0]?.kind !== 'objectRef' || !elements) throw new StdlibError('NullPointerException');
      let changed = false;
      for (const e of elements) changed = javaValueToBoolean(callInstanceMethod(args[0], 'add', [e], ctx) ?? javaBool(false)) || changed;
      return javaBool(changed);
    }
  }
  return undefined;
}

/** EnumSet's makers (#118): of, allOf(Day.class), noneOf, range, copyOf, complementOf. */
function enumSetOf(method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const universe = (v: JavaValue) => {
    const all = v.kind === 'null' ? undefined : ctx.enumConstants?.(v);
    if (!all) throw new StdlibError(v.kind === 'null' ? 'NullPointerException' : 'ClassCastException: class not an enum');
    return all;
  };
  switch (method) {
    case 'noneOf': return enumSet([], universe(args[0]), ctx);
    case 'allOf': { const all = universe(args[0]); return enumSet(all, all, ctx); }
    case 'of': return enumSet([args[0], ...(varargValues(args, 1, ctx) ?? [])], universe(args[0]), ctx);
    case 'range': {
      const all = universe(args[0]);
      const at = (v: JavaValue) => all.findIndex(c => c.kind === 'objectRef' && v.kind === 'objectRef' && c.heapId === v.heapId);
      const [from, to] = [at(args[0]), at(args[1])];
      if (from > to) throw new StdlibError(`IllegalArgumentException: ${text(args[0], ctx)} > ${text(args[1], ctx)}`);
      return enumSet(all.slice(from, to + 1), all, ctx);
    }
    case 'copyOf': case 'complementOf': {
      const items = listArg(args[0], ctx);
      const known = builtinObject(args[0], ctx)?.native as JavaValue[] | undefined;
      if (!known && !items.length) throw new StdlibError('IllegalArgumentException: Collection is empty');
      const all = known ?? universe(items[0]);
      if (method === 'copyOf') return enumSet(items, all, ctx);
      const has = new Set(items.map(v => (v as { heapId: string }).heapId));
      return enumSet(all.filter(c => !has.has((c as { heapId: string }).heapId)), all, ctx);
    }
  }
  return undefined;
}

/**
 * List.of, Set.of, Map.of, their copyOf, and Map.entry: immutable (#21).
 * They refuse null, and Set.of and Map.of refuse duplicates.
 */
function factoryOf(className: string, method: string, args: JavaValue[], ctx: StdlibContext): JavaValue | undefined {
  const requireNonNull = (values: JavaValue[]) => {
    if (values.some(v => v.kind === 'null')) throw new StdlibError('NullPointerException');
    return values;
  };
  if (className === 'Map' && method === 'entry') {
    const [key, value] = requireNonNull(args.slice(0, 2));
    return immutableEntry(key, value, ctx, 'entry');
  }
  if (className === 'Map' && method === 'ofEntries') {
    const entries = requireNonNull((varargValues(args, 0, ctx) ?? []).slice());
    const part = (name: string) => entries.map(e => callInstanceMethod(e, name, [], ctx)!);
    return immutableMap(requireNonNull(part('getKey')), requireNonNull(part('getValue')), true, ctx);
  }
  if (method === 'copyOf') {
    if (className === 'Map') {
      if (args[0]?.kind !== 'objectRef') throw new StdlibError('NullPointerException');
      const keys = (elementsOf(callInstanceMethod(args[0], 'keySet', [], ctx), ctx) ?? []).slice();
      const values = keys.map(k => callInstanceMethod(args[0], 'get', [k], ctx)!);
      return immutableMap(requireNonNull(keys), requireNonNull(values), false, ctx);
    }
    const items = requireNonNull(listArg(args[0], ctx).slice());
    return className === 'List' ? immutableList(items, ctx) : className === 'Set' ? immutableSet(items, false, ctx) : undefined;
  }
  if (method !== 'of') return undefined;
  if (className === 'Map') {
    const keys: JavaValue[] = [], values: JavaValue[] = [];
    for (let i = 0; i + 1 < args.length; i += 2) { keys.push(args[i]); values.push(args[i + 1]); }
    return immutableMap(requireNonNull(keys), requireNonNull(values), true, ctx);
  }
  // List.of(array) has the array's elements (its varargs parameter).
  const arr = args.length === 1 && args[0].kind === 'arrayRef' ? ctx.heap.get(args[0].heapId) : undefined;
  const items = arr && isJavaArray(arr) && !isPrimitiveType(arr.elementType) ? arr.elements.slice() : args.slice();
  if (className === 'List') return immutableList(requireNonNull(items), ctx);
  if (className === 'Set') return immutableSet(requireNonNull(items), true, ctx);
  return undefined;
}
