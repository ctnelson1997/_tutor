/**
 * Java standard-library subset, implemented as pure functions over a small
 * StdlibContext. Wired into the interpreter's method-dispatch, object-creation,
 * and for-each paths. See individual modules for coverage.
 */

export type { StdlibContext } from './context';
export { HaltSignal, StdlibError, StdlibThrow } from './context';
export { callStaticMethod, getStaticField } from './statics';
export { javaFormat, formatPieces } from './format';
export {
  newBuiltin,
  callInstanceMethod,
  getIterableElements,
  forEachIterator,
  isBuiltinCollection,
  scannerRemaining,
  tokenizerRemaining,
} from './collections';
export { LIST_LIKE, SET_LIKE, MAP_LIKE, VIEW_CLASSES } from './classNames';
export { charArrayText, valuesEqual, libraryEquals, elementsOf } from './util';
export { hashCodeOf, libraryHashCode, identityHashCode, formatHooks } from './hashing';
export { selfCalling, FILLED_BY } from './selfCalls';
export { definedClass, enumValues } from './registry';
import './values';
import './bigNumbers';
import './decimalFormat';
import './atomics';
import './matcher';
import './time';
import './uuid';
import './concurrent';
export { addStandardStreams, SYSTEM_OUT_ID, SYSTEM_ERR_ID, SYSTEM_IN_ID, systemInMethod, printMethod, bytesText, writeText } from './io';
export {
  isExceptionClass,
  newException,
  exceptionMethod,
  exceptionAssignable,
  formatException,
  qualifiedExceptionName,
  throwableState,
  throwableFromArgs,
} from './exceptions';
export { stringMethod, stringBuilderMethod, newStringBuilder, boxedMethod, newString, stringHashCode, boxedHashCode } from './strings';
export { isLibraryInstance, runtimeClass } from './runtimeClass';
export { isLibrarySubtype, isStringType, isBoxedInstanceOf, isKnownLibraryType } from './hierarchy';
