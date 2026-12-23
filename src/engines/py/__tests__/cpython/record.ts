/**
 * Records a golden (#29): what CPython 3.12 (a fresh Pyodide under Node) does
 * with a program, run as `python -u main.py` would run it, plus a reference
 * trace of its steps.
 *
 * The reference trace is a minimal `sys.settrace` over the user's frames
 * (filename `main.py`): each call, line, return and exception event with its
 * line, the stack of user frames and each variable's reference repr (`_r`).
 * It is the ground truth for PyTutor's steps and variables, which the output
 * can't check. It reads a module frame's variables from `f_globals` (never
 * `f_locals`, which in 3.12 merges an inlined comprehension's hidden slots
 * into the globals), so it doesn't change what the program does; `py-golden`
 * also runs each program untraced and checks that.
 *
 * Used by scripts/py-golden.ts, which runs each case in a process of its own.
 */
import { MAX_GOLDEN_EVENTS, consoleLines, type ConsoleChunk, type PyGolden } from './corpus';
import { loadNodePyodide, stdinOf, type PyodideInterface } from './pyodideNode';

/** The recorder's budget: a program still running after this many seconds of its own, or 300,000 events, is endless. */
export const ENDLESS_AFTER_SECONDS = 5;

/** Python run in the recorder's Pyodide: unbuffered streams, so each write reaches its handler in program order (`python -u`). */
const UNBUFFERED_STREAMS = String.raw`
import sys, io
sys.stdout = io.TextIOWrapper(io.FileIO(1, 'w', closefd=False), encoding='utf-8', write_through=True)
sys.stderr = io.TextIOWrapper(io.FileIO(2, 'w', closefd=False), encoding='utf-8', errors='backslashreplace', write_through=True)
`;

/**
 * The recorder. Expects `__src` (the program) and `__traced` (whether to
 * record the reference trace) in its globals; evaluates to the result as JSON.
 */
export const REFERENCE_TRACER = String.raw`
import sys, json, types, traceback, linecache, time, builtins, dis, gc, inspect, re, functools
# The recorder's own builtins: a program that replaces builtins.str or
# builtins.len doesn't change what the recorder calls.
globals().update({_k: _v for _k, _v in vars(builtins).items() if not _k.startswith('_')})
import ast as _ast

_MAX_EVENTS = ${MAX_GOLDEN_EVENTS}
_MAX_COUNT = 100000
_ENDLESS_COUNT = 3 * _MAX_COUNT
_BUDGET = ${ENDLESS_AFTER_SECONDS}
_events = []
_truncated = False
_count = 0
_t0 = time.time()
_spent = 0.0   # the seconds the recorder itself took: the budget is the program's, on any machine

class _Endless(BaseException):
    pass

# The recursion limit as "python main.py" has it: the module frame is depth 1.
# Here Pyodide's and the recorder's frames lie below it (_base of them), so the
# real limit is the program's plus _base; the program sees its own limit
# (_limit, through sys.getrecursionlimit/setrecursionlimit). The trace
# function's own frames count against the limit too, so while tracing the real
# limit is _HEADROOM higher still, and a new frame deeper than _limit gets
# CPython's RecursionError from _trace.
_HEADROOM = 50
_limit = sys.getrecursionlimit()
_base = 0
_real_getlimit = sys.getrecursionlimit
_real_setlimit = sys.setrecursionlimit
_real_settrace = sys.settrace
_refused = set()
_RECORDER_FILE = sys._getframe().f_code.co_filename

# Whether a 'return' event is a frame unwinding (an exception leaving it) or
# yielding, CPython says itself: sys.monitoring's PY_UNWIND and PY_YIELD
# events come right after the legacy 'return' event of the same frame (#80,
# #61: the reference trace doesn't share PyTutor's rule for it). Only the
# frame's id is kept, never the frame.
_mon = sys.monitoring
_MON_TOOL = _mon.OPTIMIZER_ID
_last_return = [None, None]   # the id of the frame of the last 'return' event, and the event

def _mark_last_return(flag):
    if _last_return[0] == id(_real_getframe(2)):
        _last_return[1][flag] = True
    _last_return[0] = None

def _on_unwind(code, offset, exc):
    if code.co_filename == 'main.py':
        _mark_last_return('unwinding')

def _on_yield(code, offset, value):
    if code.co_filename == 'main.py':
        _mark_last_return('yield')

def _raised_here(frame, tb):
    # Where the program first saw the exception: no other frame of main.py in its traceback.
    while tb is not None:
        if tb.tb_frame is not frame and tb.tb_frame.f_code.co_filename == 'main.py':
            return False
        tb = tb.tb_next
    return True

def _getrecursionlimit():
    return _limit

def _setrecursionlimit(n):
    global _limit
    _real_setlimit(n + _base)
    _limit = n
    _real_setlimit(n + _base + (_HEADROOM if __traced else 0))

def _depth(frame):
    n = 0
    while frame is not None:
        n += 1
        frame = frame.f_back
    return n

def _retrace(frame, event, arg):
    # CPython turns tracing off when the trace function raises: back on at the next event.
    sys.setprofile(None)
    _real_settrace(_trace)

def _readable_locals(frame):
    # A class body whose code has fast locals (an inlined comprehension's,
    # PEP 709) can't be read through f_locals: 3.12 merges the hidden slots and
    # warns 'assigning None to unbound local' when tracing writes them back.
    code = frame.f_code
    if code.co_name == '<module>':
        return {k: v for k, v in frame.f_globals.items() if not k.startswith('__')}
    if not (code.co_flags & 1) and code.co_nlocals > 0:
        return None
    return dict(frame.f_locals)

def _digits(v):
    # From the logarithm: an int of millions of digits would take seconds to
    # compare with powers of ten, and the reference trace counts its digits at
    # every event; only one near a power of ten is compared with it.
    import math
    v = abs(v)
    if v < 10:
        return 1
    f = math.log10(v)
    n = int(f)
    if f - n < 1e-6 or n + 1 - f < 1e-6:
        p = round(f)
        return p + 1 if v >= 10 ** p else p
    return n + 1

def _r(v):
    t = type(v)
    if v is None or t in (bool, int, float, str, complex):
        try:
            s = repr(v)
        except ValueError:
            return '<int with %d digits>' % _digits(v)
        return s if len(s) <= 300 else s[:300] + '…'
    return '<' + t.__name__ + '>'

# ── What the program holds (#61) ──
#
# At every event the recorder reads each of the program's frames and every
# object they reach, from scratch: nothing is remembered but which objects the
# event before showed, by address and type (holding them would keep them
# alive, #78). An object is numbered when it is first reached and keeps its
# number while each event reaches it; a value refers to it as '<list #3>'.
# What only a frame that leaves held may be gone by the next event, and
# another object at its address: it doesn't keep its number (which it is would
# depend on the machine's memory). Two values with the same text that are two
# objects (a 1000 computed twice) are told apart as '1000' and '1000~2', in
# the order the event reaches them. The golden gives an object where it is
# new or changed, and a frame below the top where its variables changed since
# the trace last showed them. Everything is read through the built-in types'
# own methods, never the program's.
_ITEMS = 100     # how many items, and entries or attributes, an object is recorded with (its size besides)
_ENTRIES = 50
_numbers = {}    # id of an object the last event reached -> (its number, its type's id)
_next_number = 0
_described = {}  # its number -> its description at the last event
_frames = []     # what the last event read of each user frame, outermost first
_words = frozenset(re.findall(r'[^\W\d]\w*', __src))
_tname = type.__dict__['__name__'].__get__
_tdict = type.__dict__['__dict__'].__get__
_tmro = type.__dict__['__mro__'].__get__
_tbases = type.__dict__['__bases__'].__get__
_PRIMITIVES = (int, float, str, bool, complex, type(None))
_signatures = {}
_MAIN = 'main.py'

def _ours(cls):
    return _tdict(cls).get('__module__') == '__main__'

def _named(name):
    # A name the program writes, or one Python mangled from it (_Account__pin).
    i = name.find('__', 1)
    return name in _words or (name[:1] == '_' and i > 1 and name[i:] in _words)

def _params(f):
    # A function's parameters as inspect lists them, once for each code object
    # (the program's before it runs: it may replace the builtins inspect uses).
    code = f.__code__
    text = _signatures.get(code)
    if text is None:
        names = []
        starred = False
        P = inspect.Parameter
        ps = list(inspect.signature(f, follow_wrapped=False).parameters.values())
        for i, p in enumerate(ps):
            if p.kind is P.KEYWORD_ONLY and not starred:
                names.append('*')
                starred = True
            starred = starred or p.kind is P.VAR_POSITIONAL
            names.append({P.VAR_POSITIONAL: '*', P.VAR_KEYWORD: '**'}.get(p.kind, '') + p.name)
            if p.kind is P.POSITIONAL_ONLY and (i + 1 == len(ps) or ps[i + 1].kind is not P.POSITIONAL_ONLY):
                names.append('/')
        text = _signatures[code] = '(' + ', '.join(names) + ')'
    return text

def _learn_signatures(code):
    # Every function in the program's code.
    for c in code.co_consts:
        if type(c) is types.CodeType:
            if c.co_flags & inspect.CO_OPTIMIZED and c.co_name != '<genexpr>':
                _params(types.FunctionType(c, {}, closure=tuple(types.CellType() for _ in c.co_freevars)))
            _learn_signatures(c)

def _def_name(f):
    # A function's name with its class, without the functions it was defined in.
    return f.__qualname__.split('<locals>.')[-1]

def _holds_ours(v, depth=4):
    # Whether an object holds an instance of a class of the program's (its repr could run the program's code).
    for x in gc.get_referents(v):
        t = type(x)
        if issubclass(t, (type, types.FunctionType, types.ModuleType, types.CodeType, types.FrameType)):
            continue
        if _ours(t) or (depth > 0 and _holds_ours(x, depth - 1)):
            return True
    return False

def _slots(v):
    # In the order the classes declare them (a class's namespace has them sorted).
    out = {}
    for cls in _tmro(type(v)):
        declared = _tdict(cls).get('__slots__', ())
        for k in (declared,) if type(declared) is str else tuple(declared):
            if k[:2] == '__' and k[-2:] != '__':
                k = '_' + _tname(cls).lstrip('_') + k
            x = _tdict(cls).get(k)
            if type(x) is types.MemberDescriptorType:
                try:
                    out.setdefault(k, x.__get__(v))
                except AttributeError:
                    pass   # not set yet
    return out

def _bound_to(v, ref, d):
    # The object a method is bound to, but a library's hidden one (random.randint's).
    if v is not None and (_ours(type(v)) or type(v) in _PRIMITIVES or type(v) in (list, tuple, dict, set, frozenset, _deque)):
        d['self'] = ref(v)

# What a program can read of a library's object that has no __dict__ or keeps private what it does.
_DATA = {
    slice: ('start', 'stop', 'step'), types.CellType: ('cell_contents',), functools.partial: ('func', 'args', 'keywords'),
}
_ASYNC_STATE = ('_maxsize', '_queue', '_value', '_locked', '_state', '_coro', '_result', '_exception')

def _data(v, ref, d):
    t = type(v)
    found = {}
    for k in _ASYNC_STATE if t.__module__.split('.')[0] in ('asyncio', '_asyncio') else _DATA.get(t, ()):
        try:
            found[k] = ref(getattr(v, k))
        except (AttributeError, ValueError):
            pass   # none, or a cell with nothing in it yet
    if found:
        d['data'] = found

def _attributes(v, ref, d):
    # What an object's __dict__ and slots hold, but a library's private names.
    try:
        own = object.__getattribute__(v, '__dict__')
    except AttributeError:
        own = {}
    found = {**(own if type(own) is dict else {}), **_slots(v)}
    found = {k: x for k, x in found.items() if type(k) is str and (k[:1] != '_' or _named(k))}
    if found:
        d['attrs'] = {k: ref(x) for k, x in list(found.items())[:_ENTRIES]}
        if len(found) > _ENTRIES:
            d['attrCount'] = len(found)

def _describe(v, ref):
    t = type(v)
    d = {'type': _tname(t)}
    if issubclass(t, type):
        d = {'type': 'type', 'name': _tname(v)}
        if _ours(v):
            d['bases'] = [_tname(b) for b in _tbases(v) if b is not object]
            attrs = {}
            for k, x in _tdict(v).items():
                f = x
                if issubclass(type(x), (staticmethod, classmethod)):
                    f = x.__func__
                elif issubclass(type(x), property):
                    f = x.fget
                if type(f) is types.FunctionType and f.__code__.co_filename == _MAIN:
                    attrs[k] = x   # the program wrote it
                elif not _named(k) or k in ('__module__', '__qualname__', '__doc__', '__dict__', '__weakref__', '__annotations__', '__type_params__'):
                    continue       # Python's own, or a library's (an Enum's _member_map_)
                elif type(f) is types.FunctionType and k[:1] == '_':
                    continue       # one a library made (a dataclass's __init__, a named tuple's _replace)
                elif type(x) in (types.MemberDescriptorType, types.GetSetDescriptorType) or _tname(type(x)) == '_tuplegetter':
                    continue       # a slot's or a named tuple field's descriptor
                else:
                    attrs[k] = x
            d['attrs'] = {k: ref(x) for k, x in list(attrs.items())[:_ENTRIES]}
            if len(attrs) > _ENTRIES:
                d['attrCount'] = len(attrs)
    elif t is types.FunctionType:
        d['name'] = _def_name(v) + _params(v)
        if v.__code__.co_filename == _MAIN:
            code = v.__code__
            defaults = {}
            for name, x in zip(reversed(code.co_varnames[:code.co_argcount]), reversed(v.__defaults__ or ())):
                defaults[name] = x
            defaults = dict(reversed(defaults.items()))
            defaults.update({name: v.__kwdefaults__[name] for name in code.co_varnames[code.co_argcount:] if name in (v.__kwdefaults__ or {})})
            if defaults:
                d['defaults'] = {name: ref(x) for name, x in defaults.items()}
            cells = {}
            for name, cell in zip(code.co_freevars, v.__closure__ or ()):
                try:
                    if name != '__class__':
                        cells[name] = ref(cell.cell_contents)
                except ValueError:
                    pass   # not assigned yet
            if cells:
                d['closure'] = cells
    elif t is types.MethodType:
        f = v.__func__
        d['name'] = _def_name(f) + _params(f).replace('(self, ', '(').replace('(self)', '()').replace('(cls, ', '(').replace('(cls)', '()') if type(f) is types.FunctionType else _tname(type(f))
        _bound_to(v.__self__, ref, d)
    elif t in (types.BuiltinMethodType, types.MethodWrapperType):
        d['name'] = v.__qualname__ if type(v.__self__) is type else v.__name__
        _bound_to(v.__self__, ref, d)
    elif t in (types.MethodDescriptorType, types.WrapperDescriptorType, types.ClassMethodDescriptorType):
        d['name'] = v.__qualname__
    elif t in (staticmethod, classmethod, property, functools.cached_property, functools.singledispatchmethod):
        f = v.fget if t is property else v.__func__ if t in (staticmethod, classmethod) else v.func
        d['name'] = f.__name__ + ('' if t in (property, functools.cached_property) or type(f) is not types.FunctionType else _params(f)) if hasattr(f, '__name__') else ''
    elif issubclass(t, types.ModuleType):
        d['name'] = v.__name__
    elif t in (types.GeneratorType, types.CoroutineType, types.AsyncGeneratorType):
        frame = v.gi_frame if t is types.GeneratorType else v.cr_frame if t is types.CoroutineType else v.ag_frame
        d['name'] = (v.gi_code if t is types.GeneratorType else v.cr_code if t is types.CoroutineType else v.ag_code).co_name
        if frame is None:
            d['finished'] = True
        elif frame.f_code.co_filename == _MAIN:
            local = {k: ref(x) for k, x in frame.f_locals.items() if k[:1] != '.' and k != '__class__'}
            if local:
                d['locals'] = local
    elif t.__module__ == 'functools' and _tname(t) == '_lru_cache_wrapper':
        info = v.cache_info()
        d['name'] = _def_name(v.__wrapped__) + _params(v.__wrapped__)
        d['cached'] = info.currsize
        d['bounded'] = info.maxsize is not None
    elif issubclass(t, (list, tuple, set, frozenset, _deque)):
        base = next(b for b in (list, tuple, set, frozenset, _deque) if issubclass(t, b))
        items = []
        for x in base.__iter__(v):
            if len(items) == _ITEMS:
                break
            items.append(ref(x))
        d['items'] = items
        if base.__len__(v) > _ITEMS:
            d['size'] = base.__len__(v)
        if t is not base:
            d['base'] = _tname(base)
            fields = getattr(t, '_fields', None) or getattr(t, '__match_args__', None) if base is tuple else None
            if fields:
                d['fields'] = list(fields)
            _attributes(v, ref, d)
        if base is _deque and v.maxlen is not None:
            d['maxlen'] = v.maxlen
    elif issubclass(t, dict):
        order = _OrderedDict.__iter__(v) if issubclass(t, _OrderedDict) else dict.__iter__(v)
        entries = []
        for k in order:
            if len(entries) == _ENTRIES:
                break
            entries.append([ref(k), ref(dict.__getitem__(v, k))])
        d['entries'] = entries
        if dict.__len__(v) > _ENTRIES:
            d['size'] = dict.__len__(v)
        if t is not dict:
            d['base'] = 'dict'
            if issubclass(t, _defaultdict):
                f = v.default_factory
                d['factory'] = 'None' if f is None else getattr(f, '__name__', _tname(type(f)))
            _attributes(v, ref, d)
    elif t is types.MappingProxyType and type(gc.get_referents(v)[0]) is dict:
        d['entries'] = [[ref(k), ref(x)] for k, x in list(v.items())[:_ENTRIES]]
        if len(v) > _ENTRIES:
            d['size'] = len(v)
        d['base'] = 'dict'
    elif t in _VIEWS:
        d['view'] = _VIEWS[t]
        got = list(v)
        if _VIEWS[t] == 'items':
            d['entries'] = [[ref(k), ref(x)] for k, x in got[:_ENTRIES]]
        else:
            d['items'] = [ref(x) for x in got[:_ENTRIES]]
        if len(got) > _ENTRIES:
            d['size'] = len(got)
    elif t in _ITERATORS:
        # What it iterates over (a range's iterator doesn't keep the range), and how many items are left.
        over = gc.get_referents(v)
        d['left'] = v.__length_hint__()
        if over:
            d['over'] = ref(over[0])
        elif d['left']:
            d['next'] = _r(v.__reduce__()[1][0][0])
    elif issubclass(t, _Enum):
        d['member'] = v._name_
        d['value'] = ref(v._value_)
        _attributes(v, ref, d)
        for k in ('_name_', '_value_', '_sort_order_', '__objclass__'):
            d.get('attrs', {}).pop(k, None)
    elif issubclass(t, BaseException):
        d['args'] = ref(BaseException.args.__get__(v))
        _attributes(v, ref, d)
    else:
        for base in (int, float, str, complex):
            if issubclass(t, base):
                x = base.__new__(base, base.__str__(v)) if base is str else base.__add__(v, base())
                d['base'] = _tname(base)
                d['value'] = _r(x)
        _attributes(v, ref, d)
        if not any(_ours(c) for c in _tmro(t)):
            # A library's object: what it says of itself, without addresses
            # (one that holds an object of the program's could run its code).
            d['library'] = True
            if '__next__' in _tdict(t):
                d['iterator'] = True
            if t.__module__ == 'array':
                d['items'] = [_r(x) for x in v[:_ITEMS]]
                if len(v) > _ITEMS:
                    d['size'] = len(v)
                d['typecode'] = v.typecode
            elif t.__module__ == '_io' and hasattr(v, 'getvalue'):
                d['contents'] = '' if v.closed else _r(v.getvalue()) if type(v.getvalue()) is str else str(len(v.getvalue()))
            else:
                _data(v, ref, d)
                if not _holds_ours(v):
                    text = re.sub(r' at 0x[0-9a-f]+', '', repr(v))
                    d['repr'] = text if len(text) <= 300 else text[:300] + '\u2026'
    return d

import collections as _collections, enum as _enum_module
_deque = _collections.deque
_OrderedDict = _collections.OrderedDict
_defaultdict = _collections.defaultdict
_Enum = _enum_module.Enum
_VIEWS = {type(getattr(x, k)()): k for x in ({}, _OrderedDict()) for k in ('keys', 'values', 'items')}
_ITERATORS = {type(iter(x)) for x in ([], (), 'a', '\u00e9', range(1))} | {type(reversed([]))}

def _state(stack, event, extra):
    # What each frame of the stack shows (outermost first), the references of
    # the values in extra, and the objects that are new or changed since the
    # last event.
    global _next_number, _numbers, _described
    numbers = {}
    texts = {}       # a primitive's text -> {id of an object with that text: which one it is}
    queue = []
    marks = []       # the primitives and the objects reached from what is being read
    reached = []
    def ref(v):
        global _next_number
        t = type(v)
        if t in _PRIMITIVES:
            text = _r(v)
            known = texts.setdefault(text, {})
            n = known.get(id(v))
            if n is None:
                n = 1
                while n in known.values():
                    n += 1
                known[id(v)] = n
            marks.append((text, id(v), n))
            return text if n == 1 else '%s~%d' % (text, n)
        found = numbers.get(id(v))
        if found is None:
            found = _numbers.get(id(v))
            if found is None or found[1] != id(t):
                _next_number += 1
                found = (_next_number, id(t))
            numbers[id(v)] = found
            queue.append(v)
        reached.append(found[0])
        return '<%s #%d>' % (_tname(t), found[0])

    # A frame that can't have changed since the last event, and shows no
    # object, isn't read again (hundreds, deep in a recursion): a frame runs
    # only while it is on top, so only the innermost frame of the last event
    # still there, and those above it, can have run since; a closure can change
    # a variable with a cell at any time. (Nor can its marks have, while the
    # frames around it show what they did.)
    if event == 'call':
        del _frames[len(stack) - 1:]
    same = 0
    while same < len(stack) and same < len(_frames) and _frames[same]['id'] == id(stack[same]):
        same += 1
    frames = []
    as_before = True
    for i, frame in enumerate(stack):
        before = _frames[i] if i < same else None
        if i < same - 1 and before['still'] and as_before:
            for text, k, n in before['marks']:
                texts.setdefault(text, {})[k] = n
            frames.append(before)
            continue
        code = frame.f_code
        local = _readable_locals(frame)
        marks = []
        reached = []
        shown = {k: ref(v) for k, v in (local or {}).items()}
        cells = bool(code.co_cellvars or code.co_freevars) or code.co_name == '<module>'
        as_before = as_before and before is not None and before['marks'] == marks
        frames.append({'id': id(frame), 'shown': shown, 'readable': local is not None, 'marks': marks, 'reached': reached,
                       'still': not cells and len(marks) == len(shown)})
    marks = []
    reached = []
    values = [ref(v) for v in extra]
    kept = reached     # what the frames that stay hold, and what is handed back
    described = {}
    holds = {}
    changed = {}
    i = 0
    while i < len(queue):
        v = queue[i]
        n = numbers[id(v)][0]
        reached = []
        d = _describe(v, ref)
        holds[n] = reached
        described[n] = text = repr(d)   # (which tells a changed order too)
        if _described.get(n) != text:
            changed[n] = d
        i += 1
    if event == 'return':
        for f in frames[:-1]:
            kept = kept + f['reached']
        alive = set()
        while kept:
            n = kept.pop()
            if n not in alive:
                alive.add(n)
                kept += holds[n]
        numbers = {k: found for k, found in numbers.items() if found[0] in alive}
        described = {n: text for n, text in described.items() if n in alive}
    _numbers = numbers
    _described = described
    return frames, values, changed

def _user_frames(frame):
    out = []
    while frame is not None:
        if frame.f_code.co_filename == 'main.py':
            out.append(frame)
        frame = frame.f_back
    out.reverse()
    return out

def _user_stack(frame):
    # Outermost first, a run of frames of one name as 'name*n' (expandStack).
    names = []
    f = frame
    while f is not None:
        if f.f_code.co_filename == 'main.py':
            names.append(f.f_code.co_name)
        f = f.f_back
    runs = []
    for n in reversed(names):
        if runs and runs[-1][0] == n:
            runs[-1][1] += 1
        else:
            runs.append([n, 1])
    return [n if c == 1 else '%s*%d' % (n, c) for n, c in runs]

# A trace function the program sets (sys.settrace) gets the events CPython
# gives it, after the recorder's own, so the reference trace goes on.
_program_trace = None
_program_local = {}

def _program_settrace(function):
    global _program_trace
    _program_trace = function
    if function is None:
        _program_local.clear()

def _program_gettrace():
    return _program_trace

def _forward(frame, event, arg, result):
    if frame.f_code.co_filename == _RECORDER_FILE:
        return result
    if event == 'call':
        if _program_trace is not None:
            local = _program_trace(frame, event, arg)
            if local is not None:
                _program_local[frame] = local
    elif frame in _program_local:
        local = _program_local[frame](frame, event, arg)
        if local is None or event == 'return':
            del _program_local[frame]
        else:
            _program_local[frame] = local
    return _trace if frame in _program_local else result

_failure = None   # what went wrong in the recorder itself: the golden can't be trusted

def _trace(frame, event, arg):
    global _failure, _spent
    began = time.time()
    try:
        result = _record(frame, event, arg)
    except (RecursionError, _Endless):
        raise
    except BaseException:
        _failure = _failure or traceback.format_exc()
        return None
    finally:
        _spent += time.time() - began
    if _program_trace is not None or _program_local:
        return _forward(frame, event, arg, result)
    return result

def _record(frame, event, arg):
    global _truncated, _count
    if event == 'call' and _depth(frame) - _base > _limit:
        _refused.add(frame)
        sys.setprofile(_retrace)
        raise RecursionError('maximum recursion depth exceeded')
    if frame.f_code.co_filename != 'main.py' or frame in _refused:
        return None
    if event != 'exception':
        _count += 1
        if _count > _ENDLESS_COUNT or (_count % 256 == 0 and time.time() - _t0 - _spent > _BUDGET):
            raise _Endless()
    if len(_events) >= _MAX_EVENTS:
        _truncated = True
        return _trace
    ev = {'event': event, 'line': frame.f_lineno, 'stack': _user_stack(frame)}
    frames, values, objects = _state(_user_frames(frame), event, [arg] if event == 'return' else [])
    top = frames[-1]
    ev['locals'] = top['shown'] if top['readable'] else {'!unreadable': 'class body with an inlined comprehension'}
    outer = {str(i): f['shown'] for i, f in enumerate(frames[:-1]) if i >= len(_frames) or f is not _frames[i] and _frames[i]['shown'] != f['shown']}
    if outer:
        ev['outer'] = outer
    # A frame that returns or yields leaves the stack.
    _frames[:] = frames[:-1] if event == 'return' else frames
    if objects:
        ev['objects'] = objects
    if event == 'return':
        ev['value'] = values[0]
        code = frame.f_code
        if code.co_name != '<module>' and not (code.co_flags & 1):
            ev['classBody'] = True   # a class body, whose return value is Python's own
        if code.co_flags & 0x380:
            ev['awaiting'] = True    # a coroutine or async generator (a yield is an await's suspension)
        _last_return[0] = id(frame)
        _last_return[1] = ev
    elif event == 'exception':
        ev['exc'] = arg[0].__name__
        # Raised by the program's code: not a finished sub-iterator's
        # StopIteration ending a yield from or an await (SEND, END_SEND).
        if _raised_here(frame, arg[2]) and dis.opname[frame.f_code.co_code[frame.f_lasti]] not in ('SEND', 'END_SEND'):
            ev['raised'] = True
    _events.append(ev)
    return _trace

_endless = False
_exc = None
_compile_error = None
_tb = None
# The program's module as python main.py has it: __main__ in sys.modules,
# with the names CPython gives it, the builtins module as __builtins__,
# sys.argv, and the source as main.py in the working directory.
import importlib.machinery
_main = types.ModuleType('__main__')
_g = _main.__dict__
_g['__loader__'] = importlib.machinery.SourceFileLoader('__main__', 'main.py')
_g['__annotations__'] = {}
_g['__builtins__'] = builtins
_g['__file__'] = 'main.py'
_g['__cached__'] = None
sys.modules['__main__'] = _main
sys.argv = ['main.py']
sys.path[:] = dict.fromkeys(sys.path)   # (a restored interpreter has the working directory twice)
# The program's module frame is the outermost, as python main.py has it: the
# recorder's and Pyodide's frames below it are neither in a stack the program
# prints (traceback.print_stack()) nor reachable through sys._getframe.
_real_walk_stack = traceback.walk_stack
_real_getframe = sys._getframe

def _walk_program_stack(f):
    if f is None:
        yield from _real_walk_stack(f)
        return
    while f is not None and f.f_code.co_filename != _RECORDER_FILE:
        yield f, f.f_lineno
        f = f.f_back

def _getframe(depth=0, /):
    f = _real_getframe(1)
    for _ in range(max(depth, 0)):
        f = f.f_back
        if f is None or f.f_code.co_filename == _RECORDER_FILE:
            raise ValueError('call stack is not deep enough')
    return f

traceback.walk_stack = _walk_program_stack
sys._getframe = _getframe
# asyncio.run() as CPython runs it (Pyodide's own loop is always running,
# which asyncio.run() refuses): CPython's scheduling (BaseEventLoop), with a
# clock that moves to the next timer instead of waiting.
import asyncio.base_events, asyncio.events

class _VirtualClockLoop(asyncio.base_events.BaseEventLoop):
    def __init__(self):
        super().__init__()
        self._now = 0.0
        self._selector = self

    def time(self):
        return self._now

    def select(self, timeout):
        self._now += timeout or 0
        return []

    def _process_events(self, event_list):
        pass

    def _write_to_self(self):
        pass

class _VirtualClockPolicy(asyncio.events.BaseDefaultEventLoopPolicy):
    _loop_factory = _VirtualClockLoop

asyncio.events._set_running_loop(None)
asyncio.events.set_event_loop_policy(_VirtualClockPolicy())
with open('main.py', 'w', encoding='utf-8') as _f:
    _f.write(__src)
linecache.cache['main.py'] = (len(__src), None, __src.splitlines(True), 'main.py')
try:
    _code = compile(__src, 'main.py', 'exec')
except SyntaxError as ex:
    # An error only the compiler finds ('return' outside function) has no
    # source text when compile() is given a string; python main.py reads it
    # from the file, and shows the line and its carets.
    if ex.text is None and ex.lineno and 1 <= ex.lineno <= len(__src.splitlines()):
        ex.text = __src.splitlines(True)[ex.lineno - 1]
    _compile_error = {'class': type(ex).__name__, 'msg': ex.msg, 'line': ex.lineno, 'offset': ex.offset,
                      'text': ''.join(traceback.format_exception_only(type(ex), ex))}
if _compile_error is None:
    _base = _depth(_real_getframe())
    sys.getrecursionlimit = _getrecursionlimit
    sys.setrecursionlimit = _setrecursionlimit
    _real_setlimit(_limit + _base + (_HEADROOM if __traced else 0))
    if __traced:
        _learn_signatures(_code)
    # The recorder's own garbage isn't the program's to collect: python main.py has little.
    gc.collect()
    if __traced:
        sys.settrace = _program_settrace
        sys.gettrace = _program_gettrace
        _mon.use_tool_id(_MON_TOOL, 'reference trace')
        _mon.register_callback(_MON_TOOL, _mon.events.PY_UNWIND, _on_unwind)
        _mon.register_callback(_MON_TOOL, _mon.events.PY_YIELD, _on_yield)
        _mon.set_events(_MON_TOOL, _mon.events.PY_UNWIND | _mon.events.PY_YIELD)
        _real_settrace(_trace)
    try:
        exec(_code, _g)
    except SystemExit as ex:
        # As CPython ends: a code that isn't None or an int is printed to stderr.
        if ex.code is not None and not isinstance(ex.code, int):
            sys.stderr.write(str(ex.code) + chr(10))
    except _Endless:
        _endless = True
    except BaseException as ex:
        _real_settrace(None)
        _exc = {'class': type(ex).__name__, 'message': str(ex)}
        _tb = ''.join(l for l in traceback.format_exception(type(ex), ex, ex.__traceback__) if 'File "<exec>"' not in l)
    finally:
        _real_settrace(None)
        sys.setprofile(None)
        if __traced:
            _mon.set_events(_MON_TOOL, 0)
            _mon.free_tool_id(_MON_TOOL)
_final = {}
for _k, _v in list(_g.items()):
    if not _k.startswith('__'):
        try:
            _final[_k] = _r(_v)
        except Exception as ex:
            _final[_k] = '!error ' + repr(ex)
# Lines inside a multi-line statement that start no statement: PyTutor gives the statement one step.
_continuation = []
try:
    _starts = set()
    _spans = []
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        _tree = _ast.parse(__src)
    for _n in _ast.walk(_tree):
        if isinstance(_n, _ast.stmt):
            _starts.add(_n.lineno)
            if not isinstance(_n, (_ast.FunctionDef, _ast.AsyncFunctionDef, _ast.ClassDef, _ast.If, _ast.For, _ast.While, _ast.With, _ast.Try, _ast.Match)):
                _spans.append((_n.lineno, _n.end_lineno))
    _continuation = sorted({l for a, b in _spans for l in range(a + 1, b + 1)} - _starts)
except Exception:
    pass
for _s in (sys.stdout, sys.stderr):
    try:
        _s.flush()
    except Exception:
        pass
if _failure is not None:
    raise RuntimeError('the recorder failed: ' + _failure)
json.dumps({'exception': _exc, 'traceback': _tb, 'compileError': _compile_error, 'endless': _endless,
            'events': _events, 'truncated': _truncated, 'stepEvents': _MAX_COUNT if _endless else min(_count, _MAX_COUNT),
            'finalGlobals': _final, 'continuation': _continuation})
`;

/** What one run of the recorder gives, before the golden is assembled. */
export type Recording = Omit<PyGolden, 'sourceSha256'>;

let snapshot: Promise<Uint8Array> | undefined;

/** A fresh interpreter, restored from a memory snapshot of one loaded once: loading takes a second, restoring a tenth of one. */
async function freshPyodide(): Promise<PyodideInterface> {
  snapshot ??= loadNodePyodide({ _makeSnapshot: true }).then(py => {
    // (What the recorder imports, once.)
    py.runPython('import asyncio, collections, enum, gc, importlib.machinery, inspect, json, linecache, re, traceback, warnings');
    return py.makeMemorySnapshot!();
  });
  return loadNodePyodide({ _loadSnapshot: await snapshot });
}

/** Run a program once in a fresh Pyodide; `traced` adds the reference trace. */
export async function record(source: string, stdin: string | null, traced = true): Promise<Recording> {
  const py = await freshPyodide();
  const chunks: ConsoleChunk[] = [];
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const sink = (stream: 'stdout' | 'stderr') => ({
    write: (bytes: Uint8Array) => {
      const text = decoders[stream].decode(bytes, { stream: true });
      if (text) chunks.push({ stream, text });
      return bytes.length;
    },
  });
  py.setStdout(sink('stdout'));
  py.setStderr(sink('stderr'));
  py.setStdin(stdinOf(stdin ?? ''));
  py.runPython(UNBUFFERED_STREAMS);
  py.globals.set('__src', source);
  py.globals.set('__traced', traced);
  const result = JSON.parse(py.runPython(REFERENCE_TRACER) as string) as Omit<Recording, 'stdout' | 'stderr' | 'console'>;
  const text = (stream: 'stdout' | 'stderr') => chunks.filter(c => c.stream === stream).map(c => c.text).join('');
  return { stdout: text('stdout'), stderr: text('stderr'), console: consoleLines(chunks), ...result };
}

/**
 * Record a case's golden: the reference trace from a traced run, and what the
 * program prints and raises from an untraced one, which must agree (the
 * reference trace must not change what the program does). An endless program
 * has only the traced run, which the recorder stops.
 */
export async function recordGolden(source: string, stdin: string | null): Promise<{ golden: Recording; problem: string | null }> {
  const traced = await record(source, stdin, true);
  if (traced.endless || traced.compileError) return { golden: traced, problem: null };
  const plain = await record(source, stdin, false);
  const golden: Recording = {
    ...traced,
    stdout: plain.stdout,
    stderr: plain.stderr,
    console: plain.console,
    exception: plain.exception,
    traceback: plain.traceback,
  };
  const same = JSON.stringify([plain.console, plain.exception]) === JSON.stringify([traced.console, traced.exception]);
  return {
    golden,
    problem: same ? null : "the program prints or raises differently when traced: the reference trace changes it, or it isn't deterministic",
  };
}
