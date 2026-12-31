/* Entity packets: updates, creates (with their class baseline) and deletes. JS owns property
 * storage and applies the records in order. Any unsupported, malformed, or oversized packet is
 * rolled back here and retried in JS before effects are committed. Tables are populated from this demo's class-local field plans.
 * No imports, allocator, or per-field JS calls. Floating-point contraction must
 * be disabled: quantized values preserve the JS reference's evaluation order. */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef signed int i32;
typedef unsigned long long u64;
typedef long long i64;
typedef struct {
    i32 decoder, index_depth;
    u32 children, count, element, retained, flags, bits;
    double low, high, mul;
} Node;
typedef struct {
    u32 plan, entity;
    double index;
    u32 kind, lo, hi, pad;
    double x, y, z;
} Update;
static Node nodes[65536];
static u32 edges[262144], roots[2048];
static i32 entities[100001];
static u16 codes[256], long_codes[131072];
#define OUTPUT_RECORDS 131072
static Update output[OUTPUT_RECORDS];
/* Eight readable bytes follow the largest message. */
static u8 input[1048576 + 8], blob[1048576];
static u32 plans[8192];
static i64 indices[8192];
static u32 position, bad, used, blob_used, fields;
/* The message being read, or a class baseline. Eight bytes past `limit` (in bits) are readable. */
static const u8 *source = input;
static u32 limit;

/* Deferred byte vectors. A few network-variable byte buffers (animation pose recipes and weapon
 * timing) make up two thirds of all field updates and are almost never read, so their elements
 * stay here until JS reads the property. `state` is LAZY_ABSENT until the first write; LAZY_JS
 * hands the vector to JS for good: later updates become ordinary records and `data` keeps the
 * bytes JS still has to copy. `defined` belongs to JS (the property getter exists).
 * Bytes at or beyond `length` are always zero, as in a freshly grown typed array.
 * Applying a packet prefix twice yields the same state, so a packet that fails part-way can be
 * replayed by the JS parser. */
#define LAZY_BYTES 240
#define LAZY_SLOTS 1024
enum { LAZY_ABSENT, LAZY_HELD, LAZY_JS };
enum { DROP, RECORD, LAZY_ELEMENT, LAZY_RESIZE }; /* Node.retained */
#define KIND_DEFINE 6
typedef struct {
    u32 state, length, defined, pad;
    u8 data[LAZY_BYTES];
} Lazy;
static Lazy lazies[LAZY_SLOTS];
/* Slots are handed out in blocks, one block per entity; slot 0 means "none". */
#define LAZY_PER_CLASS 8
static u32 lazy_next = 1, lazy_free_count[LAZY_PER_CLASS + 1];
static u16 lazy_free[LAZY_PER_CLASS + 1][LAZY_SLOTS];

/* With `logging` on, every slot change is also appended here for a copy in another thread: a byte is
 * `offset in lazies << 8 | value`, the others `operation | slot << 8 | length`. JS empties it. */
#define LOG_ENTRIES 1048576
#define LOG_GROW 0x40000000u
#define LOG_RESIZE 0x80000000u
#define LOG_RESET 0xc0000000u
static u32 slot_log[LOG_ENTRIES], log_count, logging;
static int log_full(u32 n) { return logging && log_count + n > LOG_ENTRIES; }
static void put_log(u32 item) {
    if (logging)
        slot_log[log_count++] = item;
}

/* What a create needs to know about its class. JS fills this in when `wanted` asks for it. */
#define CLASSES 1024
#define BASELINE_BYTES 2097152
typedef struct {
    u32 ready, lazy, baseline, baseline_size;
} Class;
static Class classes[CLASSES];
static u8 baselines[BASELINE_BYTES + 8];
static u32 class_bits, wanted;

/* Active types of polymorphic pointers, mirrored from (and reported to) JS. */
#define POLYMORPHIC 21
#define POLY_STATES 256
typedef struct {
    u32 entity, node;
    i32 variant;
} Poly;
static Poly polys[POLY_STATES], polys_before[POLY_STATES];
static u32 poly_count, poly_count_before, poly_changed;
/* Field paths below a polymorphic pointer: resolved with their value, because an earlier value of
 * the same update may switch the type. plans[] holds PENDING, indices[] the entry here. */
#define PENDING 0
typedef struct {
    i64 path[7];
    int last;
} Pending;
static Pending pending[8192];
static u32 pending_count;

/* Entity table changes of the current packet, for rollback. */
#define UNDO 32768
typedef struct {
    u32 entity;
    i32 before, after;
} Undo;
static Undo undo[UNDO];
static u32 undo_count;
/* Resumable packet position: a create of an unprepared class stops before its entry. */
static u32 entry, entries, pvs_bits, current;

enum { KIND_CREATE = 8, KIND_DELETE = 9, KIND_VARIANT = 10 };
enum { NEED_CLASS = 1 };

u32 ptr(u32 which) {
    switch (which) {
    case 0:
        return (u32)nodes;
    case 1:
        return (u32)edges;
    case 2:
        return (u32)roots;
    case 3:
        return (u32)entities;
    case 4:
        return (u32)codes;
    case 5:
        return (u32)long_codes;
    case 6:
        return (u32)output;
    case 7:
        return (u32)input;
    case 8:
        return (u32)blob;
    case 9:
        return (u32)&fields;
    case 10:
        return (u32)&position;
    case 11:
        return (u32)lazies;
    case 12:
        return (u32)classes;
    case 13:
        return (u32)baselines;
    case 14:
        return (u32)&wanted;
    case 15:
        return (u32)undo;
    case 16:
        return (u32)&undo_count;
    case 17:
        return (u32)&poly_changed;
    case 18:
        return (u32)slot_log;
    case 19:
        return (u32)&log_count;
    }
    return 0;
}
void set_class_bits(u32 bits) { class_bits = bits; }
void set_logging(u32 on) { logging = on; }
/* First of `count` empty slots, or 0 when the table is full (the entity then uses records). */
u32 lazy_alloc(u32 count) {
    u32 slot;
    if (!count || log_full(count))
        return 0;
    if (lazy_free_count[count])
        slot = lazy_free[count][--lazy_free_count[count]];
    else if (lazy_next + count > LAZY_SLOTS)
        return 0;
    else {
        slot = lazy_next;
        lazy_next += count;
    }
    __builtin_memset(&lazies[slot], 0, count * sizeof(Lazy));
    for (u32 i = 0; i < count; i++)
        put_log(LOG_RESET | (slot + i) << 8);
    return slot;
}
void lazy_release(u32 slot, u32 count) { lazy_free[count][lazy_free_count[count]++] = slot; }

static i32 poly_get(u32 entity, u32 node) {
    for (u32 i = 0; i < poly_count; i++)
        if (polys[i].entity == entity && polys[i].node == node)
            return polys[i].variant;
    return -1;
}
void poly_set(u32 entity, u32 node, i32 variant) {
    u32 i = 0;
    while (i < poly_count && (polys[i].entity != entity || polys[i].node != node))
        i++;
    if (i == POLY_STATES) {
        bad = 7;
        return;
    }
    if (i == poly_count)
        poly_count++;
    polys[i].entity = entity;
    polys[i].node = node;
    polys[i].variant = variant;
}
void poly_clear(u32 entity) {
    for (u32 i = 0; i < poly_count;)
        if (polys[i].entity == entity)
            polys[i] = polys[--poly_count];
        else
            i++;
}
static void poly_save(void) {
    if (poly_changed)
        return;
    poly_changed = 1;
    poly_count_before = poly_count;
    __builtin_memcpy(polys_before, polys, poly_count * sizeof(Poly));
}
/* Undo a packet that JS will replay (or retry): entity table, new slots, active types. */
void rollback(void) {
    while (undo_count) {
        Undo *u = &undo[--undo_count];
        if (u->after >= 1024)
            lazy_release((u32)u->after >> 10, classes[u->after & 1023].lazy);
        entities[u->entity] = u->before;
    }
    if (poly_changed) {
        poly_count = poly_count_before;
        __builtin_memcpy(polys, polys_before, poly_count * sizeof(Poly));
        poly_changed = 0;
    }
}
static int change_entity(u32 id, i32 after) {
    if (undo_count == UNDO) {
        bad = 7;
        return 0;
    }
    undo[undo_count].entity = id;
    undo[undo_count].before = entities[id];
    undo[undo_count++].after = after;
    entities[id] = after;
    if (poly_count) {
        poly_save();
        poly_clear(id);
    }
    return 1;
}
/* A record without a field plan. */
static void lifecycle(u32 kind, u32 id, u32 lo, u32 hi, i32 before) {
    if (used >= OUTPUT_RECORDS) {
        bad = 7;
        return;
    }
    Update *out = &output[used++];
    out->plan = 0;
    out->entity = id;
    out->kind = kind;
    out->lo = lo;
    out->hi = hi;
    out->pad = (u32)before;
}
/* Same growth and resize rules as writeToContainer / resizeContainer in entityParser.ts.
 * Returns 0 when the vector now belongs to JS and the update must be applied there. */
static int lazy_store(Lazy *lazy, int resize, i64 index, u32 value) {
    if (lazy->state == LAZY_JS)
        return 0;
    if (log_full(2)) {
        bad = 7;
        return 1;
    }
    const u32 slot = (u32)(lazy - lazies);
    u32 length = lazy->state == LAZY_HELD ? lazy->length : 0;
    if (resize) {
        if (value > LAZY_BYTES) {
            lazy->state = LAZY_JS;
            return 0;
        }
        for (u32 i = value; i < length; i++)
            lazy->data[i] = 0;
        length = value;
        put_log(LOG_RESIZE | slot << 8 | value);
    } else {
        if (!(index >= 0 && index < LAZY_BYTES)) {
            lazy->state = LAZY_JS;
            return 0;
        }
        u32 at = (u32)index;
        if (lazy->state == LAZY_ABSENT)
            length = at < 32 ? 32 : at + 1;
        else if (at >= length) {
            length = at < length * 2 ? length * 2 : at + 1;
            if (length > LAZY_BYTES) {
                lazy->state = LAZY_JS;
                return 0;
            }
        }
        if (lazy->state != LAZY_HELD || length != lazy->length)
            put_log(LOG_GROW | slot << 8 | length);
        lazy->data[at] = (u8)value;
        put_log((u32)(&lazy->data[at] - (u8 *)lazies) << 8 | (u8)value);
    }
    lazy->length = length;
    lazy->state = LAZY_HELD;
    return 1;
}
/* JS decode path (creates, baselines, snapshots): 0 = apply in JS, 1 = stored, 2 = stored and the
 * property still needs its getter. */
u32 lazy_write(u32 slot, u32 resize, double index, u32 value) {
    Lazy *lazy = &lazies[slot];
    if (!lazy_store(lazy, resize, (i64)index, value))
        return 0;
    return lazy->defined ? 1 : 2;
}
static u64 load(u32 at) {
    u64 word;
    __builtin_memcpy(&word, source + (at >> 3), 8);
    return word >> (at & 7);
}
static u32 bits(u32 n) {
    if (n > 32 || position + n > limit) {
        bad = 3;
        return 0;
    }
    u32 value = (u32)(load(position) & ((1ULL << n) - 1));
    position += n;
    return value;
}
static u32 varint(void) {
    u32 value = 0;
    for (u32 i = 0; i < 5; i++) {
        u32 b = bits(8);
        value |= (b & 127) << (i * 7);
        if (b < 128)
            break;
    }
    return value;
}
static i32 signed_varint(void) {
    u32 v = varint();
    return (i32)((v >> 1) ^ -(v & 1));
}
static u32 ubit(void) {
    u32 v = bits(6), tag = v & 48;
    return tag ? (v & 15) | (bits(tag == 16 ? 4 : tag == 32 ? 8 : 28) << 4) : v;
}
static u32 fpvar(void) {
    if (bits(1))
        return bits(2);
    if (bits(1))
        return bits(4);
    if (bits(1))
        return bits(10);
    if (bits(1))
        return bits(17);
    return bits(31);
}
static int push(i64 *p, int *last, i64 value, int add) {
    if (*last >= 6) {
        bad = 2;
        return 0;
    }
    ++*last;
    if (add)
        p[*last] += value;
    else
        p[*last] = value;
    return 1;
}
static int pop(i64 *p, int *last, u32 n) {
    if (n > (u32)*last) {
        bad = 2;
        return 0;
    }
    while (n--) {
        p[*last] = 0;
        --*last;
    }
    return 1;
}
static void op(u32 symbol, i64 *p, int *last) {
    u32 n = 0, packed = 0, add = 1;
    if (symbol < 4) {
        p[*last] += symbol + 1;
        return;
    }
    switch (symbol) {
    case 4:
        p[*last] += (i64)fpvar() + 5;
        return;
    case 5:
        push(p, last, 0, 0);
        return;
    case 6:
        push(p, last, fpvar(), 1);
        return;
    case 7:
        p[*last]++;
        push(p, last, 0, 0);
        return;
    case 8:
        p[*last]++;
        push(p, last, fpvar(), 0);
        return;
    case 9:
        p[*last] += fpvar();
        push(p, last, 0, 0);
        return;
    case 10:
        p[*last] += (i64)fpvar() + 2;
        push(p, last, (i64)fpvar() + 1, 0);
        return;
    case 11:
        p[*last] += bits(3) + 2;
        push(p, last, bits(3) + 1, 0);
        return;
    case 12:
        p[*last] += bits(4) + 2;
        push(p, last, bits(4) + 1, 0);
        return;
    case 13:
        n = 2;
        break;
    case 14:
        n = 2;
        packed = 5;
        add = 0;
        break;
    case 15:
        n = 3;
        break;
    case 16:
        n = 3;
        packed = 5;
        add = 0;
        break;
    case 17:
        p[*last]++;
        n = 2;
        break;
    case 18:
        p[*last]++;
        n = 2;
        packed = 5;
        break;
    case 19:
        p[*last]++;
        n = 3;
        break;
    case 20:
        p[*last]++;
        n = 3;
        packed = 5;
        break;
    case 21:
        p[*last] += (i64)ubit() + 2;
        n = 2;
        break;
    case 22:
        p[*last] += (i64)ubit() + 2;
        n = 2;
        packed = 5;
        break;
    case 23:
        p[*last] += (i64)ubit() + 2;
        n = 3;
        break;
    case 24:
        p[*last] += (i64)ubit() + 2;
        n = 3;
        packed = 5;
        break;
    case 25:
        n = ubit();
        p[*last] += ubit();
        break;
    case 26:
        for (int i = 0; i <= *last; i++)
            if (bits(1))
                p[i] += (i64)signed_varint() + 1;
        n = ubit();
        add = 0;
        break;
    case 27:
        if (pop(p, last, 1))
            p[*last]++;
        return;
    case 28:
        if (pop(p, last, 1))
            p[*last] += (i64)fpvar() + 1;
        return;
    case 29:
        pop(p, last, *last);
        p[0]++;
        return;
    case 30:
        pop(p, last, *last);
        p[0] += (i64)fpvar() + 1;
        return;
    case 31:
        pop(p, last, *last);
        p[0] += bits(3) + 1;
        return;
    case 32:
        pop(p, last, *last);
        p[0] += bits(6) + 1;
        return;
    case 33:
        if (pop(p, last, fpvar()))
            p[*last]++;
        return;
    case 34:
        if (pop(p, last, fpvar()))
            p[*last] += signed_varint();
        return;
    case 35:
        if (!pop(p, last, fpvar()))
            return;
    case 36:
        for (int i = 0; i <= *last; i++)
            if (bits(1))
                p[i] += signed_varint();
        return;
    case 37:
        if (*last < 1) {
            bad = 2;
            return;
        }
        p[*last - 1]++;
        return;
    case 38:
        for (int i = 0; i <= *last; i++)
            if (bits(1))
                p[i] += (i32)bits(4) - 7;
        return;
    default:
        bad = 2;
        return;
    }
    if (n > 6 - (u32)*last) {
        bad = 2;
        return;
    }
    while (n--)
        push(p, last, packed ? bits(packed) : fpvar(), add);
}
static double f32(void) {
    union {
        float f;
        u32 u;
    } v;
    v.u = bits(32);
    return v.f;
}
static double coord(void) {
    u32 i = bits(1), f = bits(1);
    if (!i && !f)
        return 0;
    u32 neg = bits(1);
    double a = i ? bits(14) + 1 : 0, b = f ? bits(5) : 0;
    double value = (float)(a + b * (1.0 / 32));
    return neg ? -value : value;
}
static double normal(void) {
    u32 neg = bits(1);
    double value = bits(11) * (1.0 / 2047);
    return neg ? -value : value;
}
static void value(Node *node, Update *out) {
    out->kind = 0;
    out->x = out->y = out->z = 0;
    switch (node->decoder) {
    case 0:
        if ((node->flags & 1) && bits(1)) {
            out->x = node->low;
            return;
        }
        if ((node->flags & 2) && bits(1)) {
            out->x = node->high;
            return;
        }
        if ((node->flags & 4) && bits(1))
            return;
        out->x = node->low + (node->high - node->low) * (double)bits(node->bits) * node->mul;
        return;
    case 1: {
        out->kind = 2;
        u32 x = bits(1), y = bits(1);
        if (x)
            out->x = normal();
        if (y)
            out->y = normal();
        u32 neg = bits(1);
        double sum = out->x * out->x + out->y * out->y;
        out->z = sum < 1 ? __builtin_sqrt(1 - sum) : 0;
        if (neg)
            out->z = -out->z;
        return;
    }
    case 2:
        out->kind = 2;
        out->x = f32();
        out->y = f32();
        out->z = f32();
        return;
    case 3:
        out->kind = 2;
        out->x = coord();
        out->y = coord();
        out->z = coord();
        return;
    case 4: {
        out->kind = 3;
        out->lo = out->hi = 0;
        for (u32 i = 0; i < 10; i++) {
            u32 b = bits(8);
            if (i < 4)
                out->lo |= (b & 127) << (i * 7);
            else if (i == 4) {
                out->lo |= (b & 15) << 28;
                out->hi = (b & 112) >> 4;
            } else {
                if (i == 9 && b > 1) {
                    bad = 3;
                    return;
                }
                out->hi |= (b & 127) << (i * 7 - 32);
            }
            if (b < 128)
                return;
        }
        bad = 3;
        return;
    }
    case 5:
    case 10:
    case 18:
        out->x = varint();
        return;
    case 6:
        out->x = f32();
        return;
    case 7:
    case 11:
        out->kind = 1;
        out->x = bits(1);
        return;
    case 8: {
        out->kind = 4;
        out->x = blob_used;
        u32 b;
        while ((b = bits(8)) != 0 && !bad) {
            if (blob_used == 1048576) {
                bad = 7;
                return;
            }
            blob[blob_used++] = b;
        }
        out->y = blob_used - (u32)out->x;
        return;
    }
    case 9:
        out->x = signed_varint();
        return;
    case 12:
        out->x = coord();
        return;
    case 13:
        out->x = varint() * (1.0 / 64);
        return;
    case 14:
        out->kind = 3;
        out->lo = bits(32);
        out->hi = bits(32);
        return;
    case 15:
        out->kind = 2;
        out->x = bits(32) * (360.0 / 4294967296.0);
        out->y = bits(32) * (360.0 / 4294967296.0);
        out->z = bits(32) * (360.0 / 4294967296.0);
        return;
    case 16:
        out->kind = 2;
        out->x = f32();
        out->y = f32();
        out->z = f32();
        return;
    case 17: {
        out->kind = 2;
        u32 flags = bits(3);
        if (flags & 1)
            out->x = coord();
        if (flags & 2)
            out->y = coord();
        if (flags & 4)
            out->z = coord();
        return;
    }
    case 19: {
        u32 n = varint();
        out->x = n ? n - 1 : 0;
        return;
    }
    case 20: {
        out->kind = 2;
        u32 flags = bits(3);
        if (flags & 1)
            out->x = bits(20) * (360.0 / 1048576) - 180;
        if (flags & 2)
            out->y = bits(20) * (360.0 / 1048576) - 180;
        if (flags & 4)
            out->z = bits(20) * (360.0 / 1048576) - 180;
        return;
    }
    case 22: {
        u32 n = varint();
        if (n > 1048576 - blob_used || n > (limit - position) / 8) {
            bad = 7;
            return;
        }
        out->kind = 5;
        out->x = blob_used;
        out->y = n;
        while (n--)
            blob[blob_used++] = bits(8);
        return;
    }
    /* fixed8: int8, uint8, and 8-bit enums exposed as bigint. */
    case 23:
        out->x = (signed char)bits(8);
        return;
    case 24:
        out->x = bits(8);
        return;
    case 25:
        out->kind = 3;
        out->lo = bits(8);
        out->hi = 0;
        return;
    /* fixed16 / fixed32: as fixed8, with 16 and 32 bits. */
    case 26:
        out->x = (short)bits(16);
        return;
    case 27:
        out->x = bits(16);
        return;
    case 28:
        out->kind = 3;
        out->lo = bits(16);
        out->hi = 0;
        return;
    case 29:
        out->x = (i32)bits(32);
        return;
    case 30:
        out->x = bits(32);
        return;
    case 31:
        out->kind = 3;
        out->lo = bits(32);
        out->hi = 0;
        return;
    /* QAngle with node->bits (1-31) per component: bits * 360 / 2^bits degrees. */
    case 32: {
        out->kind = 2;
        double scale = 360.0 / (double)(1u << node->bits);
        out->x = bits(node->bits) * scale;
        out->y = bits(node->bits) * scale;
        out->z = bits(node->bits) * scale;
        return;
    }
    default:
        bad = 4;
        return;
    }
}
/* Decode one update's field paths into plans/indices; returns their count, or sets `bad`.
 *
 * Four of five operations only move to a later sibling, so the parent's child table and the bit
 * cursor stay in locals and op() handles the rest through the shared statics. Local reads may run
 * past the message (never past `input`'s neighbours: 8192 paths of 48 bits); the final check turns
 * that into the same failure bits() reports. */
static u32 read_paths(u32 cls) {
    const u32 root = roots[cls * 2], root_count = roots[cls * 2 + 1];
    i64 path[7] = {-1, 0, 0, 0, 0, 0, 0};
    i64 at = -1;
    int last = 0;
    /* Children of the current parent: edges[children + at], or always `element`. */
    u32 children = root, count = root_count, element = 0;
    u32 n = 0, pos = position, held = 0, below_poly = 0;
    u64 word = 0;
    pending_count = 0;
    for (;;) {
        if (held < 17) {
            word = load(pos);
            held = 57;
        }
        u32 code = codes[word & 255];
        if (!code) {
            code = long_codes[word & 131071];
            if (!code) {
                bad = 2;
                return 0;
            }
        }
        u32 symbol = code & 63, length = code >> 6;
        pos += length;
        word >>= length;
        held -= length;
        if (symbol < 4)
            at += symbol + 1;
        else if (symbol == 4) {
            /* fpvar: selector 1 / 01 / 001 / 0001 / 0000, then 2 / 4 / 10 / 17 / 31 bits. */
            word = load(pos);
            u32 skip, width;
            if (word & 1)
                skip = 1, width = 2;
            else if (word & 2)
                skip = 2, width = 4;
            else if (word & 4)
                skip = 3, width = 10;
            else if (word & 8)
                skip = 4, width = 17;
            else
                skip = 4, width = 31;
            at += (i64)((word >> skip) & ((1ULL << width) - 1)) + 5;
            pos += skip + width;
            held = 0;
        } else if (symbol == 39)
            break;
        else {
            path[last] = at;
            position = pos;
            op(symbol, path, &last);
            if (bad)
                return 0;
            pos = position;
            held = 0;
            at = path[last];
            /* Walk to the new parent. */
            children = root;
            count = root_count;
            element = 0;
            below_poly = 0;
            for (int depth = 0; depth < last; depth++) {
                u32 index = element;
                if (!index) {
                    if ((u64)path[depth] >= count) {
                        bad = 2;
                        return 0;
                    }
                    index = edges[children + (u32)path[depth]];
                }
                if (!index || index >= 65536) {
                    bad = 2;
                    return 0;
                }
                if (nodes[index].decoder == POLYMORPHIC) {
                    below_poly = 1;
                    count = element = 0;
                    break;
                }
                children = nodes[index].children;
                count = nodes[index].count;
                element = nodes[index].element;
            }
        }
        u32 index = element;
        if (!index) {
            if ((u64)at >= count) {
                if (!below_poly || n >= 8192) {
                    bad = 2;
                    return 0;
                }
                Pending *entry = &pending[pending_count];
                path[last] = at;
                __builtin_memcpy(entry->path, path, sizeof(path));
                entry->last = last;
                plans[n] = PENDING;
                indices[n++] = pending_count++;
                continue;
            }
            index = edges[children + (u32)at];
        }
        if (n >= 8192 || !index || index >= 65536) {
            bad = 2;
            return 0;
        }
        i32 depth = nodes[index].index_depth;
        if (depth > 6) {
            bad = 2;
            return 0;
        }
        plans[n] = index;
        indices[n++] = depth < 0 ? -1 : depth == last ? at : path[depth];
    }
    if (pos > limit) {
        bad = 3;
        return 0;
    }
    position = pos;
    return n;
}
/* Consecutive in-range elements of one deferred vector: raw bytes at a constant bit offset. */
static u32 lazy_run(Lazy *lazy, u32 first, u32 n) {
    const u32 plan = plans[first], length = lazy->length, room = (limit - position) >> 3;
    if (nodes[plan].retained != LAZY_ELEMENT || lazy->state != LAZY_HELD || log_full(n - first))
        return 0;
    const u32 end = n - first > room ? first + room : n;
    u32 i = first, pos = position;
    for (; i < end && plans[i] == plan && (u64)indices[i] < length; i++, pos += 8)
        lazy->data[(u32)indices[i]] = (u8)load(pos);
    position = pos;
    if (logging) {
        const u32 data = (u32)(lazy->data - (u8 *)lazies);
        for (u32 j = first; j < i; j++)
            slot_log[log_count++] = (data + (u32)indices[j]) << 8 | lazy->data[(u32)indices[j]];
    }
    return i - first;
}
/* Resolve plans[i] of a path below a polymorphic pointer with the entity's active type. */
static void resolve(u32 i, u32 id, u32 cls) {
    const Pending *entry = &pending[(u32)indices[i]];
    u32 children = roots[cls * 2], count = roots[cls * 2 + 1], index = 0;
    for (int depth = 0;; depth++) {
        if (!index || !nodes[index].element) {
            if ((u64)entry->path[depth] >= count) {
                bad = 2;
                return;
            }
            index = edges[children + (u32)entry->path[depth]];
        } else
            index = nodes[index].element;
        if (!index || index >= 65536) {
            bad = 2;
            return;
        }
        if (depth == entry->last)
            break;
        children = nodes[index].children;
        count = nodes[index].count;
        if (nodes[index].decoder == POLYMORPHIC) {
            i32 variant = poly_get(id, index);
            if (variant < 0 || (u32)variant >= count) {
                bad = 2;
                return;
            }
            count = edges[children + (u32)variant * 2 + 1];
            children = edges[children + (u32)variant * 2];
        }
    }
    i32 depth = nodes[index].index_depth;
    if (depth > 6) {
        bad = 2;
        return;
    }
    plans[i] = index;
    indices[i] = depth < 0 ? -1 : entry->path[depth];
}
/* One entity's field paths and values, from the current source. */
static void update(u32 id, u32 packed) {
    const u32 cls = packed & 1023, lazy_base = packed >> 10;
    u32 n = read_paths(cls);
    for (u32 i = 0; i < n && !bad; i++) {
        if (used >= OUTPUT_RECORDS) {
            bad = 7;
            return;
        }
        if (plans[i] == PENDING) {
            resolve(i, id, cls);
            if (bad)
                return;
        }
        Update *out = &output[used];
        Node *node = &nodes[plans[i]];
        if (node->retained >= LAZY_ELEMENT && lazy_base) {
            Lazy *lazy = &lazies[lazy_base + node->flags];
            if (lazy->state != LAZY_JS) {
                if (node->decoder == 24 && lazy->defined) {
                    u32 done = lazy_run(lazy, i, n);
                    if (done) {
                        fields += done;
                        i += done - 1;
                        continue;
                    }
                }
                u32 v = node->decoder == 24 ? bits(8) : varint();
                if (bad)
                    return;
                fields++;
                int kept = lazy_store(lazy, node->retained == LAZY_RESIZE, indices[i], v);
                if (kept && lazy->defined)
                    continue;
                out->plan = plans[i];
                out->entity = id;
                out->index = indices[i];
                out->kind = kept ? KIND_DEFINE : 0;
                out->x = v;
                used++;
                continue;
            }
        }
        out->plan = plans[i];
        out->entity = id;
        if (node->decoder == POLYMORPHIC) {
            i32 variant = bits(1) ? (i32)ubit() : -1;
            if (bad)
                return;
            poly_save();
            poly_set(id, plans[i], variant);
            out->kind = KIND_VARIANT;
            out->x = variant;
            fields++;
            used++;
            continue;
        }
        out->index = indices[i];
        value(node, out);
        fields++;
        if (node->retained)
            used++;
    }
}
/* Continue the packet. NEED_CLASS leaves it resumable at the create that needs `wanted`; any other
 * failure has been rolled back. */
i32 run(void) {
    for (; entry < entries; entry++) {
        const u32 start = position, previous = current;
        /* `current` starts at -1: ids are the running sum of deltas, each plus one. */
        u64 id = (u64)(u32)(current + 1) + ubit();
        if (id > 100000)
            bad = 2;
        if (bad)
            break;
        current = (u32)id;
        u32 control = bits(2);
        if (control & 1) {
            if (control == 3) {
                i32 before = entities[current];
                if (change_entity(current, -1))
                    lifecycle(KIND_DELETE, current, 0, 0, before);
            }
            if (bad)
                break;
            continue;
        }
        if (control == 2) {
            u32 cls = bits(class_bits), serial = bits(17);
            varint();
            if (bad)
                break;
            if (cls >= CLASSES || !classes[cls].ready) {
                position = start;
                current = previous;
                wanted = cls;
                return -NEED_CLASS;
            }
            i32 before = entities[current];
            if (!change_entity(current, (i32)(cls | lazy_alloc(classes[cls].lazy) << 10)))
                break;
            lifecycle(KIND_CREATE, current, serial, cls, before);
            if (classes[cls].baseline_size && !bad) {
                const u32 message_position = position, message_limit = limit;
                source = baselines + classes[cls].baseline;
                limit = classes[cls].baseline_size * 8;
                position = 0;
                update(current, (u32)entities[current]);
                source = input;
                limit = message_limit;
                position = message_position;
            }
        } else if (pvs_bits && (bits(2) & 1))
            continue;
        i32 packed = entities[current];
        if (packed < 0)
            bad = 2;
        if (!bad)
            update(current, (u32)packed);
        if (bad)
            break;
    }
    if (!bad)
        return (i32)used;
    rollback();
    return -(i32)(bad == NEED_CLASS ? 2 : bad);
}
static u32 first_position;
/* Start (or restart after rollback) the entries at `first_position`. */
i32 restart(void) {
    position = first_position;
    bad = used = blob_used = fields = undo_count = poly_changed = entry = 0;
    current = (u32)-1;
    return run();
}
i32 packet(u32 length, u32 count, u32 pvs) {
    if (length > 1048576)
        return -3;
    limit = length * 8;
    first_position = 0;
    entries = count;
    pvs_bits = pvs;
    return restart();
}
/* Protobuf varint of up to ten bytes; values past 32 bits are only valid for skipped fields. */
static u64 varint64(void) {
    u64 value = 0;
    for (u32 i = 0; i < 10; i++) {
        u32 b = bits(8);
        value |= (u64)(b & 127) << (i * 7);
        if (b < 128)
            return value;
    }
    bad = 3;
    return 0;
}
/* A whole CSVCMsg_PacketEntities of `length` bytes that starts `at` bits (0-7) into the input,
 * as it lies in its packet. Anything but plain well-formed fields is left to the JS decoder. */
i32 message(u32 at, u32 length) {
    if (length > 1048575)
        return -3;
    const u32 end = at + length * 8;
    u32 data = 0, data_bits = 0, found = 0;
    u64 count = 0, pvs = 0;
    position = at;
    limit = end;
    bad = 0;
    while (position < end && !bad) {
        u64 tag = varint64();
        switch (tag & 7) {
        case 0: {
            u64 value = varint64();
            if (tag >> 3 == 2)
                count = value;
            else if (tag >> 3 == 16)
                pvs = value;
            break;
        }
        case 2: {
            u64 size = varint64();
            if (size > (end - position) / 8) {
                bad = 3;
                break;
            }
            if (tag >> 3 == 7) {
                found = 1;
                data = position;
                data_bits = (u32)size * 8;
            }
            position += (u32)size * 8;
            break;
        }
        default:
            bad = 3;
        }
        if (tag < 8 || tag >> 32)
            bad = 3;
    }
    if (bad || !found || count >> 31 || pvs >> 32)
        return -3;
    limit = data + data_bits;
    first_position = data;
    entries = (u32)count;
    pvs_bits = (u32)pvs;
    return restart();
}
