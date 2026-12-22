const std = @import("std");
const uefi = std.os.uefi;
const GraphicsOutput = uefi.protocol.GraphicsOutput;
const io = @import("io.zig");
const keyboard = @import("keyboard.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");
const cpu = @import("cpu.zig");
const block = @import("block.zig");
const fat = @import("fat.zig");
const heap = @import("heap.zig");
const clock = @import("clock.zig");
const events = @import("events.zig");
const cursor_overlay = @import("cursor.zig");
const usermode = @import("usermode.zig");
const ipc = @import("user-ipc.zig");

const com1 = 0x3f8;
var memory_map: [128 * 1024]u8 align(8) = undefined;
var kernel_stack: [1024 * 1024]u8 align(16) = undefined;
var kernel_framebuffer: Framebuffer = undefined;
var kernel_memory_map: uefi.tables.MemoryMapSlice = undefined;
var frames: memory.Frames = .{};
pub const RuntimeLoop = struct {
    state: *anyopaque,
    dispatch: *const fn (*anyopaque, events.Event) anyerror!void,
    poll: ?*const fn (*anyopaque, *events.Queue) anyerror!bool = null,
};
const Runtime = *const fn (*memory.Frames, *heap.Heap, clock.Clock, ?*Storage, bool, *const fn ([]const u8) void) anyerror!RuntimeLoop;
var runtime: ?Runtime = null;

const Framebuffer = struct {
    pixels: [*]volatile u32,
    width: usize,
    height: usize,
    stride: usize,
    size: usize,
    rgb: bool,

    fn fromMode(mode: *const GraphicsOutput.Mode) !Framebuffer {
        const info = mode.info;
        const rgb = switch (info.pixel_format) {
            .red_green_blue_reserved_8_bit_per_color => true,
            .blue_green_red_reserved_8_bit_per_color => false,
            else => return error.UnsupportedPixelFormat,
        };
        const stride: usize = info.pixels_per_scan_line;
        const width: usize = info.horizontal_resolution;
        const height: usize = info.vertical_resolution;
        if (width < 2 or height < 2 or stride < width or
            mode.frame_buffer_base == 0 or mode.frame_buffer_base % @alignOf(u32) != 0 or
            height > mode.frame_buffer_size / @sizeOf(u32) / stride)
        {
            return error.InvalidFramebuffer;
        }
        return .{
            .pixels = @ptrFromInt(mode.frame_buffer_base),
            .width = width,
            .height = height,
            .stride = stride,
            .size = mode.frame_buffer_size,
            .rgb = rgb,
        };
    }

    fn color(self: Framebuffer, r: u32, g: u32, b: u32) u32 {
        return if (self.rgb) r | (g << 8) | (b << 16) else b | (g << 8) | (r << 16);
    }

    fn surface(self: Framebuffer) cursor_overlay.Surface {
        return .{ .pixels = self.pixels, .width = self.width, .height = self.height, .stride = self.stride };
    }

    fn paint(self: Framebuffer, inverted: bool) void {
        const colors = [2][2]u32{
            .{ self.color(24, 38, 64), self.color(45, 212, 191) },
            .{ self.color(250, 180, 60), self.color(98, 82, 206) },
        };
        const mask: u32 = if (inverted) 0x00ff_ffff else 0;
        for (0..self.height) |y| {
            const row = colors[@intFromBool(y >= self.height / 2)];
            for (0..self.width) |x| {
                self.pixels[y * self.stride + x] = row[@intFromBool(x >= self.width / 2)] ^ mask;
            }
        }
    }
};

fn startSerial() void {
    io.writePort(com1 + 1, 0); // Interrupts off.
    io.writePort(com1 + 3, 0x80); // Access the baud divisor.
    io.writePort(com1, 1); // 115200 baud.
    io.writePort(com1 + 1, 0);
    io.writePort(com1 + 3, 3); // Eight data bits, no parity, one stop bit.
    io.writePort(com1 + 2, 0xc7); // Enable and clear FIFOs.
    io.writePort(com1 + 4, 0x03); // DTR and RTS.
}

fn serial(text: []const u8) void {
    for (text) |byte| {
        for (0..100_000) |_| {
            if (io.readPort(com1 + 5) & 0x20 != 0) {
                io.writePort(com1, byte);
                break;
            }
            std.atomic.spinLoopHint();
        }
    }
}

pub const Storage = struct {
    disk: block.Device,
    volume: fat.Volume,
};

fn openStorage() !?Storage {
    var disk = block.Device.start(&frames, &serial) catch |err| {
        if (err == error.NoBlockDevice) return null;
        return err;
    };
    var line: [64]u8 = undefined;
    serial(try std.fmt.bufPrint(&line, "WORS_METAL: block queue size {d}\r\n", .{disk.count}));
    const volume = fat.Volume.open(&disk) catch |err| {
        if (err == error.NotFat32) return null;
        return err;
    };
    return .{ .disk = disk, .volume = volume };
}

fn checkStorage(storage: *Storage) !bool {
    const disk = &storage.disk;
    const volume = storage.volume;
    const file = try volume.lookup(disk, "/state.bin") orelse return false;
    const signature = "WORS-TEST-DISK-1";
    if (file.directory or file.size <= signature.len or file.size > 512) return false;
    const sector_index = try volume.firstSector(file.cluster);
    try disk.transfer(.read, sector_index);
    const sector = disk.buffer();
    // Only the smoke test's explicitly formatted scratch image opts into writes.
    if (!std.mem.eql(u8, sector[0..signature.len], signature)) return false;
    switch (sector[signature.len]) {
        0 => {
            sector[signature.len] = 1;
            try disk.transfer(.write, sector_index);
            try disk.transfer(.flush, 0);
            @memset(sector, 0);
            try disk.transfer(.read, sector_index);
            if (!std.mem.eql(u8, sector[0..signature.len], signature) or sector[signature.len] != 1) return error.BlockReadbackFailed;
            serial("WORS_METAL: storage write verified\r\n");
        },
        1 => serial("WORS_METAL: storage survived reboot\r\n"),
        else => return error.InvalidStorageFixture,
    }

    const asset = try volume.lookup(disk, "/runtime/dist/Standalone Test Asset.html") orelse return error.MissingFatAsset;
    const folder = try volume.lookup(disk, "/runtime/dist") orelse return error.MissingFatAsset;
    var list = try volume.directory(folder);
    var names: usize = 0;
    var found_asset = false;
    while (try list.next(disk)) |item| {
        if (std.mem.eql(u8, item.name(), "Standalone Test Asset.html")) {
            found_asset = true;
            if (item.entry.size != asset.size or item.entry.directory) return error.InvalidFatAssetEntry;
        }
        names += 1;
    }
    if (!found_asset or names != 13) return error.InvalidFatAssetListing;
    var contents: [8123]u8 = undefined;
    try volume.readFile(disk, asset, &contents);
    for (&contents, 0..) |byte, i| {
        if (byte != @as(u8, @truncate(i * 17 + 3))) return error.InvalidFatAssetContent;
    }
    if (try volume.lookup(disk, "/runtime/dist/missing.html") != null) return error.UnexpectedFatAsset;
    serial("WORS_METAL: FAT32 asset read verified\r\n");
    return true;
}

fn openProgram(storage: ?usermode.Storage, path: []const u8) ?usermode.Program {
    const disk = storage orelse return null;
    return usermode.Program.open(&frames, disk, path) catch |err| {
        serial("WORS_METAL: optional disk program failed: ");
        serial(path);
        serial(" ");
        serial(@errorName(err));
        serial("\r\n");
        return null;
    };
}

fn stepProgram(slot: *?usermode.Program, storage: ?usermode.Storage, screen: usermode.Display, endpoint: ipc.Endpoint) !?usize {
    const program = if (slot.*) |*active| active else return null;
    const status = (try program.step(&serial, storage, screen, endpoint)) orelse return null;
    program.close();
    endpoint.channel.close(endpoint.side);
    slot.* = null;
    return status;
}

fn run(framebuffer: Framebuffer, kernel_heap: *heap.Heap) !noreturn {
    framebuffer.paint(false);
    serial("WORS_METAL: framebuffer painted\r\n");
    const pointer_available = try keyboard.start();
    var input: keyboard.Input = .{ .pointer = if (pointer_available) .{} else null };
    const surface = framebuffer.surface();
    var cursor = cursor_overlay.Cursor.centered(surface);
    timer.start();
    const initial_tick = timer.ticks();
    while (timer.ticks() -% initial_tick < 3) timer.idle();
    serial("WORS_METAL: timer interrupts verified\r\n");
    const rtc = try clock.Clock.start();
    usermode.setRealtime(rtc);
    var line: [96]u8 = undefined;
    serial(try std.fmt.bufPrint(&line, "WORS_METAL: UTC milliseconds {d}\r\n", .{rtc.unixMillis()}));
    var storage = try openStorage();
    const mounted = if (storage) |*volume| volume else null;
    const fixture = if (mounted) |volume| try checkStorage(volume) else false;
    const user_storage: ?usermode.Storage = if (mounted) |volume| .{ .disk = &volume.disk, .volume = volume.volume } else null;
    const screen: usermode.Display = .{ .surface = surface, .rgb = framebuffer.rgb, .input = &input };
    try usermode.verify(&frames, &serial, user_storage, fixture, screen);
    if (pointer_available) cursor.draw(surface);
    serial("WORS_METAL: user mode exit, page permissions, and ELF load verified\r\n");
    const runtime_loop = if (runtime) |start_runtime| try start_runtime(&frames, kernel_heap, rtc, mounted, fixture, &serial) else null;
    var program = openProgram(user_storage, "/EFI/WORS/USER.ELF");
    var worker = openProgram(user_storage, "/EFI/WORS/WORKER.ELF");
    var channel: ipc.Channel = .{ .online = .{ program != null, worker != null } };
    const background: usermode.Display = .{ .surface = surface, .rgb = framebuffer.rgb, .input = null, .allow_present = false };
    serial("WORS_METAL: keyboard ready\r\n");

    var inverted = false;
    var pending: events.Queue = .{};
    var last_tick = timer.ticks();
    var poll_again = false;
    while (true) {
        if (!poll_again) timer.idle();
        if (runtime_loop != null) {
            const tick = timer.ticks();
            if (tick != last_tick) {
                last_tick = tick;
                try pending.push(.{ .timer = tick });
            }
        }
        for (0..16) |_| {
            if (program != null) break; // The foreground program owns input.
            switch (input.next() orelse break) {
                .pointer => |event| {
                    cursor.move(surface, event);
                    serial(try std.fmt.bufPrint(&line, "WORS_METAL: pointer moved {d} {d}, buttons {d}\r\n", .{
                        event.x, event.y, event.buttons,
                    }));
                    if (runtime_loop != null) try pending.push(.{ .pointer = event });
                },
                .key => |key| {
                    if (key.isSpaceTransition()) {
                        if (key.pressed) {
                            inverted = !inverted;
                            cursor.erase(surface);
                            framebuffer.paint(inverted);
                            if (pointer_available) cursor.draw(surface);
                            serial(if (inverted) "WORS_METAL: colors inverted\r\n" else "WORS_METAL: colors restored\r\n");
                        } else {
                            serial("WORS_METAL: space released\r\n");
                        }
                    }
                    if (runtime_loop != null) try pending.push(.{ .key = key });
                },
            }
        }
        if (runtime_loop) |active| {
            poll_again = if (active.poll) |poll| try poll(active.state, &pending) else false;
            while (pending.pop()) |event| try active.dispatch(active.state, event);
        }
        if (program != null) {
            cursor.erase(surface);
            const result = try stepProgram(&program, user_storage, screen, .{ .channel = &channel, .side = .foreground });
            if (pointer_available) cursor.draw(surface);
            if (result) |status| {
                if (status == 0) {
                    serial("WORS_METAL: executed user program from EFI disk\r\n");
                } else {
                    serial(try std.fmt.bufPrint(&line, "WORS_METAL: optional disk program exited with status {d}\r\n", .{status}));
                }
            }
        }
        if (try stepProgram(&worker, user_storage, background, .{ .channel = &channel, .side = .worker })) |status| {
            if (status == 0) {
                serial("WORS_METAL: executed background program from EFI disk\r\n");
            } else {
                serial(try std.fmt.bufPrint(&line, "WORS_METAL: optional background program exited with status {d}\r\n", .{status}));
            }
        }
        try usermode.stepChildren(&frames, &serial, user_storage, background);
    }
}

fn halt(err: anyerror) noreturn {
    serial("WORS_METAL: boot failed: 500 ");
    serial(@errorName(err));
    serial("\r\n");
    asm volatile ("cli" ::: .{ .memory = true });
    while (true) asm volatile ("hlt");
}

fn checkFrames() !void {
    frames.addMap(kernel_memory_map);
    const first = try frames.acquire();
    const second = try frames.acquire();
    if (first == second or first % memory.page_size != 0 or second % memory.page_size != 0) return error.InvalidFrame;
    const left: *volatile u64 = @ptrFromInt(first);
    const right: *volatile u64 = @ptrFromInt(second);
    left.* = 0x574f52535f504731;
    right.* = 0x574f52535f504732;
    if (left.* != 0x574f52535f504731 or right.* != 0x574f52535f504732) return error.FrameWriteFailed;
    try frames.release(first);
    if (try frames.acquire() != first) return error.FrameReuseFailed;
    try frames.release(first);
    try frames.release(second);
    serial("WORS_METAL: physical frames verified\r\n");
}

fn kernelMain() callconv(uefi.cc) noreturn {
    const stack_pointer = asm volatile ("mov %%rsp, %[stack]"
        : [stack] "=r" (-> usize),
    );
    const base = @intFromPtr(&kernel_stack);
    if (stack_pointer < base or stack_pointer >= base + kernel_stack.len) halt(error.WrongKernelStack);
    serial("WORS_METAL: kernel stack active\r\n");
    checkFrames() catch |err| halt(err);
    cpu.loadSegments() catch |err| halt(err);
    cpu.loadPageTables(&frames, @intFromPtr(kernel_framebuffer.pixels), kernel_framebuffer.size) catch |err| halt(err);
    serial("WORS_METAL: kernel CPU tables active\r\n");
    var kernel_heap = heap.start(&frames) catch |err| halt(err);
    heap.check(kernel_heap) catch |err| halt(err);
    serial("WORS_METAL: kernel heap verified\r\n");
    return run(kernel_framebuffer, &kernel_heap) catch |err| halt(err);
}

fn enterKernel(framebuffer: Framebuffer) noreturn {
    kernel_framebuffer = framebuffer;
    // x86-64 UEFI uses the Microsoft ABI. Reserve its 32-byte argument area
    // below an aligned stack top before CALL pushes the return address.
    const stack = @intFromPtr(&kernel_stack) + kernel_stack.len - 32;
    asm volatile (
        \\mov %[stack], %%rsp
        \\call *%[entry]
        \\ud2
        :
        : [stack] "r" (stack),
          [entry] "r" (&kernelMain),
        : .{ .memory = true });
    unreachable;
}

fn boot() !noreturn {
    const services = uefi.system_table.boot_services orelse return error.NoBootServices;
    const graphics = try services.locateProtocol(GraphicsOutput, null) orelse return error.NoGraphicsOutput;
    const framebuffer = try Framebuffer.fromMode(graphics.mode);

    // Firmware may change the map on the first exit attempt. Fetch a fresh key
    // and retry without calling other firmware services in between.
    for (0..3) |_| {
        const map = try services.getMemoryMap(&memory_map);
        services.exitBootServices(uefi.handle, map.info.key) catch |err| {
            if (err == error.InvalidParameter) continue;
            return err;
        };

        // Until WOrS installs its own interrupt handlers, keep interrupts off.
        asm volatile ("cli" ::: .{ .memory = true });
        serial("WORS_METAL: boot services exited\r\n");
        kernel_memory_map = map;
        enterKernel(framebuffer);
    }
    return error.FirmwareHandoffFailed;
}

pub fn launch(start_runtime: ?Runtime) noreturn {
    runtime = start_runtime;
    startSerial();
    // Returning to firmware is unsafe after attempting ExitBootServices.
    boot() catch |err| halt(err);
}

pub fn main() void {
    launch(null);
}
