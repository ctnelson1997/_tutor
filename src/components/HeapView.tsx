import { memo, useState, useMemo } from 'react';
import { Card, ButtonGroup, Button } from 'react-bootstrap';
import { useStore } from '../store/useStore';
import { useEngine } from '../engines/useEngine';
import type { HeapObject, RuntimeValue, StackFrame } from '../types/snapshot';
import type { HeapTypeDisplay } from '../types/engine';
import { getChangedKeys } from '../utils/diffSnapshots';
import { promoteToHeap } from '../utils/promoteToHeap';
import { NAME_CUT, VALUE_CUT, primitiveText, propertyKeyText, type Cut } from '../utils/valueDisplay';
import DraggableCard from './DraggableCard';
import ValueText from './ValueText';

function ValueDisplay({ value, cut, floor = 16 }: { value: RuntimeValue; cut?: Cut; floor?: number }) {
  if (value.type === 'ref') {
    return (
      <span
        className="ref-dot"
        id={`heap-ref-${value.heapId}`}
        title={`→ heap#${value.heapId}`}
      />
    );
  }

  return (
    <span className={value.type === 'empty' ? 'primitive-value value-empty' : 'primitive-value'} style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
      <ValueText text={primitiveText(value)} cut={cut} floor={floor} />
    </span>
  );
}

function ArrayDisplay({ obj, changedKeys, step }: { obj: HeapObject; changedKeys: Set<string>; step: number }) {
  return (
    <div className="array-cells">
      {obj.properties.map((prop, i) => {
        const isChanged = changedKeys.has(`heap:${obj.id}:${prop.key}`);
        return (
          <div key={isChanged ? `${i}-${step}` : i} className={`array-cell${isChanged ? ' value-changed' : ''}`}>
            <span className="cell-index">{prop.key}</span>
            <ValueDisplay value={prop.value} />
          </div>
        );
      })}
      {obj.properties.length === 0 && (
        <div className="array-cell text-muted" style={{ fontStyle: 'italic' }}>
          empty
        </div>
      )}
    </div>
  );
}

/** A set's elements as cells without positions: a set has no order to show and no index to use (#81). */
function SetDisplay({ obj, changedKeys, step }: { obj: HeapObject; changedKeys: Set<string>; step: number }) {
  return (
    <div className="array-cells">
      {obj.properties.map((prop) => {
        const isChanged = changedKeys.has(`heap:${obj.id}:${prop.key}`);
        return (
          <div key={isChanged ? `${prop.key}-${step}` : prop.key} className={`array-cell${isChanged ? ' value-changed' : ''}`}>
            <ValueDisplay value={prop.value} />
          </div>
        );
      })}
      {obj.properties.length === 0 && (
        <div className="array-cell text-muted" style={{ fontStyle: 'italic' }}>
          empty
        </div>
      )}
    </div>
  );
}

/** A key keeps this many characters on its line however long the value beside it is (#130). */
const KEY_FLOOR = 24;

function ObjectDisplay({ obj, changedKeys, step, empty = 'empty object' }: { obj: HeapObject; changedKeys: Set<string>; step: number; empty?: string }) {
  return (
    <table className="w-100">
      <tbody>
        {obj.properties.map((prop, i) => {
          const isChanged = changedKeys.has(`heap:${obj.id}:${prop.key}`);
          return (
            <tr key={i}>
              <td style={{ fontFamily: 'monospace', fontWeight: 500, fontSize: '0.8rem' }}>
                {/* A Map's key is a value: an object key points at its object (#48). */}
                {/* A Python dict's key too (#57): "1" and 1 apart. Any other name as it is, unless it would look like another. */}
                {prop.keyValue
                  ? <ValueDisplay value={prop.keyValue} cut={NAME_CUT} floor={KEY_FLOOR} />
                  : <span className="primitive-value"><ValueText text={propertyKeyText(prop.key)} cut={NAME_CUT} floor={KEY_FLOOR} /></span>}
              </td>
              <td className="text-end ps-2">
                <span key={isChanged ? step : undefined} className={isChanged ? 'value-changed' : undefined}>
                  <ValueDisplay value={prop.value} />
                </span>
              </td>
            </tr>
          );
        })}
        {obj.properties.length === 0 && (
          <tr>
            <td colSpan={2} className="text-muted" style={{ fontStyle: 'italic' }}>
              {empty}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/**
 * A list's or set's elements as cells and, under them, the attributes of an
 * object whose class extends one (`.name`, a Python list subclass's or a Java
 * class's that extends ArrayList, #118): never cells, which would read as
 * elements.
 */
function CellsDisplay({ obj, changedKeys, step, Cells }: { obj: HeapObject; changedKeys: Set<string>; step: number; Cells: typeof ArrayDisplay }) {
  const attributes = obj.properties.filter(p => p.key.startsWith('.'));
  if (attributes.length === 0) return <Cells obj={obj} changedKeys={changedKeys} step={step} />;
  return (
    <>
      <Cells obj={{ ...obj, properties: obj.properties.filter(p => !p.key.startsWith('.')) }} changedKeys={changedKeys} step={step} />
      <ObjectDisplay obj={{ ...obj, properties: attributes }} changedKeys={changedKeys} step={step} />
    </>
  );
}

function FunctionDisplay({ obj }: { obj: HeapObject }) {
  const name = obj.label || 'anonymous';
  // A Java lambda or method reference is labeled with its source, a JS
  // function with its name, a Python function with its parameters (#82,
  // `add(a, b)`), a Python property as `@property name` (read, not called),
  // or `@cached_property name`.
  const shown = /->|::/.test(name) || /^@(cached_)?property /.test(name) || name.endsWith(')') ? name : `${name}()`;
  return (
    <div style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
      <span style={{ color: '#6f42c1' }}>ƒ</span>{' '}
      <ValueText text={shown} />
    </div>
  );
}

const PRIMITIVE_HEAP_TYPES = new Set(['int', 'float', 'complex', 'str', 'bool', 'NoneType']);

function PrimitiveDisplay({ obj }: { obj: HeapObject }) {
  const colorMap: Record<string, string> = {
    int: '#0d6efd',
    float: '#0d6efd',
    complex: '#0d6efd',
    str: '#198754',
    bool: '#fd7e14',
    NoneType: '#6c757d',
  };
  const color = colorMap[obj.objectType] || '#333';

  return (
    <div className="primitive-value" style={{ fontFamily: 'monospace', fontSize: '0.85rem', color, textAlign: 'center', padding: '0.15rem 0' }}>
      <ValueText text={obj.label ?? ''} />
    </div>
  );
}

const defaultTypeConfig: Record<string, HeapTypeDisplay> = {
  array: { label: 'Array', variant: 'info' },
  object: { label: 'Object', variant: 'warning' },
  function: { label: 'Function', variant: 'dark' },
  class: { label: 'Class', variant: 'warning' },
  date: { label: 'Date', variant: 'warning' },
  regexp: { label: 'RegExp', variant: 'warning' },
  map: { label: 'Map', variant: 'warning' },
  set: { label: 'Set', variant: 'warning' },
  error: { label: 'Error', variant: 'warning' },
};

export function HeapCard({ obj, changedKeys, step, typeConfig }: { obj: HeapObject; changedKeys: Set<string>; step: number; typeConfig: Record<string, HeapTypeDisplay> }) {
  const config = typeConfig[obj.objectType] ?? { label: obj.objectType, variant: 'warning' };

  // A type drawn by its label alone (a Python value such as range(0, 10), #81) has no type name in its header.
  const label = obj.label
    ? (config.label ? `${config.label}: ${obj.label}` : obj.label)
    : config.label;

  const variant = config.variant;
  // A type drawn by its name alone (a Python module, bytes) has no body when it has nothing to show.
  const headerOnly = config.empty === null && obj.properties.length === 0;

  return (
    <Card className="heap-card mb-2" border={variant} id={`heap-${obj.id}`}>
      <Card.Header className={`bg-${variant} bg-opacity-25`}>
        <ValueText text={label} cut={headerOnly ? VALUE_CUT : NAME_CUT} />
        <span className="text-muted ms-1" style={{ fontSize: '0.65rem' }}>
          #{obj.id}
        </span>
      </Card.Header>
      {!headerOnly && <Card.Body>
        {PRIMITIVE_HEAP_TYPES.has(obj.objectType) ? (
          <PrimitiveDisplay obj={obj} />
        ) : obj.objectType === 'array' || obj.objectType === 'list' || obj.objectType === 'tuple' || obj.objectType === 'deque' ? (
          <CellsDisplay obj={obj} changedKeys={changedKeys} step={step} Cells={ArrayDisplay} />
        ) : obj.objectType === 'set' ? (
          <CellsDisplay obj={obj} changedKeys={changedKeys} step={step} Cells={SetDisplay} />
        ) : obj.objectType === 'function' ? (
          <>
            <FunctionDisplay obj={obj} />
            {/* What a Java lambda captured. */}
            {obj.properties.length > 0 && <ObjectDisplay obj={obj} changedKeys={changedKeys} step={step} />}
          </>
        ) : (
          <ObjectDisplay obj={obj} changedKeys={changedKeys} step={step} empty={config.empty ?? undefined} />
        )}
      </Card.Body>}
    </Card>
  );
}

type HeapFilter = 'all' | 'current';

/**
 * Collect all heap IDs reachable from the current execution context.
 * Walks the top frame (plus parent if top is a block scope), including
 * closure vars and thisArg, then transitively follows refs through
 * heap object properties.
 */
function reachableHeapIds(callStack: StackFrame[], heap: HeapObject[]): Set<string> {
  // Collect direct refs from the current execution context
  const directRefs = new Set<string>();

  function addVarRefs(frame: StackFrame) {
    for (const v of frame.variables) {
      if (v.value.type === 'ref') directRefs.add(v.value.heapId);
    }
    if (frame.closureVars) {
      for (const v of frame.closureVars) {
        if (v.value.type === 'ref') directRefs.add(v.value.heapId);
      }
    }
    if (frame.thisArg && frame.thisArg.type === 'ref') {
      directRefs.add(frame.thisArg.heapId);
    }
  }

  // Walk from the top frame upward through any block scopes to the owning function frame
  for (let i = callStack.length - 1; i >= 0; i--) {
    addVarRefs(callStack[i]);
    if (!callStack[i].isBlockScope) break;
  }

  // Transitively follow refs through heap object properties
  const heapMap = new Map<string, HeapObject>();
  for (const obj of heap) heapMap.set(obj.id, obj);

  const reachable = new Set<string>();
  function visit(id: string) {
    if (reachable.has(id)) return;
    reachable.add(id);
    const obj = heapMap.get(id);
    if (!obj) return;
    for (const prop of obj.properties) {
      if (prop.value.type === 'ref') visit(prop.value.heapId);
      if (prop.keyValue?.type === 'ref') visit(prop.keyValue.heapId);
    }
  }
  for (const id of directRefs) visit(id);

  return reachable;
}

export default memo(function HeapView() {
  const snapshots = useStore((s) => s.snapshots);
  const currentStep = useStore((s) => s.currentStep);
  const [filter, setFilter] = useState<HeapFilter>('all');
  const hideFunctions = useStore((s) => s.hideFunctions);
  const setHideFunctions = useStore((s) => s.setHideFunctions);
  const showReferences = useStore((s) => s.showReferences);
  const setShowReferences = useStore((s) => s.setShowReferences);
  const language = useStore((s) => s.language);

  const engine = useEngine(language);
  const typeConfig = useMemo(
    () => ({ ...defaultTypeConfig, ...engine?.heapTypeConfig }),
    [engine],
  );

  const rawSnapshot = snapshots[currentStep];

  // When "show references" is on for Python, promote primitives to heap objects
  const snapshot = useMemo(
    () => rawSnapshot && showReferences && language === 'py' ? promoteToHeap(rawSnapshot) : rawSnapshot,
    [rawSnapshot, showReferences, language],
  );

  // Diff is always computed from original snapshots so change detection works correctly
  const changedKeys = useMemo(
    () => getChangedKeys(snapshots[currentStep - 1], snapshots[currentStep]),
    [snapshots, currentStep],
  );

  const visibleObjects = useMemo(() => {
    if (!snapshot || snapshot.heap.length === 0) return [];
    let objects = snapshot.heap;

    if (filter === 'current') {
      const reachable = reachableHeapIds(snapshot.callStack, snapshot.heap);
      objects = objects.filter((obj) => reachable.has(obj.id));
    }

    if (hideFunctions) {
      objects = objects.filter((obj) => obj.objectType !== 'function');
    }

    return objects;
  }, [snapshot, filter, hideFunctions]);

  if (snapshots.length === 0) return null;
  if (!snapshot) return null;

  const hasRawHeapObjects = rawSnapshot && rawSnapshot.heap.length > 0;

  return (
    <div>
      <div className="d-flex align-items-center gap-2 mb-2 flex-wrap">
        {hasRawHeapObjects && (
          <>
            <ButtonGroup size="sm">
              <Button
                variant={filter === 'all' ? 'primary' : 'outline-primary'}
                onClick={() => setFilter('all')}
                style={{ fontSize: '0.7rem' }}
                aria-pressed={filter === 'all'}
              >
                All frames
              </Button>
              <Button
                variant={filter === 'current' ? 'primary' : 'outline-primary'}
                onClick={() => setFilter('current')}
                style={{ fontSize: '0.7rem' }}
                aria-pressed={filter === 'current'}
              >
                Current frame
              </Button>
            </ButtonGroup>
            <Button
              variant={hideFunctions ? 'secondary' : 'outline-secondary'}
              size="sm"
              onClick={() => setHideFunctions(!hideFunctions)}
              style={{ fontSize: '0.7rem' }}
              aria-pressed={hideFunctions}
            >
              Hide functions
            </Button>
          </>
        )}
        {language === 'py' && (
          <Button
            variant={showReferences ? 'secondary' : 'outline-secondary'}
            size="sm"
            onClick={() => setShowReferences(!showReferences)}
            style={{ fontSize: '0.7rem' }}
            aria-pressed={showReferences}
          >
            Show primitives as references
          </Button>
        )}
      </div>
      {visibleObjects.length === 0 ? (
        <div className="text-muted" style={{ fontSize: '0.85rem', fontStyle: 'italic' }}>
          {hasRawHeapObjects ? 'No objects in this frame' : 'No heap objects'}
        </div>
      ) : (
        <div className="d-flex flex-wrap gap-2 align-items-start">
          {visibleObjects.map((obj) => (
            <DraggableCard key={obj.id}>
              <HeapCard obj={obj} changedKeys={changedKeys} step={currentStep} typeConfig={typeConfig} />
            </DraggableCard>
          ))}
        </div>
      )}
    </div>
  );
});
