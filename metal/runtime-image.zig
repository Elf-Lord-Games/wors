const std = @import("std");
const boot = @import("boot.zig");
const memory = @import("memory.zig");
const Heap = @import("heap.zig").Heap;
const clock = @import("clock.zig");
const timer = @import("timer.zig");
const javascript = @import("javascript.zig");
const events = @import("events.zig");
const fat = @import("fat.zig");
const net = @import("net.zig");
const fwcfg = @import("fwcfg.zig");
const pool = @import("pool.zig");

const image = @embedFile(".cache/quickjs-native.elf");
/// The network system's ES modules, packed by metal/pack-js.py.
const system_modules = @embedFile(".cache/wors-js.bin");
const system_heap_size = 64 * 1024 * 1024;
const sysv = javascript.sysv;
const load_type = 1;
const executable = 1;
const ListName = *const fn (*anyopaque, [*]const u8, usize) callconv(javascript.sysv) c_int;
const FileEntry = extern struct {
    cluster: u32,
    size: u32,
    directory: u32,

    fn entry(self: FileEntry) fat.Entry {
        return .{ .cluster = self.cluster, .size = self.size, .directory = self.directory != 0 };
    }
};
/// The same layout as `struct wors_runtime_hooks` in wors_runtime.h.
const Hooks = extern struct {
    allocator: javascript.SysV.Functions,
    heap: *Heap,
    utc_millis: *const fn () callconv(javascript.sysv) u64,
    monotonic_millis: *const fn () callconv(javascript.sysv) u64,
    storage: ?*boot.Storage,
    lookup: *const fn (*boot.Storage, [*]const u8, usize, *FileEntry) callconv(javascript.sysv) c_int,
    read: *const fn (*boot.Storage, *const FileEntry, [*]u8) callconv(javascript.sysv) c_int,
    list: *const fn (*boot.Storage, *const FileEntry, ListName, *anyopaque) callconv(javascript.sysv) c_int,
    modules: [*]const u8,
    modules_size: usize,
    system_allocator: javascript.SysV.Functions,
    system_heap: *pool.Pool,
    system_heap_size: usize,
    monotonic_micros: *const fn () callconv(sysv) u64,
    log: *const fn ([*]const u8, usize) callconv(sysv) void,
    config: *const fn ([*]u8, usize) callconv(sysv) usize,
    net_mac: *const fn (*[6]u8) callconv(sysv) c_int,
    net_send: *const fn ([*]const u8, usize) callconv(sysv) c_int,
    net_receive: *const fn ([*]u8, usize) callconv(sysv) usize,
};
const Session = opaque {};
const Api = extern struct {
    open: *const fn ([*:0]const u8, usize, *const javascript.Modules, *?*Session, [*]u8, usize) callconv(javascript.sysv) c_int,
    call: *const fn (*Session, [*:0]const u8, i64, *i32, [*]u8, usize) callconv(javascript.sysv) c_int,
    close: *const fn (*Session) callconv(javascript.sysv) void,
    start_system: *const fn () callconv(sysv) c_int,
    step: *const fn () callconv(sysv) i64,
};
const Entry = *const fn (*const Hooks) callconv(javascript.sysv) *const Api;
const sources = [_]javascript.Module{
    javascript.Module.make("calculation.js", "export const result = await Promise.resolve([2,3,7].reduce((a,b) => a*b, 1));"),
    javascript.Module.make("runtime-timers.js", @embedFile("runtime-timers.js")),
};
const modules: javascript.Modules = .{ .entries = &sources, .count = sources.len };
var runtime_clock: clock.Clock = undefined;
var live: Live = undefined;
var system_heap: pool.Pool = undefined;
var system_step: *const fn () callconv(sysv) i64 = undefined;
var nic: ?net.Device = null;
var serial_log: *const fn ([]const u8) void = undefined;
var tsc_start: u64 = 0;
var tsc_per_100ms: u64 = 1;

const Live = struct {
    api: *const Api,
    session: *Session,
    log: *const fn ([]const u8) void,
    timers_fired: i32 = 0,
    input_calls: i32 = 0,

    fn dispatch(state: *anyopaque, event: events.Event) !void {
        const self: *Live = @ptrCast(@alignCast(state));
        const export_name: [*:0]const u8, const value: i64 = switch (event) {
            .timer => |tick| .{ "tick", std.math.cast(i64, tick *| 10) orelse std.math.maxInt(i64) },
            .space => |pressed| .{ "space", @intFromBool(pressed) },
        };

        var result: i32 = 0;
        var diagnostic: [160]u8 = @splat(0);
        const status = self.api.call(self.session, export_name, value, &result, &diagnostic, diagnostic.len);
        const matches = switch (event) {
            .timer => result >= 42 + self.timers_fired and result <= @min(44, 43 + self.timers_fired),
            .space => |pressed| result == 42 + 10 * self.timers_fired + self.input_calls + @as(i32, @intFromBool(pressed)),
        };
        const success = status == 0 and matches;
        if (!success) self.api.close(self.session);
        if (!success) return reportFailure(self.log, &diagnostic);

        switch (event) {
            .timer => {
                const previous = self.timers_fired;
                self.timers_fired = result - 42;
                if (previous != 2 and self.timers_fired == 2) self.log("WORS_METAL: QuickJS timers survived separate kernel events\r\n");
            },
            .space => {
                self.input_calls += 1;
                self.log("WORS_METAL: QuickJS handled keyboard event\r\n");
            },
        }
    }
};

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

fn load(frames: *memory.Frames, bytes: []const u8) !Entry {
    if (bytes.len < 64 or !std.mem.eql(u8, bytes[0..7], "\x7fELF\x02\x01\x01") or
        get(u16, bytes, 16) != 2 or get(u16, bytes, 18) != 62) return error.InvalidRuntimeImage;
    const entry = get(u64, bytes, 24);
    const header_offset = get(u64, bytes, 32);
    const header_size: u64 = get(u16, bytes, 54);
    const header_count: u64 = get(u16, bytes, 56);
    if (header_size != 56 or header_count == 0 or header_offset > bytes.len or
        header_count * header_size > bytes.len - header_offset) return error.InvalidRuntimeImage;

    var first: u64 = std.math.maxInt(u64);
    var end: u64 = 0;
    var executable_entry = false;
    const headers = bytes[header_offset..][0 .. header_count * header_size];
    var it = std.mem.window(u8, headers, 56, 56);
    while (it.next()) |item| {
        const kind = get(u32, item, 0);
        if (kind == 2 or kind == 3 or kind == 7) return error.UnsupportedRuntimeImage; // Dynamic loader or native TLS.
        if (kind != load_type) continue;
        const address = get(u64, item, 16);
        const size = get(u64, item, 40);
        const finish = std.math.add(u64, address, size) catch return error.InvalidRuntimeImage;
        const offset = get(u64, item, 8);
        const file_size = get(u64, item, 32);
        if (finish > 0x1_0000_0000 or file_size > size or offset > bytes.len or
            file_size > bytes.len - offset) return error.InvalidRuntimeImage;
        if (get(u32, item, 4) & executable != 0 and entry >= address and entry < address + file_size) executable_entry = true;
        first = @min(first, std.mem.alignBackward(u64, address, memory.page_size));
        end = @max(end, finish);
    }
    if (!executable_entry or end <= first) return error.InvalidRuntimeImage;
    try frames.claim(@intCast(first), @intCast(end - first));
    const region: [*]u8 = @ptrFromInt(first);
    @memset(region[0 .. end - first], 0);

    it = std.mem.window(u8, headers, 56, 56);
    while (it.next()) |item| {
        if (get(u32, item, 0) != load_type) continue;
        const address = get(u64, item, 16);
        const offset = get(u64, item, 8);
        const file_size = get(u64, item, 32);
        const destination: [*]u8 = @ptrFromInt(address);
        @memcpy(destination[0..file_size], bytes[offset..][0..file_size]);
    }
    return @ptrFromInt(entry);
}

fn utcMillis() callconv(javascript.sysv) u64 {
    return runtime_clock.unixMillis();
}

fn monotonicMillis() callconv(javascript.sysv) u64 {
    return timer.ticks() * 10;
}

fn lookup(storage: *boot.Storage, path: [*]const u8, len: usize, file: *FileEntry) callconv(javascript.sysv) c_int {
    const entry = (storage.volume.lookup(&storage.disk, path[0..len]) catch return -1) orelse return -1;
    file.* = .{ .cluster = entry.cluster, .size = entry.size, .directory = @intFromBool(entry.directory) };
    return 0;
}

fn read(storage: *boot.Storage, file: *const FileEntry, bytes: [*]u8) callconv(javascript.sysv) c_int {
    storage.volume.readFile(&storage.disk, file.entry(), bytes[0..file.size]) catch return -1;
    return 0;
}

fn list(storage: *boot.Storage, file: *const FileEntry, emit: ListName, state: *anyopaque) callconv(javascript.sysv) c_int {
    var directory = storage.volume.directory(file.entry()) catch return -1;
    while (directory.next(&storage.disk) catch return -1) |item| {
        const name = item.name();
        if (emit(state, name.ptr, name.len) < 0) return -2;
    }
    return 0;
}

fn readTsc() u64 {
    var low: u32 = undefined;
    var high: u32 = undefined;
    asm volatile ("rdtsc"
        : [low] "={eax}" (low),
          [high] "={edx}" (high),
    );
    return (@as(u64, high) << 32) | low;
}

/// Time the TSC against ten PIT ticks, for clocks finer than the 10 ms tick.
fn calibrateClock() void {
    const first = timer.ticks();
    while (timer.ticks() == first) timer.idle();
    const start = timer.ticks();
    tsc_start = readTsc();
    while (timer.ticks() -% start < 10) timer.idle();
    tsc_per_100ms = @max(1, readTsc() - tsc_start);
}

fn monotonicMicros() callconv(sysv) u64 {
    const elapsed: u128 = readTsc() -% tsc_start;
    return @intCast(elapsed * 100_000 / tsc_per_100ms);
}

fn logText(text: [*]const u8, length: usize) callconv(sysv) void {
    serial_log(text[0..length]);
}

fn readConfig(out: [*]u8, capacity: usize) callconv(sysv) usize {
    return (fwcfg.find("opt/wors/config", out[0..capacity]) catch return 0) orelse 0;
}

fn netMac(out: *[6]u8) callconv(sysv) c_int {
    const device = nic orelse return 0;
    out.* = device.mac;
    return 1;
}

fn netSend(frame: [*]const u8, length: usize) callconv(sysv) c_int {
    if (nic) |*device| {
        device.send(frame[0..length]) catch return -1;
        return 0;
    }
    return -1;
}

fn netReceive(out: [*]u8, capacity: usize) callconv(sysv) usize {
    if (nic) |*device| return device.poll(out[0..capacity]);
    return 0;
}

fn pollNetwork() i64 {
    return system_step();
}

fn reportFailure(log: *const fn ([]const u8) void, diagnostic: []const u8) error{QuickJsBootstrapFailed} {
    log("WORS_METAL: QuickJS diagnostic: ");
    log(std.mem.sliceTo(diagnostic, 0));
    log("\r\n");
    return error.QuickJsBootstrapFailed;
}

fn run(frames: *memory.Frames, heap: *Heap, rtc: clock.Clock, storage: ?*boot.Storage, fixture: bool, log: *const fn ([]const u8) void) !boot.RuntimeLoop {
    runtime_clock = rtc;
    serial_log = log;
    const entry = try load(frames, image);
    calibrateClock();
    nic = net.Device.start(frames) catch |err| switch (err) {
        error.NoNetworkDevice => null,
        else => return err,
    };
    const hooks: Hooks = .{
        .allocator = javascript.SysV.functions,
        .heap = heap,
        .utc_millis = &utcMillis,
        .monotonic_millis = &monotonicMillis,
        .storage = storage,
        .lookup = &lookup,
        .read = &read,
        .list = &list,
        .modules = system_modules.ptr,
        .modules_size = system_modules.len,
        .system_allocator = pool.functions,
        .system_heap = &system_heap,
        .system_heap_size = system_heap_size,
        .monotonic_micros = &monotonicMicros,
        .log = &logText,
        .config = &readConfig,
        .net_mac = &netMac,
        .net_send = &netSend,
        .net_receive = &netReceive,
    };
    const source =
        \\import {result} from './calculation.js';
        \\import {createTimers} from './runtime-timers.js';
        \\let now = 0;
        \\let fired = 0;
        \\let keyboardEvents = 0;
        \\const timers = createTimers(() => now);
        \\const canceled = timers.setTimeout(() => { fired = -100; }, 0);
        \\timers.clearTimeout(canceled);
        \\timers.setTimeout(() => {
        \\    fired++;
        \\    timers.setTimeout(() => { fired++; }, 10);
        \\}, 10);
        \\export async function tick(value) {
        \\    now = value;
        \\    timers.runDue();
        \\    return Date.now() > 1700000000000 && /^wors$/.test('wors')
        \\        ? await Promise.resolve(result + fired)
        \\        : -1;
        \\}
        \\export async function space(pressed) {
        \\    return await Promise.resolve(result + 10 * fired + keyboardEvents++ + pressed);
        \\}
        \\export function checkAssets() {
        \\    const {files, system} = platform;
        \\    const dir = '/runtime/dist';
        \\    const name = 'Standalone Test Asset.html';
        \\    const path = dir + '/' + name;
        \\    const {type, size} = files.stat(path);
        \\    const bytes = files.readFile(path);
        \\    const names = files.list(dir);
        \\    if (type !== 'file' || size !== 8123 || !(bytes instanceof Uint8Array) ||
        \\        bytes.length !== size || !bytes.every((byte, i) => byte === ((i * 17 + 3) & 255)) ||
        \\        names.length !== 13 || !names.includes(name) || files.stat(dir).type !== 'dir' ||
        \\        files.realpath('/runtime/../runtime//dist/./' + name) !== path ||
        \\        files.realpath('/.././') !== '/' || files.readFile(dir + '/fill00.txt').length !== 0 ||
        \\        files.readFile(dir) !== null || files.list(path) !== null ||
        \\        files.stat(dir + '/missing.html') !== null || files.realpath(dir + '/missing.html') !== null ||
        \\        system().os !== 'WOrS' || system().arch !== 'x86_64') {
        \\        throw new Error('unexpected filesystem or system information');
        \\    }
        \\    return 1;
        \\}
        \\export function checkDesktop() {
        \\    const {files} = platform;
        \\    const index = files.readFile('/wors/index.html');
        \\    if (index === null) return 0;
        \\    const title = String.fromCharCode(...index.subarray(0, 512));
        \\    if (!title.includes('<title>WOrS</title>') ||
        \\        files.stat('/wors/runtime/dist/browser.js')?.type !== 'file' ||
        \\        !files.list('/wors')?.includes('sw.js')) {
        \\        throw new Error('incomplete WOrS desktop files on boot disk');
        \\    }
        \\    return 1;
        \\}
    ;
    var diagnostic: [160]u8 = @splat(0);
    var session_ptr: ?*Session = null;

    // No Linux syscall ABI is installed. Keep SYSCALL disabled as well so an
    // accidental libc syscall cannot enter a leftover firmware handler.
    asm volatile (
        \\movl $0xc0000080, %%ecx
        \\rdmsr
        \\andl $-2, %%eax
        \\wrmsr
        ::: .{ .rax = true, .rcx = true, .rdx = true, .memory = true });
    const api = entry(&hooks);
    const status = api.open(source, source.len, &modules, &session_ptr, &diagnostic, diagnostic.len);
    const session = session_ptr orelse return reportFailure(log, &diagnostic);
    if (status != 0) return reportFailure(log, &diagnostic);
    if (fixture) {
        var result: i32 = 0;
        if (api.call(session, "checkAssets", 0, &result, &diagnostic, diagnostic.len) != 0 or result != 1) {
            api.close(session);
            return reportFailure(log, &diagnostic);
        }
        log("WORS_METAL: QuickJS read files through the platform hooks\r\n");
    } else if (storage != null) {
        var result: i32 = 0;
        if (api.call(session, "checkDesktop", 0, &result, &diagnostic, diagnostic.len) != 0) {
            api.close(session);
            return reportFailure(log, &diagnostic);
        }
        if (result == 1) log("WORS_METAL: QuickJS read WOrS desktop files from the boot disk\r\n");
    }
    live = .{ .api = api, .session = session, .log = log };
    // The network system runs in its own QuickJS runtime on the pool heap.
    if (nic == null) return .{ .state = &live, .dispatch = &Live.dispatch };
    const arena = try frames.allocator().alignedAlloc(u8, .fromByteUnits(16), system_heap_size);
    system_heap = .init(frames, arena);
    if (api.start_system() != 0) return error.JavaScriptSystemFailed;
    system_step = api.step;
    return .{ .state = &live, .dispatch = &Live.dispatch, .poll = &pollNetwork };
}

pub fn main() void {
    boot.launch(&run);
}
