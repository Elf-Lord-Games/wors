const std = @import("std");
const boot = @import("boot.zig");
const memory = @import("memory.zig");
const heap_memory = @import("heap.zig");
const Heap = heap_memory.Heap;
const clock = @import("clock.zig");
const timer = @import("timer.zig");
const javascript = @import("javascript.zig");
const events = @import("events.zig");
const fat = @import("fat.zig");
const host_smoke = @import(".cache/host-smoke.zig");
const io = @import("io.zig");
const block = @import("block.zig");
const net_device = @import("net/device.zig");
const net_frames = @import("net/frames.zig");

const Network = net_device.Device(struct {
    pub const readPort = io.readPort;
    pub const read16 = io.read16;
    pub const read32 = io.read32;
    pub const writePort = io.writePort;
    pub const write16 = io.write16;
    pub const write32 = io.write32;
    pub const pause = timer.idle;
});

const image = @embedFile(".cache/quickjs-native.elf");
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
const Hooks = extern struct {
    allocator: javascript.SysV.Functions,
    heap: *Heap,
    heap_capacity: usize,
    utc_millis: *const fn () callconv(javascript.sysv) u64,
    monotonic_millis: *const fn () callconv(javascript.sysv) u64,
    storage: ?*boot.Storage,
    lookup: *const fn (*boot.Storage, [*]const u8, usize, *FileEntry) callconv(javascript.sysv) c_int,
    read: *const fn (*boot.Storage, *const FileEntry, [*]u8) callconv(javascript.sysv) c_int,
    list: *const fn (*boot.Storage, *const FileEntry, ListName, *anyopaque) callconv(javascript.sysv) c_int,
    log: *const fn ([*]const u8, usize) callconv(javascript.sysv) void,
    net_mac: *const fn (*[6]u8) callconv(javascript.sysv) c_int,
    net_send: *const fn ([*]const u8, usize) callconv(javascript.sysv) c_int,
    net_counters: *const fn (*u64, *u64) callconv(javascript.sysv) c_int,
    disk_sectors: *const fn () callconv(javascript.sysv) u64,
    disk_read: *const fn (u64, usize, [*]u8) callconv(javascript.sysv) c_int,
    disk_write: *const fn (u64, [*]const u8, usize) callconv(javascript.sysv) c_int,
    disk_flush: *const fn () callconv(javascript.sysv) c_int,
};
const Session = opaque {};
const Api = extern struct {
    open: *const fn ([*:0]const u8, usize, *const javascript.Modules, *?*Session, [*]u8, usize) callconv(javascript.sysv) c_int,
    call: *const fn (*Session, [*:0]const u8, [*]const i64, usize, *i32, [*]u8, usize) callconv(javascript.sysv) c_int,
    close: *const fn (*Session) callconv(javascript.sysv) void,
    frame: *const fn (*Session, [*]const u8, usize, *i32, [*]u8, usize) callconv(javascript.sysv) c_int,
};
const Entry = *const fn (*const Hooks) callconv(javascript.sysv) *const Api;
const sources = [_]javascript.Module{
    javascript.Module.make("calculation.js", "export const result = await Promise.resolve([2,3,7].reduce((a,b) => a*b, 1));"),
    javascript.Module.make("runtime-timers.js", @embedFile("runtime-timers.js")),
    javascript.Module.make("net/boot.js", @embedFile("net/boot.js")),
    javascript.Module.make("net/dhcp.js", @embedFile("net/dhcp.js")),
    javascript.Module.make("net/http.js", @embedFile("net/http.js")),
    javascript.Module.make("net/stack.js", @embedFile("net/stack.js")),
    javascript.Module.make("net/tcp.js", @embedFile("net/tcp.js")),
    javascript.Module.make("net/wire.js", @embedFile("net/wire.js")),
    javascript.Module.make("state/files.js", @embedFile("state/files.js")),
    javascript.Module.make("state/store.js", @embedFile("state/store.js")),
} ++ (if (host_smoke.enabled) [_]javascript.Module{
    javascript.Module.make("host-smoke.js", @embedFile("host-smoke.js")),
    javascript.Module.make("host/core/host.js", host_smoke.host),
    javascript.Module.make("host/core/bytes.js", host_smoke.bytes),
} else [_]javascript.Module{});
const modules: javascript.Modules = .{ .entries = &sources, .count = sources.len };
var runtime_clock: clock.Clock = undefined;
var runtime_log: *const fn ([]const u8) void = undefined;
var live: Live = undefined;
var nic: ?Network = null;
var rx: net_frames.FrameQueue(128) = .{};
var network_heap: Heap = undefined;
var state_disk: ?block.Device = null;

const Live = struct {
    api: *const Api,
    session: *Session,
    log: *const fn ([]const u8) void,
    timers_fired: i32 = 0,
    space_transitions: i32 = 0,
    last_frame: ?u64 = null,

    fn poll(state: *anyopaque, pending: *events.Queue) !bool {
        const self: *Live = @ptrCast(@alignCast(state));
        const device = if (nic) |*card| card else return false;
        const tick = timer.ticks();
        if (rx.front() == null and device.receiveInto(&rx) != 0) self.last_frame = tick;
        if (rx.front()) |frame| {
            // Hold the queue slot until dispatch copies it into QuickJS.
            try pending.push(.{ .frame = frame });
            return true;
        }
        return if (self.last_frame) |last| tick -% last < 2 else false;
    }

    fn dispatch(state: *anyopaque, event: events.Event) !void {
        const self: *Live = @ptrCast(@alignCast(state));
        var result: i32 = 0;
        var diagnostic: [160]u8 = @splat(0);
        if (event == .frame) {
            const frame = event.frame;
            const status = self.api.frame(self.session, frame.ptr, frame.len, &result, &diagnostic, diagnostic.len);
            rx.discard();
            if (status != 0 or result != 1) {
                self.api.close(self.session);
                return reportFailure(self.log, &diagnostic);
            }
            return;
        }
        const export_name: [*:0]const u8, const arguments: [3]i64, const count: usize = switch (event) {
            .timer => .{ "tick", .{ 0, 0, 0 }, 0 },
            .key => |key| .{ "key", .{ key.code, @intFromBool(key.pressed), @intFromBool(key.repeat) }, 3 },
            .pointer => |motion| .{ "pointer", .{ motion.x, motion.y, motion.buttons }, 3 },
            .frame => unreachable,
        };

        const status = self.api.call(self.session, export_name, &arguments, count, &result, &diagnostic, diagnostic.len);
        const matches = switch (event) {
            .timer => result >= 42 + self.timers_fired and result <= @min(44, 43 + self.timers_fired),
            .key => |key| result == if (key.isSpaceTransition())
                42 + 10 * self.timers_fired + self.space_transitions + @as(i32, @intFromBool(key.pressed))
            else
                @as(i32, key.code) * 4 + @as(i32, @intFromBool(key.pressed)) * 2 + @as(i32, @intFromBool(key.repeat)),
            .pointer => |motion| result == pointerResult(motion),
            .frame => unreachable,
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
            .key => |key| {
                if (key.isSpaceTransition()) {
                    self.space_transitions += 1;
                    self.log("WORS_METAL: QuickJS handled space transition\r\n");
                } else if (key.code & 0x100 != 0) {
                    self.log("WORS_METAL: QuickJS handled extended key event\r\n");
                } else {
                    self.log("WORS_METAL: QuickJS handled keyboard event\r\n");
                }
            },
            .pointer => self.log("WORS_METAL: QuickJS handled pointer event\r\n"),
            .frame => unreachable,
        }
    }
};

fn pointerResult(motion: events.PointerMotion) i32 {
    // The bootstrap returns a checksum so the smoke test detects lost signs
    // or arguments even when the engine accepts the call.
    return (@as(i32, motion.buttons) * 1024 + motion.x) * 1024 + motion.y;
}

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

fn logLine(bytes: [*]const u8, len: usize) callconv(javascript.sysv) void {
    runtime_log(bytes[0..len]);
    runtime_log("\r\n");
}

fn netMac(out: *[6]u8) callconv(javascript.sysv) c_int {
    const device = if (nic) |*card| card else return 0;
    out.* = device.mac;
    return 1;
}

fn netSend(data: [*]const u8, length: usize) callconv(javascript.sysv) c_int {
    const device = if (nic) |*card| card else return -503;
    return @intFromBool(device.send(data[0..length]) catch return -400);
}

fn netCounters(rx_dropped: *u64, tx_full: *u64) callconv(javascript.sysv) c_int {
    const device = if (nic) |*card| card else return 0;
    rx_dropped.* = rx.rx_dropped;
    tx_full.* = device.tx_full;
    return 1;
}

// The second VirtIO disk, raw, for the state store in state/store.js. Results
// are 0 or an HTTP status: 400 a bad range, 503 no disk, 500 the disk failed.
fn diskSectors() callconv(javascript.sysv) u64 {
    return if (state_disk) |disk| disk.sectors else 0;
}

fn diskRead(sector: u64, count: usize, out: [*]u8) callconv(javascript.sysv) c_int {
    const disk = if (state_disk) |*disk| disk else return 503;
    const bytes = disk.readSectors(sector, count) catch |err| return diskStatus(err);
    @memcpy(out[0..bytes.len], bytes);
    return 0;
}

fn diskWrite(sector: u64, data: [*]const u8, length: usize) callconv(javascript.sysv) c_int {
    const disk = if (state_disk) |*disk| disk else return 503;
    disk.writeSectors(sector, data[0..length]) catch |err| return diskStatus(err);
    return 0;
}

fn diskFlush() callconv(javascript.sysv) c_int {
    const disk = if (state_disk) |*disk| disk else return 503;
    disk.flush() catch |err| return diskStatus(err);
    return 0;
}

fn diskStatus(err: anyerror) c_int {
    return switch (err) {
        error.SectorOutOfRange, error.InvalidBlockReadLength, error.InvalidBlockWriteLength => 400,
        else => 500,
    };
}

fn startStateDisk(frames: *memory.Frames, log: *const fn ([]const u8) void) void {
    const disk = block.Device.startAt(frames, log, 1) catch |err| {
        if (err != error.NoBlockDevice) log("WORS_METAL: the state disk did not start\r\n");
        return;
    };
    if (!disk.writable) return log("WORS_METAL: the state disk is read-only; not using it\r\n");
    var line: [80]u8 = undefined;
    log(std.fmt.bufPrint(&line, "WORS_METAL: state disk, {d} sectors\r\n", .{disk.sectors}) catch unreachable);
    state_disk = disk;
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

fn reportFailure(log: *const fn ([]const u8) void, diagnostic: []const u8) error{QuickJsBootstrapFailed} {
    log("WORS_METAL: QuickJS diagnostic: ");
    log(std.mem.sliceTo(diagnostic, 0));
    log("\r\n");
    return error.QuickJsBootstrapFailed;
}

fn run(frames: *memory.Frames, heap: *Heap, rtc: clock.Clock, storage: ?*boot.Storage, fixture: bool, log: *const fn ([]const u8) void) !boot.RuntimeLoop {
    runtime_clock = rtc;
    runtime_log = log;
    const entry = try load(frames, image);
    nic = Network.start(frames.allocator()) catch |err| switch (err) {
        error.NoNetworkDevice => null,
        else => return err,
    };
    if (nic != null) startStateDisk(frames, log);
    const runtime_heap = if (nic != null) with_network: {
        network_heap = try heap_memory.allocateArena(frames, 16 * 1024 * 1024);
        break :with_network &network_heap;
    } else heap;
    const hooks: Hooks = .{
        .allocator = javascript.SysV.functions,
        .heap = runtime_heap,
        .heap_capacity = runtime_heap.region.len,
        .utc_millis = &utcMillis,
        .monotonic_millis = &monotonicMillis,
        .storage = storage,
        .lookup = &lookup,
        .read = &read,
        .list = &list,
        .log = &logLine,
        .net_mac = &netMac,
        .net_send = &netSend,
        .net_counters = &netCounters,
        .disk_sectors = &diskSectors,
        .disk_read = &diskRead,
        .disk_write = &diskWrite,
        .disk_flush = &diskFlush,
    };
    const source =
        \\import {result} from './calculation.js';
        \\import {createTimers} from './runtime-timers.js';
        \\import {startNetwork} from './net/boot.js';
        \\let fired = 0;
        \\let spaceTransitions = 0;
        \\const timers = createTimers(platform.monotonicMillis);
        \\platform.setTimeout = timers.setTimeout;
        \\platform.clearTimeout = timers.clearTimeout;
        \\const net = platform.hasNetwork ? startNetwork({
        \\    link: platform.link,
        \\    timers: {now: platform.monotonicMillis, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout},
        \\    say: line => platform.log('WORS_METAL: net: ' + line),
        \\}) : null;
        \\export function onFrame(bytes) {
        \\    net.onFrame(bytes);
        \\    return 1;
        \\}
        \\const canceled = platform.setTimeout(() => { fired = -100; }, 0);
        \\platform.clearTimeout(canceled);
        \\platform.setTimeout(() => {
        \\    fired++;
        \\    platform.setTimeout(() => { fired++; }, 10);
        \\}, 10);
        \\export async function tick() {
        \\    timers.runDue();
        \\    return Date.now() > 1700000000000 && /^wors$/.test('wors')
        \\        ? await Promise.resolve(result + fired)
        \\        : -1;
        \\}
        \\export async function key(code, pressed, repeat) {
        \\    return await Promise.resolve(code === 0x29 && !repeat
        \\        ? result + 10 * fired + spaceTransitions++ + pressed
        \\        : code * 4 + pressed * 2 + repeat);
        \\}
        \\export async function pointer(x, y, buttons) {
        \\    return await Promise.resolve((buttons * 1024 + x) * 1024 + y);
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
        \\    platform.log('WOrS platform log verified');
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
        \\export async function checkHost() {
        \\    const smoke = await import('./host-smoke.js');
        \\    return await smoke.checkHost(platform);
        \\}
        \\export async function startHostOnNetwork() {
        \\    const {startHost} = await import('./host/core/host.js');
        \\    const {openStore} = await import('./state/store.js');
        \\    const {createFiles} = await import('./state/files.js');
        \\    let store = null;
        \\    try {
        \\        if (platform.disk) store = openStore(platform.disk, {log: platform.log}).files;
        \\    } catch (e) {
        \\        platform.log(`wors-state: no saved state this time: ${e.status} ${e.message}`);
        \\    }
        \\    platform.files = createFiles({boot: platform.files, store});
        \\    let connect;
        \\    platform.listen = (host, port, onConnection) => {
        \\        connect = onConnection;
        \\        return net.listen(host, port, onConnection);
        \\    };
        \\    startHost({
        \\        platform,
        \\        machine: { name: 'standalone', features: {} },
        \\        config: { root: '/wors', state: '/state', port: 8765 },
        \\    });
        \\    if (store) {
        \\        const {countBoots} = await import('./host-smoke.js');
        \\        platform.log('WORS_METAL: state boot ' + await countBoots(connect));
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
        if (api.call(session, "checkAssets", &.{}, 0, &result, &diagnostic, diagnostic.len) != 0 or result != 1) {
            api.close(session);
            return reportFailure(log, &diagnostic);
        }
        log("WORS_METAL: QuickJS read files through the platform hooks\r\n");
    } else if (storage != null) {
        var result: i32 = 0;
        if (api.call(session, "checkDesktop", &.{}, 0, &result, &diagnostic, diagnostic.len) != 0) {
            api.close(session);
            return reportFailure(log, &diagnostic);
        }
        if (result == 1) log("WORS_METAL: QuickJS read WOrS desktop files from the boot disk\r\n");
        if (host_smoke.enabled and result == 1) {
            const export_name: [*:0]const u8 = if (nic == null) "checkHost" else "startHostOnNetwork";
            if (api.call(session, export_name, &.{}, 0, &result, &diagnostic, diagnostic.len) != 0 or result != 1) {
                api.close(session);
                return reportFailure(log, &diagnostic);
            }
            log(if (nic == null)
                "WORS_METAL: host core served the WOrS desktop through an in-memory connection\r\n"
            else
                "WORS_METAL: host core listening on TCP port 8765\r\n");
        }
    }
    live = .{ .api = api, .session = session, .log = log };
    return .{ .state = &live, .dispatch = &Live.dispatch, .poll = if (nic != null) &Live.poll else null };
}

pub fn main() void {
    boot.launch(&run);
}
