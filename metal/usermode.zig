const std = @import("std");
const cpu = @import("cpu.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");
const Clock = @import("clock.zig").Clock;
const elf = @import("user-elf.zig");
const block = @import("block.zig");
const fat = @import("fat.zig");
const Surface = @import("cursor.zig").Surface;
const Input = @import("keyboard.zig").Input;
const user_heap = @import("user-heap.zig");
const user_map = @import("user-map.zig");
const user_threads = @import("user-threads.zig");
const Pipe = @import("user-pipe.zig").Pipe;
const user_socket = @import("user-socket.zig");
const user_shared = @import("user-shared.zig");
const ipc = @import("user-ipc.zig");

const page_size = memory.page_size;
const code_address = 1 << 39; // PML4 slot 1, above the kernel's identity map.
const entries_per_table = 512;
// A static WPE WebKit executable has a roughly 134 MiB load image.
const image_tables = 128;
const image_pages = image_tables * entries_per_table;
const stack_index = image_pages + 1; // Leave an unmapped guard page below the stack.
const stack_pages = 512;
const stack_base = code_address + stack_index * page_size;
const stack_top = stack_base + stack_pages * page_size;
const heap_index = stack_index + stack_pages + 1;
const heap_base = code_address + heap_index * page_size;
const map_index = std.mem.alignForward(usize, heap_index + user_heap.page_count + 1, entries_per_table);
const map_base = code_address + map_index * page_size;
const table_count = (map_index + user_map.page_count) / entries_per_table;
const directory_count = (table_count + entries_per_table - 1) / entries_per_table;
const table_offset = 1 + directory_count;
const demo = @embedFile(".cache/user-demo.elf");
const max_disk_program_size = 256 * 1024 * 1024;
const max_spawn_arguments = 16;
const max_spawn_bytes = 4096;
const user_readonly: u64 = 0x05; // Present and user-accessible.
const user_writable: u64 = user_readonly | 0x02;
const user_address_end = map_base + user_map.page_count * page_size;

var active_pages: ?[]const u64 = null;
var console: *const fn ([]const u8) void = undefined;
var mounted: ?Storage = null;
var file_buffer: [8192]u8 = undefined;
var display: Display = undefined;
var scanline: [4096]u8 = undefined;
var active_heap: *user_heap.Heap = undefined;
var active_frames: ?*memory.Frames = null;
var active_mappings: user_map.Mappings = undefined;
var active_endpoint: ?ipc.Endpoint = null;
var active_thread_pointer: usize = 0;
var active_threads: ?*user_threads.Group = null;
var active_thread_index: usize = 0;
var active_process_id: u32 = 0;
var next_process_id: u32 = 1;
var realtime: ?Clock = null;
const File = struct { entry: fat.Entry, offset: usize = 0, references: usize = 1, nonblocking: bool = false };
const DirectoryHandle = struct {
    allocator: std.mem.Allocator,
    entry: fat.Entry,
    cursor: fat.Directory,
    position: usize = 0,
    references: usize = 1,
    nonblocking: bool = false,
};
const Descriptor = union(enum) { input, output, entropy, file: usize, directory: *DirectoryHandle, pipe_read: usize, pipe_write: usize, socket: user_socket.Endpoint, shared: usize };
const descriptor_count = 128;
const Descriptors = [descriptor_count]?Descriptor;
const DescriptorFlags = [descriptor_count]bool;
const Files = [descriptor_count]?File;
const Pipes = [8]Pipe;
const initial_descriptors: Descriptors = .{ .input, .output, .output } ++ @as([descriptor_count - 3]?Descriptor, @splat(null));
var active_descriptors: ?*Descriptors = null;
var active_descriptor_flags: ?*DescriptorFlags = null;
var active_files: ?*Files = null;
var active_pipes: ?*Pipes = null;
var sockets: user_socket.Pool = .{};
var shared_memory: user_shared.Pool = .{};
var child_epoch: usize = 0;
const fs_base_msr: u32 = 0xc0000100;

pub fn setRealtime(clock: Clock) void {
    realtime = clock;
}

fn readThreadPointer() usize {
    var low: u32 = undefined;
    var high: u32 = undefined;
    asm volatile ("rdmsr"
        : [low] "={eax}" (low),
          [high] "={edx}" (high),
        : [msr] "{ecx}" (fs_base_msr),
    );
    return (@as(usize, high) << 32) | low;
}

fn writeThreadPointer(value: usize) void {
    asm volatile ("wrmsr"
        :
        : [msr] "{ecx}" (fs_base_msr),
          [low] "{eax}" (@as(u32, @truncate(value))),
          [high] "{edx}" (@as(u32, @truncate(value >> 32))),
        : .{ .memory = true });
}

pub const Display = struct {
    surface: Surface,
    rgb: bool,
    input: ?*Input,
    allow_present: bool = true,
};

const InputEvent = extern struct {
    kind: u32,
    first: i32,
    second: i32,
    third: i32,
};

pub const Storage = struct {
    disk: *block.Device,
    volume: fat.Volume,
};

export var wors_user_saved_stack: usize = 0;
export var wors_user_saved_ip: usize = 0;
export var wors_user_fault_code: usize = 0;
export var wors_paused_stack: usize = 0;
// Fifteen saved general registers and the five-word ring-3 interrupt frame.
const saved_user_words = user_threads.saved_words;
export var wors_active_frame: usize = 0;
export var wors_active_fpu: usize = 0;
export var wors_user_can_yield: u8 = 0;
export var wors_user_waiting: u8 = 0;
export var wors_user_thread_exited: u8 = 0;
export var wors_kernel_fpu: [512]u8 align(16) = undefined;
export const wors_initial_user_fpu: [512]u8 align(16) = initialFpu();

fn initialFpu() [512]u8 {
    var state: [512]u8 = @splat(0);
    std.mem.writeInt(u16, state[0..2], 0x037f, .little); // x87 control word.
    std.mem.writeInt(u32, state[24..28], 0x1f80, .little); // MXCSR.
    return state;
}

export fn wors_user_resume() callconv(.naked) void {
    asm volatile (
        \\movw $0x10, %%cx
        \\movw %%cx, %%ss
        \\movw %%cx, %%ds
        \\movw %%cx, %%es
        \\movq wors_user_saved_stack(%%rip), %%rsp
        \\jmp *wors_user_saved_ip(%%rip)
        ::: .{ .memory = true });
}

fn userChunk(address: usize, length: usize, writable: bool) ?[]u8 {
    if (address < code_address or address >= user_address_end or length > user_address_end - address) return null;
    const pages = active_pages orelse return null;
    const offset = address - code_address;
    var mapping = pages[offset / page_size];
    const required = if (writable) user_writable else user_readonly;
    if (mapping & required != required and active_mappings.fault(address, writable, false)) {
        flushPage(address);
        mapping = pages[offset / page_size];
    }
    if (mapping & required != required) return null;
    const physical: [*]u8 = @ptrFromInt(mapping & 0x000f_ffff_ffff_f000);
    const within_page = offset % page_size;
    return physical[within_page..][0..@min(length, page_size - within_page)];
}

fn readUser(address: usize, output: []u8) bool {
    var copied: usize = 0;
    while (copied < output.len) {
        const chunk = userChunk(address +% copied, output.len - copied, false) orelse return false;
        @memcpy(output[copied..][0..chunk.len], chunk);
        copied += chunk.len;
    }
    return true;
}

fn userWritable(address: usize, length: usize) bool {
    var copied: usize = 0;
    while (copied < length) {
        const chunk = userChunk(address +% copied, length - copied, true) orelse return false;
        copied += chunk.len;
    }
    return true;
}

fn residentRange(address: usize, length: usize) isize {
    if (length == 0) return 0;
    if (address < code_address or address >= user_address_end or length > user_address_end - address) return -12;
    const pages = active_pages orelse return -38;
    const first = (address - code_address) / page_size;
    const last = (address - code_address + length - 1) / page_size;
    for (pages[first .. last + 1]) |mapping| {
        if (mapping & 0x000f_ffff_ffff_f000 == 0) return -12;
    }
    // The native kernel has no swap or page eviction. Every backed user
    // page stays resident until its owner explicitly releases the mapping.
    return 0;
}

fn writeUser(address: usize, source: []const u8) void {
    var copied: usize = 0;
    while (copied < source.len) {
        const chunk = userChunk(address +% copied, source.len - copied, true) orelse unreachable;
        @memcpy(chunk, source[copied..][0..chunk.len]);
        copied += chunk.len;
    }
}

fn readFile(path_address: usize, path_length: usize, destination: usize, capacity: usize) isize {
    const storage = mounted orelse return -19; // ENODEV
    var path_buffer: [256]u8 = undefined;
    if (path_length == 0 or path_length > path_buffer.len or capacity > file_buffer.len) return -22;
    const path = path_buffer[0..path_length];
    if (!readUser(path_address, path)) return -14;
    if (std.mem.indexOfScalar(u8, path, 0) != null) return -22;
    const file = (storage.volume.lookup(storage.disk, path) catch |err| switch (err) {
        error.InvalidFatPath => return -22,
        else => return -5, // EIO
    }) orelse return -2; // ENOENT
    if (file.directory) return -21; // EISDIR
    if (file.size > capacity) return -105; // ENOBUFS

    // Validate every destination page before returning any file bytes.
    if (!userWritable(destination, file.size)) return -14;
    storage.volume.readFile(storage.disk, file, file_buffer[0..file.size]) catch return -5;
    writeUser(destination, file_buffer[0..file.size]);
    return @intCast(file.size);
}

fn lookupPath(storage: Storage, address: usize, length: usize) !fat.Entry {
    var buffer: [1024]u8 = undefined;
    if (length == 0) return error.MissingFile;
    if (length >= buffer.len) return error.NameTooLong;
    if (!readUser(address, buffer[1..][0..length])) return error.UserFault;
    if (std.mem.indexOfScalar(u8, buffer[1..][0..length], 0) != null) return error.InvalidFatPath;
    buffer[0] = '/';
    const raw_path = if (buffer[1] == '/') buffer[1..][0..length] else buffer[0 .. length + 1];
    const trimmed = std.mem.trimEnd(u8, raw_path, "/");
    const path = if (trimmed.len == 0) "/" else trimmed;
    const entry = (try storage.volume.lookup(storage.disk, path)) orelse return error.MissingFile;
    if (path.len < raw_path.len and !entry.directory) return error.NotFatDirectory;
    return entry;
}

fn pathError(err: anyerror) isize {
    return switch (err) {
        error.MissingFile => -2,
        error.UserFault => -14,
        error.InvalidFatPath => -22,
        error.NotFatDirectory => -20,
        error.NameTooLong => -36,
        else => -5,
    };
}

fn isEntropyPath(address: usize, length: usize) bool {
    const device = "/dev/urandom";
    var path: [device.len]u8 = undefined;
    return length == path.len and readUser(address, &path) and std.mem.eql(u8, &path, device);
}

fn readEntropy(destination: usize, length: usize) isize {
    var bytes: [256]u8 = undefined;
    if (length > bytes.len) return -5;
    if (length == 0) return 0;
    if (!userWritable(destination, length)) return -14;
    cpu.fillHardwareRandom(bytes[0..length]) catch |err| return switch (err) {
        error.Unavailable => -19,
        error.RetryLimit => -5,
    };
    writeUser(destination, bytes[0..length]);
    return @intCast(length);
}

fn openRead(address: usize, length: usize, flags: usize) isize {
    const descriptors = active_descriptors orelse return -19;
    if (isEntropyPath(address, length)) {
        if (flags & 16 != 0) return -20;
        if (!cpu.hasHardwareRandom()) return -19;
        const fd = freeDescriptor(descriptors, 0) orelse return -24;
        descriptors[fd] = .entropy;
        active_descriptor_flags.?[fd] = flags & 4 != 0;
        return @intCast(fd);
    }
    const storage = mounted orelse return -19;
    const entry = lookupPath(storage, address, length) catch |err| return pathError(err);
    if (entry.directory) return openDirectoryEntry(storage, entry, flags);
    if (flags & 16 != 0) return -20;
    const fd = freeDescriptor(descriptors, 0) orelse return -24;
    for (active_files.?, 0..) |*file, index| {
        if (file.* != null) continue;
        file.* = .{ .entry = entry, .nonblocking = flags & 2 != 0 };
        descriptors[fd] = .{ .file = index };
        active_descriptor_flags.?[fd] = flags & 4 != 0;
        return @intCast(fd);
    }
    return -24; // EMFILE
}

fn openDirectoryEntry(storage: Storage, entry: fat.Entry, flags: usize) isize {
    const frames = active_frames orelse return -38;
    const descriptors = active_descriptors orelse return -38;
    const fd = freeDescriptor(descriptors, 0) orelse return -24;
    const cursor = storage.volume.directory(entry) catch return -5;
    const allocator = frames.allocator();
    const directory = allocator.create(DirectoryHandle) catch return -12;
    directory.* = .{ .allocator = allocator, .entry = entry, .cursor = cursor, .nonblocking = flags & 2 != 0 };
    descriptors[fd] = .{ .directory = directory };
    active_descriptor_flags.?[fd] = flags & 4 != 0;
    return @intCast(fd);
}

fn releaseDirectory(directory: *DirectoryHandle) void {
    directory.references -= 1;
    if (directory.references == 0) directory.allocator.destroy(directory);
}

fn nextDirectory(fd: usize, output: usize, name_capacity: usize) isize {
    const descriptor = (descriptorSlot(fd) orelse return -9).*.?;
    if (descriptor != .directory) return -20;
    const storage = mounted orelse return -19;
    const Record = extern struct { inode: u64, position: u64, kind: u32, length: u32, name: [256]u8 };
    if (!userWritable(output, @sizeOf(Record))) return -14;
    const directory = descriptor.directory;
    var cursor = directory.cursor;
    const entry = (cursor.next(storage.disk) catch return -5) orelse {
        directory.cursor = cursor;
        return 0;
    };
    const name = if (entry.name().len <= 255) entry.name() else entry.alias_bytes[0..entry.alias_length];
    if (name.len > name_capacity) return -22;
    directory.cursor = cursor;
    directory.position += 1;
    var record: Record = .{
        .inode = (@as(u64, directory.entry.cluster) << 32) | directory.position,
        .position = directory.position,
        .kind = if (entry.entry.directory) 4 else 8,
        .length = @intCast(name.len),
        .name = @splat(0),
    };
    @memcpy(record.name[0..name.len], name);
    writeUser(output, std.mem.asBytes(&record));
    return 1;
}

fn freeDescriptor(descriptors: *const Descriptors, minimum: usize) ?usize {
    for (descriptors[minimum..], minimum..) |descriptor, index| {
        if (descriptor == null) return index;
    }
    return null;
}

fn descriptorSlot(fd: usize) ?*?Descriptor {
    const descriptors = active_descriptors orelse return null;
    if (fd >= descriptors.len or descriptors[fd] == null) return null;
    return &descriptors[fd];
}

fn retainAttachment(attachment: user_socket.Attachment) void {
    switch (attachment) {
        .socket => |endpoint| sockets.retain(endpoint),
        .shared => |object| shared_memory.retain(object, 1),
    }
}

fn releaseAttachment(attachment: user_socket.Attachment) void {
    switch (attachment) {
        .socket => |endpoint| releaseSocket(endpoint),
        .shared => |object| shared_memory.release(object),
    }
}

fn releaseSocket(endpoint: user_socket.Endpoint) void {
    if (!sockets.release(endpoint)) return;
    while (sockets.readable(endpoint)) {
        const packet = (sockets.peek(endpoint) catch unreachable).?;
        var discarded: [user_socket.max_attachments]user_socket.Attachment = undefined;
        const count = packet.attachments().len;
        @memcpy(discarded[0..count], packet.attachments());
        sockets.consume(endpoint);
        for (discarded[0..count]) |attachment| releaseAttachment(attachment);
    }
}

fn attachmentDescriptor(attachment: user_socket.Attachment) Descriptor {
    return switch (attachment) {
        .socket => |endpoint| .{ .socket = endpoint },
        .shared => |object| .{ .shared = object },
    };
}

fn descriptorAttachment(descriptor: Descriptor) ?user_socket.Attachment {
    return switch (descriptor) {
        .socket => |endpoint| .{ .socket = endpoint },
        .shared => |object| .{ .shared = object },
        else => null,
    };
}

fn closeDescriptor(fd: usize) isize {
    const slot = descriptorSlot(fd) orelse return -9;
    switch (slot.*.?) {
        .pipe_read => |index| active_pipes.?[index].readers -= 1,
        .pipe_write => |index| active_pipes.?[index].writers -= 1,
        .socket => |endpoint| releaseSocket(endpoint),
        .shared => |object| shared_memory.release(object),
        .directory => |directory| releaseDirectory(directory),
        .file => |index| {
            const file = &active_files.?[index];
            file.*.?.references -= 1;
            if (file.*.?.references == 0) file.* = null;
        },
        else => {},
    }
    slot.* = null;
    active_descriptor_flags.?[fd] = false;
    if (active_threads) |threads| threads.wakeDescriptors();
    return 0;
}

fn duplicateDescriptor(fd: usize, destination: usize, cloexec: bool, minimum: usize) isize {
    const source = (descriptorSlot(fd) orelse return -9).*.?;
    const descriptors = active_descriptors.?;
    if (minimum >= descriptors.len) return -22;
    const target = if (destination == std.math.maxInt(usize))
        freeDescriptor(descriptors, minimum) orelse return -24
    else
        destination;
    if (target >= descriptors.len) return -9;
    if (target == fd) return @intCast(target);
    if (descriptors[target] != null) _ = closeDescriptor(target);
    switch (source) {
        .pipe_read => |index| active_pipes.?[index].readers += 1,
        .pipe_write => |index| active_pipes.?[index].writers += 1,
        .socket => |endpoint| sockets.retain(endpoint),
        .shared => |object| shared_memory.retain(object, 1),
        .directory => |directory| directory.references += 1,
        .file => |index| active_files.?[index].?.references += 1,
        else => {},
    }
    descriptors[target] = source;
    active_descriptor_flags.?[target] = cloexec;
    return @intCast(target);
}

fn fdControl(fd: usize, action: usize, value: usize) isize {
    const descriptor = (descriptorSlot(fd) orelse return -9).*.?;
    const flags = active_descriptor_flags.?;
    switch (action) {
        0 => return @intFromBool(flags[fd]),
        1 => flags[fd] = value != 0,
        2 => {
            const result: isize = switch (descriptor) {
                .input, .entropy => 0,
                .output => 1,
                .file => |index| if (active_files.?[index].?.nonblocking) 2 else 0,
                .pipe_read => |index| if (active_pipes.?[index].read_nonblocking) 2 else 0,
                .pipe_write => |index| if (active_pipes.?[index].write_nonblocking) 3 else 1,
                .socket => |endpoint| if (sockets.nonblocking(endpoint)) 10 else 8,
                .shared => 8,
                .directory => |directory| if (directory.nonblocking) 2 else 0,
            };
            return result;
        },
        3 => {
            const nonblocking = value & 2 != 0;
            switch (descriptor) {
                .file => |index| active_files.?[index].?.nonblocking = nonblocking,
                .pipe_read => |index| active_pipes.?[index].read_nonblocking = nonblocking,
                .pipe_write => |index| active_pipes.?[index].write_nonblocking = nonblocking,
                .socket => |endpoint| sockets.setNonblocking(endpoint, nonblocking),
                .shared => if (nonblocking) return -95,
                .directory => |directory| directory.nonblocking = nonblocking,
                else => if (nonblocking) return -95,
            }
        },
        else => return -22,
    }
    return 0;
}

fn waitDescriptors(deadline: ?u64) void {
    active_threads.?.threads[active_thread_index].wait = .{ .address = null, .deadline_ms = deadline };
    wors_user_waiting = 1;
}

fn readPipe(pipe: *Pipe, destination: usize, capacity: usize) isize {
    if (capacity == 0) return 0;
    if (pipe.count == 0) {
        if (pipe.writers == 0) return 0;
        if (pipe.read_nonblocking) return -11;
        waitDescriptors(null);
        return 0;
    }
    const count = pipe.peek(file_buffer[0..@min(file_buffer.len, capacity)]);
    if (!userWritable(destination, count)) return -14;
    writeUser(destination, file_buffer[0..count]);
    pipe.consume(count);
    active_threads.?.wakeDescriptors();
    return @intCast(count);
}

fn createSocketPair(destination: usize, flags: usize) isize {
    const descriptors = active_descriptors orelse return -38;
    if (!userWritable(destination, 2 * @sizeOf(i32))) return -14;
    const first = freeDescriptor(descriptors, 0) orelse return -24;
    const second = freeDescriptor(descriptors, first + 1) orelse return -24;
    const endpoints = sockets.create(flags & 2 != 0) catch return -23;
    descriptors[first] = .{ .socket = endpoints[0] };
    descriptors[second] = .{ .socket = endpoints[1] };
    active_descriptor_flags.?[first] = flags & 4 != 0;
    active_descriptor_flags.?[second] = flags & 4 != 0;
    const fds: [2]i32 = .{ @intCast(first), @intCast(second) };
    writeUser(destination, std.mem.asBytes(&fds));
    return 0;
}

fn readSocket(endpoint: user_socket.Endpoint, destination: usize, capacity: usize, nonblocking: bool, full_length: *usize, attachment_address: usize, attachment_capacity: usize, received_attachments: *usize, truncated: *usize, close_on_exec: bool) isize {
    const packet = (sockets.peek(endpoint) catch {
        if (nonblocking or sockets.nonblocking(endpoint)) return -11;
        waitDescriptors(null);
        return 0;
    }) orelse return 0;
    const bytes = packet.bytes();
    const count = @min(bytes.len, capacity);
    if (!userWritable(destination, count)) return -14;
    const descriptors = active_descriptors.?;
    var fds: [user_socket.max_attachments]i32 = undefined;
    var accepted: usize = 0;
    for (descriptors, 0..) |descriptor, index| {
        if (accepted == @min(packet.attachments().len, attachment_capacity)) break;
        if (descriptor == null) {
            fds[accepted] = @intCast(index);
            accepted += 1;
        }
    }
    if (!userWritable(attachment_address, accepted * @sizeOf(i32))) return -14;
    var discarded: [user_socket.max_attachments]user_socket.Attachment = undefined;
    const attachments = packet.attachments();
    for (attachments[0..accepted], 0..) |attachment, index| {
        const fd: usize = @intCast(fds[index]);
        descriptors[fd] = attachmentDescriptor(attachment);
        active_descriptor_flags.?[fd] = close_on_exec;
    }
    const discarded_count = attachments.len - accepted;
    @memcpy(discarded[0..discarded_count], attachments[accepted..]);
    received_attachments.* = accepted;
    truncated.* = @intFromBool(discarded_count != 0);
    writeUser(attachment_address, std.mem.sliceAsBytes(fds[0..accepted]));
    writeUser(destination, bytes[0..count]);
    full_length.* = bytes.len;
    sockets.consume(endpoint);
    for (discarded[0..discarded_count]) |attachment| releaseAttachment(attachment);
    return @intCast(count);
}

fn writeSocket(endpoint: user_socket.Endpoint, source: usize, length: usize, nonblocking: bool, attachment_address: usize, count: usize) isize {
    if (length > user_socket.max_packet) return -90;
    if (count > user_socket.max_attachments) return -90;
    const bytes = file_buffer[0..length];
    if (!readUser(source, bytes)) return -14;
    var fds: [user_socket.max_attachments]i32 = undefined;
    if (!readUser(attachment_address, std.mem.sliceAsBytes(fds[0..count]))) return -14;
    var attachments: [user_socket.max_attachments]user_socket.Attachment = undefined;
    for (fds[0..count], 0..) |fd, index| {
        if (fd < 0) return -9;
        const descriptor = (descriptorSlot(@intCast(fd)) orelse return -9).*.?;
        attachments[index] = descriptorAttachment(descriptor) orelse return -95;
    }
    sockets.send(endpoint, bytes, attachments[0..count]) catch |err| switch (err) {
        error.PeerClosed => return -32,
        error.MessageTooLarge => return -90,
        error.CircularAttachment => return -40,
        error.WouldBlock => {
            if (nonblocking or sockets.nonblocking(endpoint)) return -11;
            waitDescriptors(null);
            return 0;
        },
    };
    for (attachments[0..count]) |attachment| retainAttachment(attachment);
    return @intCast(length);
}

fn socketMessage(fd: usize, address: usize, receive: bool) isize {
    const descriptor = (descriptorSlot(fd) orelse return -9).*.?;
    if (descriptor != .socket) return -88;
    const Message = extern struct {
        data: usize,
        length: usize,
        full_length: usize,
        nonblocking: usize,
        fds: usize,
        fd_count: usize,
        truncated: usize,
        close_on_exec: usize,
    };
    var message: Message = undefined;
    if (!readUser(address, std.mem.asBytes(&message))) return -14;
    if (!receive) return writeSocket(descriptor.socket, message.data, message.length, message.nonblocking != 0, message.fds, message.fd_count);
    if (!userWritable(address, @sizeOf(Message))) return -14;
    message.full_length = 0;
    const capacity = @min(message.fd_count, user_socket.max_attachments);
    message.fd_count = 0;
    message.truncated = 0;
    const result = readSocket(descriptor.socket, message.data, message.length, message.nonblocking != 0, &message.full_length, message.fds, capacity, &message.fd_count, &message.truncated, message.close_on_exec != 0);
    if (result >= 0) writeUser(address, std.mem.asBytes(&message));
    return result;
}

fn writePipe(pipe: *Pipe, address: usize, length: usize) isize {
    if (length == 0) return 0;
    if (pipe.readers == 0) return -32;
    if (pipe.freeSpace() == 0 or (length <= Pipe.capacity and pipe.freeSpace() < length)) {
        if (pipe.write_nonblocking) return -11;
        waitDescriptors(null);
        return 0;
    }
    const count = @min(length, pipe.freeSpace());
    if (!readUser(address, file_buffer[0..count])) return -14;
    pipe.append(file_buffer[0..count]);
    active_threads.?.wakeDescriptors();
    return @intCast(count);
}

fn readDescriptor(fd: usize, destination: usize, capacity: usize, offset: ?usize) isize {
    const slot = descriptorSlot(fd) orelse return -9;
    const descriptor = &slot.*.?;
    switch (descriptor.*) {
        .output, .pipe_write => return -9,
        .input => return if (offset == null) 0 else -29,
        .entropy => return if (offset == null) readEntropy(destination, @min(capacity, 256)) else -29,
        .pipe_read => |index| return if (offset == null) readPipe(&active_pipes.?[index], destination, capacity) else -29,
        .socket => |endpoint| {
            if (offset != null) return -29;
            if (capacity == 0) return 0;
            var full_length: usize = 0;
            var attachments: usize = 0;
            var truncated: usize = 0;
            return readSocket(endpoint, destination, capacity, false, &full_length, 0, 0, &attachments, &truncated, false);
        },
        .shared => return -9,
        .directory => return -21,
        .file => |index| {
            const file = &active_files.?[index].?;
            const storage = mounted orelse return -19;
            const start = offset orelse file.offset;
            if (start > std.math.maxInt(isize)) return -22;
            const count = @min(file.entry.size -| start, capacity, file_buffer.len);
            if (count == 0) return 0;
            if (!userWritable(destination, count)) return -14;
            const data = file_buffer[0..count];
            storage.volume.readFileRange(storage.disk, file.entry, start, data) catch return -5;
            writeUser(destination, data);
            if (offset == null) file.offset += count;
            return @intCast(count);
        },
    }
}

fn seekDescriptor(fd: usize, bits: usize, origin: usize) isize {
    const slot = descriptorSlot(fd) orelse return -9;
    const descriptor = &slot.*.?;
    if (descriptor.* == .directory) {
        const directory = descriptor.directory;
        if (origin == 1 and bits == 0) return @intCast(directory.position);
        if (origin != 0 or bits > std.math.maxInt(isize)) return -22;
        const storage = mounted orelse return -19;
        var cursor = storage.volume.directory(directory.entry) catch return -5;
        for (0..bits) |_| {
            _ = (cursor.next(storage.disk) catch return -5) orelse return -22;
        }
        directory.cursor = cursor;
        directory.position = bits;
        return @intCast(bits);
    }
    if (descriptor.* != .file) return -29;
    const file = &active_files.?[descriptor.file].?;
    const base: isize = switch (origin) {
        0 => 0,
        1 => @intCast(file.offset),
        2 => @intCast(file.entry.size),
        else => return -22,
    };
    const offset = std.math.add(isize, base, @bitCast(bits)) catch return -75;
    if (offset < 0) return -22;
    file.offset = @intCast(offset);
    return offset;
}

fn fileInfo(address: usize, length: usize, destination: usize) isize {
    const Info = extern struct { size: u64, kind: u64 };
    if (!userWritable(destination, @sizeOf(Info))) return -14;
    const info: Info = if (length == 0) descriptor: {
        const slot = descriptorSlot(address) orelse return -9;
        break :descriptor switch (slot.*.?) {
            .input, .output => .{ .size = 0, .kind = 3 },
            .entropy => .{ .size = 0, .kind = 5 },
            .file => |index| .{ .size = active_files.?[index].?.entry.size, .kind = 1 },
            .pipe_read, .pipe_write => .{ .size = 0, .kind = 4 },
            .socket => .{ .size = 0, .kind = 6 },
            .shared => |object| .{ .size = shared_memory.size(object), .kind = 7 },
            .directory => .{ .size = 0, .kind = 2 },
        };
    } else path: {
        if (isEntropyPath(address, length)) {
            if (!cpu.hasHardwareRandom()) return -2;
            break :path .{ .size = 0, .kind = 5 };
        }
        const storage = mounted orelse return -19;
        const entry = lookupPath(storage, address, length) catch |err| return pathError(err);
        break :path .{ .size = entry.size, .kind = if (entry.directory) 2 else 1 };
    };
    writeUser(destination, std.mem.asBytes(&info));
    return 0;
}

fn writeSerial(address: usize, length: usize) isize {
    var buffer: [256]u8 = undefined;
    if (length > buffer.len) return -22;
    if (!readUser(address, buffer[0..length])) return -14;
    console(buffer[0..length]);
    return @intCast(length);
}

fn createPipe(destination: usize, flags: usize) isize {
    const descriptors = active_descriptors orelse return -38;
    const pipes = active_pipes orelse return -38;
    if (!userWritable(destination, 2 * @sizeOf(i32))) return -14;
    const reader = freeDescriptor(descriptors, 0) orelse return -24;
    const writer = freeDescriptor(descriptors, reader + 1) orelse return -24;
    for (pipes, 0..) |*pipe, index| {
        if (pipe.readers != 0 or pipe.writers != 0) continue;
        pipe.reset(flags & 2 != 0);
        descriptors[reader] = .{ .pipe_read = index };
        descriptors[writer] = .{ .pipe_write = index };
        active_descriptor_flags.?[reader] = flags & 4 != 0;
        active_descriptor_flags.?[writer] = flags & 4 != 0;
        const fds: [2]i32 = .{ @intCast(reader), @intCast(writer) };
        writeUser(destination, std.mem.asBytes(&fds));
        return 0;
    }
    return -23; // ENFILE
}

fn pollDescriptor(fd: i32, interest: u16) u16 {
    const input = 0x01;
    const output = 0x04;
    const pipe_error = 0x08;
    const hangup = 0x10;
    const invalid = 0x20;
    if (fd < 0) return 0;
    const slot = descriptorSlot(@intCast(fd)) orelse return invalid;
    return switch (slot.*.?) {
        .input, .entropy, .file, .directory => interest & input,
        .output => interest & output,
        .pipe_read => |index| result: {
            const pipe = &active_pipes.?[index];
            break :result (if (pipe.count != 0) interest & input else @as(u16, 0)) |
                (if (pipe.writers == 0) @as(u16, hangup) else 0);
        },
        .pipe_write => |index| result: {
            const pipe = &active_pipes.?[index];
            break :result if (pipe.readers == 0) pipe_error else if (pipe.freeSpace() != 0) interest & output else 0;
        },
        .socket => |endpoint| (if (sockets.readable(endpoint) or !sockets.peerOpen(endpoint)) interest & input else @as(u16, 0)) |
            (if (sockets.writable(endpoint)) interest & output else @as(u16, 0)) |
            (if (!sockets.peerOpen(endpoint)) @as(u16, hangup) else 0),
        .shared => interest & (input | output),
    };
}

fn pollDescriptors(address: usize, count: usize, milliseconds: usize, timed: bool) isize {
    if (active_threads == null) return -38;
    const PollFd = extern struct { fd: i32, events: u16, revents: u16 };
    var poll: [descriptor_count]PollFd = undefined;
    if (count > poll.len) return -22;
    const bytes = std.mem.sliceAsBytes(poll[0..count]);
    if (!readUser(address, bytes) or !userWritable(address, bytes.len)) return -14;
    var ready: isize = 0;
    for (poll[0..count]) |*item| {
        item.revents = pollDescriptor(item.fd, item.events);
        if (item.revents != 0) ready += 1;
    }
    writeUser(address, bytes);
    if (ready == 0 and (!timed or milliseconds != 0)) {
        const deadline = if (timed) timer.ticks() * 10 +| milliseconds +| 9 else null;
        waitDescriptors(deadline);
    }
    return ready;
}

fn mappingError(err: anyerror) isize {
    return switch (err) {
        error.OutOfMemory => -12,
        error.PermissionDenied => -13,
        else => -22,
    };
}

fn createThread(entry: usize, stack: usize, thread_pointer: usize, stack_info: usize) isize {
    const threads = active_threads orelse return -38;
    const pages = active_pages orelse return -38;
    if (userChunk(entry, 1, false) == null or pages[(entry - code_address) / page_size] & cpu.no_execute != 0)
        return -14;
    if (stack % 16 != 0 or stack < 8 or !userWritable(stack - 8, 8) or
        !userWritable(thread_pointer, @sizeOf(usize))) return -14;
    var owned: user_threads.StackRange = undefined;
    if (!readUser(stack_info, std.mem.asBytes(&owned))) return -14;
    const id = threads.create(entry, stack, thread_pointer, owned) catch return -11;
    return @intCast(id);
}

fn controlThread(operation: usize, tid: usize, thread_pointer: usize, output: usize) isize {
    const group = active_threads orelse return -38;
    if (tid == 0 or tid > group.threads.len) return -3;
    const index = tid - 1;
    if (index == active_thread_index) return -22;
    const thread = &group.threads[index];
    if (thread.entry == 0 or thread.thread_pointer != thread_pointer) return -3;
    switch (operation) {
        38 => {
            if (thread.suspended) return -16;
            thread.suspended = true;
        },
        39 => {
            if (!thread.suspended) return -22;
            thread.suspended = false;
        },
        40 => {
            if (!thread.suspended) return -22;
            const Registers = extern struct {
                stack_pointer: usize,
                general: [15]usize,
                instruction_pointer: usize,
            };
            if (!userWritable(output, @sizeOf(Registers))) return -14;
            const registers: Registers = if (thread.paused) .{
                // The interrupt frame follows the fifteen saved general registers.
                .stack_pointer = thread.frame[18],
                .general = thread.frame[0..15].*,
                .instruction_pointer = thread.frame[15],
            } else .{
                .stack_pointer = thread.stack,
                .general = @splat(0),
                .instruction_pointer = thread.entry,
            };
            writeUser(output, std.mem.asBytes(&registers));
        },
        else => unreachable,
    }
    return 0;
}

const SpawnArgument = extern struct { address: usize, length: usize };
const InheritedDescriptor = struct { attachment: user_socket.Attachment, target: usize };
const SpawnRequest = struct {
    path: [1024]u8 = undefined,
    path_length: usize,
    bytes: [max_spawn_bytes]u8 = undefined,
    arguments: [max_spawn_arguments]struct { offset: usize, length: usize } = undefined,
    count: usize,
    inherited: ?InheritedDescriptor = null,
};

fn spawnProgram(path_address: usize, path_length: usize, arguments: usize, count: usize, inherited: ?InheritedDescriptor) isize {
    const storage = mounted orelse return -19;
    if (active_process_id == 0) return -38;
    if (path_length == 0 or path_length > 1024 or count > max_spawn_arguments) return -22;
    const slot = for (&children) |*entry| {
        if (entry.* == null) break entry;
    } else return -11;
    var request: SpawnRequest = .{ .path_length = path_length, .count = count, .inherited = inherited };
    const path = request.path[0..path_length];
    if (!readUser(path_address, path)) return -14;
    if (std.mem.indexOfScalar(u8, path, 0) != null) return -22;
    const file = (storage.volume.lookup(storage.disk, path) catch |err| return pathError(err)) orelse return -2;
    if (file.directory or file.size == 0 or file.size > max_disk_program_size) return -8;
    var descriptors: [max_spawn_arguments]SpawnArgument = undefined;
    if (!readUser(arguments, std.mem.sliceAsBytes(descriptors[0..count]))) return -14;
    var used: usize = 0;
    for (descriptors[0..count], 0..) |argument, index| {
        if (argument.length > request.bytes.len - used) return -7;
        const buffer = request.bytes[used..][0..argument.length];
        if (!readUser(argument.address, buffer)) return -14;
        if (std.mem.indexOfScalar(u8, buffer, 0) != null) return -22;
        request.arguments[index] = .{ .offset = used, .length = argument.length };
        used += argument.length;
    }
    const pid = allocateProcessId();
    if (inherited) |descriptor| retainAttachment(descriptor.attachment);
    // Loading another address space and an entire ELF belongs to the kernel
    // scheduler's main loop, after the caller has left its syscall frame.
    slot.* = .{ .parent = active_process_id, .pid = pid, .request = request };
    return @intCast(pid);
}

fn spawnWithDescriptor(address: usize) isize {
    const Spec = extern struct {
        path: usize,
        path_length: usize,
        arguments: usize,
        count: usize,
        source_fd: usize,
        target_fd: usize,
    };
    var spec: Spec = undefined;
    if (!readUser(address, std.mem.asBytes(&spec))) return -14;
    const descriptor = (descriptorSlot(spec.source_fd) orelse return -9).*.?;
    if (spec.target_fd >= descriptor_count) return -22;
    const attachment = descriptorAttachment(descriptor) orelse return -95;
    return spawnProgram(spec.path, spec.path_length, spec.arguments, spec.count, .{
        .attachment = attachment,
        .target = spec.target_fd,
    });
}

fn waitProgram(pid: usize, output: usize) isize {
    for (&children) |*slot| {
        const child = if (slot.*) |*entry| entry else continue;
        if (child.pid != pid or child.parent != active_process_id) continue;
        if (child.auto_reap) return -10;
        const status = child.status orelse {
            waitDescriptors(null);
            return 0;
        };
        const exit_status: u32 = @truncate(status);
        if (!userWritable(output, @sizeOf(u32))) return -14;
        writeUser(output, std.mem.asBytes(&exit_status));
        slot.* = null;
        return 0;
    }
    return -10;
}

fn controlChild(pid: usize, terminate: bool) isize {
    for (&children) |*slot| {
        const child = if (slot.*) |*entry| entry else continue;
        if (child.pid != pid or child.parent != active_process_id) continue;
        if (terminate) {
            if (child.status == null) child.terminate = true;
        } else if (child.status != null) {
            slot.* = null;
        } else {
            child.auto_reap = true;
        }
        if (!terminate) child_epoch +%= 1;
        return 0;
    }
    return -3;
}

fn createSharedMemory(size: usize) isize {
    const frames = active_frames orelse return -38;
    const descriptors = active_descriptors orelse return -38;
    const fd = freeDescriptor(descriptors, 0) orelse return -24;
    const object = shared_memory.create(frames.allocator(), size) catch |err| return switch (err) {
        error.InvalidSize => -22,
        error.OutOfMemory => -12,
        error.ObjectLimit => -23,
    };
    descriptors[fd] = .{ .shared = object };
    active_descriptor_flags.?[fd] = true;
    return @intCast(fd);
}

fn mapSharedMemory(fd: usize, address: usize) isize {
    const descriptor = (descriptorSlot(fd) orelse return -9).*.?;
    if (descriptor != .shared) return -19;
    const Spec = extern struct { hint: usize, length: usize, protection: usize, offset: usize };
    var spec: Spec = undefined;
    if (!readUser(address, std.mem.asBytes(&spec))) return -14;
    const base = active_mappings.mapShared(spec.hint, spec.length, spec.protection, descriptor.shared, spec.offset) catch |err| return mappingError(err);
    flushActive();
    return @intCast(base);
}

fn waitWord(address: usize, expected: u32, milliseconds: usize, timed: bool) isize {
    const threads = active_threads orelse return -38;
    if (address % @sizeOf(u32) != 0) return -22;
    const bytes = userChunk(address, @sizeOf(u32), false) orelse return -14;
    if (std.mem.readInt(u32, bytes[0..4], .little) != expected) return -11;
    if (timed and milliseconds == 0) return -110;
    const deadline = if (timed) timer.ticks() * 10 +| milliseconds +| 9 else null;
    threads.threads[active_thread_index].wait = .{ .address = address, .deadline_ms = deadline };
    wors_user_waiting = 1;
    return 0;
}

fn sendMessage(address: usize, length: usize) isize {
    const endpoint = active_endpoint orelse return -19;
    var buffer: [ipc.max_message_size]u8 = undefined;
    if (length == 0 or length > buffer.len) return -22;
    const bytes = buffer[0..length];
    if (!readUser(address, bytes)) return -14;
    endpoint.channel.send(endpoint.side, bytes) catch |err| return switch (err) {
        error.InvalidSize => -22,
        error.PeerClosed => -32, // EPIPE
        error.WouldBlock => -11, // EAGAIN
    };
    return @intCast(length);
}

fn receiveMessage(destination: usize, capacity: usize) isize {
    const endpoint = active_endpoint orelse return -19;
    const bytes = (endpoint.channel.peek(endpoint.side) catch return -11) orelse return 0;
    if (capacity < bytes.len) return -90; // EMSGSIZE
    if (!userWritable(destination, bytes.len)) return -14;
    writeUser(destination, bytes);
    endpoint.channel.consume(endpoint.side);
    return @intCast(bytes.len);
}

fn presentRow(address: usize, x: usize, y: usize, count: usize) isize {
    if (!display.allow_present) return -19;
    const surface = display.surface;
    if (y >= surface.height or x > surface.width or count > surface.width - x or
        count > scanline.len / 4) return -22;
    const pixels = scanline[0 .. count * 4];
    if (!readUser(address, pixels)) return -14;
    for (0..count) |column| {
        const pixel = pixels[column * 4 ..][0..4];
        const red: u32 = pixel[0];
        const green: u32 = pixel[1];
        const blue: u32 = pixel[2];
        surface.pixels[y * surface.stride + x + column] =
            (green << 8) | if (display.rgb) red | (blue << 16) else blue | (red << 16);
    }
    return @intCast(count);
}

fn pollInput(address: usize) isize {
    const input = display.input orelse return -19;
    // A naturally aligned event fits in one page, so no input is consumed
    // until the complete destination is known to be writable.
    if (address % @sizeOf(InputEvent) != 0) return -22;
    const destination = userChunk(address, @sizeOf(InputEvent), true) orelse return -14;
    const event: InputEvent = switch (input.next() orelse return 0) {
        .key => |key| .{ .kind = 1, .first = key.code, .second = @intFromBool(key.pressed), .third = @intFromBool(key.repeat) },
        .pointer => |motion| .{ .kind = 2, .first = motion.x, .second = motion.y, .third = motion.buttons },
    };
    @memcpy(destination, std.mem.asBytes(&event));
    return 1;
}

export fn wors_user_syscall(number: usize, address: usize, length: usize, destination: usize, capacity: usize) callconv(std.os.uefi.cc) isize {
    switch (number) {
        1 => return writeSerial(address, length),
        2 => return @intCast(timer.ticks() * 10),
        3 => return readFile(address, length, destination, capacity),
        4 => return presentRow(address, length, destination, capacity),
        5 => return @bitCast((@as(u64, display.surface.height) << 32) | display.surface.width),
        6 => return pollInput(address),
        7 => {
            const allocated = active_heap.allocate(address) catch |err| return switch (err) {
                error.InvalidSize => -22,
                error.OutOfMemory => -12,
            };
            return @intCast(allocated);
        },
        8 => {
            active_heap.release(address) catch return -22;
            flushActive();
            return 0;
        },
        10 => return sendMessage(address, length),
        11 => return receiveMessage(address, length),
        12 => {
            if (address != 0 and !userWritable(address, @sizeOf(usize))) return -14;
            active_thread_pointer = address;
            writeThreadPointer(address);
            return 0;
        },
        13 => return openRead(address, length, destination),
        14 => return closeDescriptor(address),
        15 => return readDescriptor(address, length, destination, null),
        16 => return readDescriptor(address, length, destination, capacity),
        17 => return seekDescriptor(address, length, destination),
        18 => return fileInfo(address, length, destination),
        19 => {
            const slot = descriptorSlot(address) orelse return -9;
            return switch (slot.*.?) {
                .output => writeSerial(length, @min(destination, 256)),
                .pipe_write => |index| writePipe(&active_pipes.?[index], length, destination),
                .socket => |endpoint| if (destination == 0) 0 else writeSocket(endpoint, length, destination, false, 0, 0),
                else => -9,
            };
        },
        20 => {
            if (capacity > 1) return -22;
            const base = active_mappings.map(address, length, destination, capacity != 0) catch |err| return mappingError(err);
            flushActive();
            return @intCast(base);
        },
        21 => {
            active_mappings.unmap(address, length) catch |err| return mappingError(err);
            flushActive();
            return 0;
        },
        22 => {
            active_mappings.protect(address, length, destination) catch |err| return mappingError(err);
            flushActive();
            return 0;
        },
        23 => return createThread(address, length, destination, capacity),
        25 => return if (active_threads != null) @intCast(active_thread_index + 1) else -38,
        26 => return waitWord(address, @truncate(length), destination, capacity != 0),
        27 => {
            const threads = active_threads orelse return -38;
            if (address % @sizeOf(u32) != 0) return -22;
            if (userChunk(address, @sizeOf(u32), false) == null) return -14;
            threads.wake(address, length != 0);
            return 0;
        },
        28 => return if (realtime) |clock| @intCast(clock.unixMillis()) else -19,
        29 => return createPipe(address, length),
        30 => return pollDescriptors(address, length, destination, capacity != 0),
        31 => return duplicateDescriptor(address, length, destination != 0, capacity),
        32 => return if (active_process_id != 0) @intCast(active_process_id) else -38,
        33 => return fdControl(address, length, destination),
        34 => {
            active_mappings.advise(address, length, destination != 0) catch |err| return mappingError(err);
            flushActive();
            return 0;
        },
        35 => {
            const pages = active_pages orelse return -38;
            var backed: usize = 0;
            for (pages) |page| backed += @intFromBool(page & 0x000f_ffff_ffff_f000 != 0);
            return @intCast(backed * page_size);
        },
        36 => return readEntropy(address, length),
        37 => {
            if (active_threads == null or active_thread_index != 0) return -38;
            const bounds = [2]usize{ stack_base, stack_pages * page_size };
            if (!userWritable(address, @sizeOf(@TypeOf(bounds)))) return -14;
            writeUser(address, std.mem.asBytes(&bounds));
            return 0;
        },
        38, 39, 40 => return controlThread(number, address, length, destination),
        41 => return if (active_frames) |frames| @intCast(frames.countPages(address != 0)) else -38,
        42 => return spawnProgram(address, length, destination, capacity, null),
        43 => return waitProgram(address, length),
        44 => return createSocketPair(address, length),
        45 => return spawnWithDescriptor(address),
        46 => return socketMessage(address, length, false),
        47 => return socketMessage(address, length, true),
        48 => {
            const descriptor = (descriptorSlot(address) orelse return -9).*.?;
            if (descriptor != .socket) return -88;
            return @intFromBool(sockets.peerOpen(descriptor.socket));
        },
        49 => return controlChild(address, false),
        50 => return controlChild(address, true),
        51 => return createSharedMemory(address),
        52 => return mapSharedMemory(address, length),
        53 => {
            const descriptor = (descriptorSlot(address) orelse return -9).*.?;
            if (descriptor != .shared) return -95;
            return if (shared_memory.size(descriptor.shared) == length) 0 else -95;
        },
        54 => return nextDirectory(address, length, destination),
        55 => return residentRange(address, length),
        else => return -38, // ENOSYS
    }
}

export fn wors_user_suspend() callconv(.naked) void {
    asm volatile (
        \\pushq %%rcx
        \\pushq %%rdx
        \\pushq %%rbx
        \\pushq %%rbp
        \\pushq %%rsi
        \\pushq %%rdi
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        \\pushq %%r12
        \\pushq %%r13
        \\pushq %%r14
        \\pushq %%r15
        \\pushq %%rax
        \\movq wors_active_fpu(%%rip), %%rax
        \\fxsave64 (%%rax)
        // IRQ0's IST stack can be reused while the process is paused.
        \\movq %%rsp, %%rsi
        \\movq wors_active_frame(%%rip), %%rdi
        \\movq %%rdi, wors_paused_stack(%%rip)
        \\mov %[words], %%ecx
        \\cld
        \\rep movsq
        \\jmp wors_user_resume
        :
        : [words] "i" (saved_user_words),
        : .{ .memory = true });
}

fn userSyscall() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 8(%%rsp)
        \\jne 2f
        \\test %%rax, %%rax
        \\jnz 1f
        \\mov %%rdi, %%rax
        \\jmp wors_user_resume
        \\1:
        \\cmp $24, %%rax
        \\jne 6f
        \\movb $1, wors_user_thread_exited(%%rip)
        \\xorl %%eax, %%eax
        \\jmp wors_user_resume
        \\6:
        \\cmp $9, %%rax
        \\jne 3f
        \\cmpb $0, wors_user_can_yield(%%rip)
        \\je 3f
        \\xorl %%eax, %%eax
        \\jmp wors_user_suspend
        \\3:
        \\pushq %%rcx
        \\pushq %%rdx
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        // Microsoft x64 shadow space, fifth argument, and aligned FXSAVE area.
        \\subq $568, %%rsp
        \\fxsave64 48(%%rsp)
        \\fxrstor64 wors_initial_user_fpu(%%rip)
        \\cld
        \\mov %%rax, %%rcx
        \\mov %%rdi, %%rdx
        \\mov %%r8, %%r9
        \\mov %%rsi, %%r8
        \\mov %%r10, 32(%%rsp)
        \\movq wors_timer_ticks(%%rip), %%rax
        \\movq %%rax, 40(%%rsp)
        \\sti
        \\call wors_user_syscall
        \\cli
        \\fxrstor64 48(%%rsp)
        // Honor ticks that occurred while the syscall was in kernel mode.
        \\cmpb $0, wors_user_can_yield(%%rip)
        \\je 5f
        \\movq 40(%%rsp), %%rcx
        \\cmpq wors_timer_ticks(%%rip), %%rcx
        \\jne 5f
        \\cmpb $0, wors_user_waiting(%%rip)
        \\5:
        \\leaq 568(%%rsp), %%rsp
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdx
        \\popq %%rcx
        \\jne 4f
        \\iretq
        \\4: jmp wors_user_suspend
        \\2: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

export fn wors_user_demand_fault(address: usize, error_code: usize) bool {
    if (error_code & 5 != 4) return false; // Only non-present faults from ring 3.
    if (!active_mappings.fault(address, error_code & 2 != 0, error_code & 16 != 0)) return false;
    flushPage(address);
    return true;
}

fn userPageFault() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 16(%%rsp)
        \\jne 2f
        \\pushq %%rax
        \\pushq %%rcx
        \\pushq %%rdx
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        \\subq $552, %%rsp
        \\fxsave64 32(%%rsp)
        \\fxrstor64 wors_initial_user_fpu(%%rip)
        \\cld
        \\mov %%cr2, %%rcx
        \\movq 608(%%rsp), %%rdx
        \\call wors_user_demand_fault
        \\fxrstor64 32(%%rsp)
        \\test %%al, %%al
        \\leaq 552(%%rsp), %%rsp
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdx
        \\popq %%rcx
        \\popq %%rax
        \\jz 3f
        \\addq $8, %%rsp
        \\iretq
        \\3:
        \\mov %%cr2, %%rcx
        \\cmp %%rdx, %%rcx
        \\jne 1f
        \\mov wors_user_fault_code(%%rip), %%rax
        \\cmpq %%rax, (%%rsp)
        \\jne 1f
        \\jmp wors_user_resume
        \\1: mov $-1, %%rax
        \\jmp wors_user_resume
        \\2: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

fn enter(entry: usize, stack_pointer: usize, probe_address: usize, test_disk: bool) usize {
    const kernel_thread_pointer = readThreadPointer();
    writeThreadPointer(active_thread_pointer);
    defer writeThreadPointer(kernel_thread_pointer);
    // Only trusted boot fixtures run here and follow the trampoline's register contract.
    return asm volatile (
        \\pushfq
        \\cli
        \\pushq %%rbx
        \\pushq %%rbp
        \\pushq %%rdx
        \\pushq %%rsi
        \\pushq %%rdi
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        \\pushq %%r12
        \\pushq %%r13
        \\pushq %%r14
        \\pushq %%r15
        \\movq %%rsp, wors_user_saved_stack(%%rip)
        \\leaq 1f(%%rip), %%rcx
        \\movq %%rcx, wors_user_saved_ip(%%rip)
        \\fxsave64 wors_kernel_fpu(%%rip)
        \\cmpq $0, wors_paused_stack(%%rip)
        \\jne 2f
        \\pushq %[user_ss]
        \\pushq %[stack]
        \\pushq $0x202
        \\pushq %[user_cs]
        \\pushq %[entry]
        \\fxrstor64 wors_initial_user_fpu(%%rip)
        // RDX and R9 carry the boot fixture arguments.
        \\xorl %%eax, %%eax
        \\xorl %%ebx, %%ebx
        \\xorl %%ebp, %%ebp
        \\xorl %%ecx, %%ecx
        \\xorl %%esi, %%esi
        \\xorl %%edi, %%edi
        \\xorl %%r8d, %%r8d
        \\xorl %%r10d, %%r10d
        \\xorl %%r11d, %%r11d
        \\xorl %%r12d, %%r12d
        \\xorl %%r13d, %%r13d
        \\xorl %%r14d, %%r14d
        \\xorl %%r15d, %%r15d
        \\iretq
        \\2:
        \\movq wors_paused_stack(%%rip), %%rsp
        \\movq $0, wors_paused_stack(%%rip)
        \\movq wors_active_fpu(%%rip), %%rcx
        \\fxrstor64 (%%rcx)
        \\popq %%rax
        \\popq %%r15
        \\popq %%r14
        \\popq %%r13
        \\popq %%r12
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdi
        \\popq %%rsi
        \\popq %%rbp
        \\popq %%rbx
        \\popq %%rdx
        \\popq %%rcx
        \\iretq
        \\1:
        \\fxrstor64 wors_kernel_fpu(%%rip)
        \\popq %%r15
        \\popq %%r14
        \\popq %%r13
        \\popq %%r12
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdi
        \\popq %%rsi
        \\popq %%rdx
        \\popq %%rbp
        \\popq %%rbx
        \\popfq
        : [result] "={rax}" (-> usize),
        : [user_ss] "i" (cpu.user_data_selector),
          [stack] "r" (stack_pointer),
          [user_cs] "i" (cpu.user_code_selector),
          [entry] "r" (entry),
          [address] "{rdx}" (probe_address),
          [disk] "{r9}" (@as(usize, @intFromBool(test_disk))),
        : .{ .rcx = true, .memory = true });
}

fn flush(cr3: usize) void {
    asm volatile ("mov %[base], %%cr3"
        :
        : [base] "r" (cr3),
        : .{ .memory = true });
}

fn flushActive() void {
    flush(asm volatile ("mov %%cr3, %[out]"
        : [out] "=r" (-> usize),
    ));
}

fn flushPage(address: usize) void {
    asm volatile ("invlpg (%[address])"
        :
        : [address] "r" (address),
        : .{ .memory = true });
}

const AddressSpace = struct {
    frames: *memory.Frames,
    pages: []align(page_size) u8,
    mappings: *[table_count * entries_per_table]u64,
    heap: user_heap.Heap,
    virtual: user_map.Mappings,

    fn init(frames: *memory.Frames) !AddressSpace {
        const allocator = frames.allocator();
        const pages = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), (table_offset + table_count + stack_pages) * page_size);
        @memset(pages, 0);
        const tables: *[table_offset + table_count][entries_per_table]u64 = @ptrCast(pages.ptr);
        const mappings: *[table_count * entries_per_table]u64 = @ptrCast(&tables[table_offset]);
        const stack = pages[(table_offset + table_count) * page_size ..];
        for (0..directory_count) |index| tables[0][index] = @intFromPtr(&tables[1 + index]) | user_writable;
        for (0..table_count) |index| tables[1 + index / entries_per_table][index % entries_per_table] = @intFromPtr(&tables[table_offset + index]) | user_writable;
        for (mappings[stack_index..][0..stack_pages], 0..) |*entry, index| {
            entry.* = @intFromPtr(stack.ptr + index * page_size) | user_writable | cpu.no_execute;
        }
        return .{
            .frames = frames,
            .pages = pages,
            .mappings = mappings,
            .heap = .{
                .allocator = allocator,
                .base = heap_base,
                .entries = mappings[heap_index..][0..user_heap.page_count],
            },
            .virtual = .{
                .allocator = allocator,
                .base = map_base,
                .entries = mappings[map_index..][0..user_map.page_count],
                .shared_pool = &shared_memory,
            },
        };
    }

    fn deinit(self: *AddressSpace) void {
        const allocator = self.heap.allocator;
        self.heap.deinit();
        self.virtual.deinit();
        elf.unload(allocator, self.mappings[0..image_pages]);
        allocator.free(self.pages);
    }

    fn initialStack(self: *AddressSpace, arguments: []const []const u8) usize {
        const stack = self.pages[(table_offset + table_count) * page_size ..];
        var offset = stack.len;
        var pointers: [max_spawn_arguments]usize = undefined;
        for (arguments, 0..) |argument, index| {
            offset -= argument.len + 1;
            @memcpy(stack[offset..][0..argument.len], argument);
            stack[offset + argument.len] = 0;
            pointers[index] = stack_base + offset;
        }
        // argc, argv, argv terminator, environment terminator and auxv.
        const word_count = arguments.len + 9;
        offset = std.mem.alignBackward(usize, offset - word_count * @sizeOf(usize), 16);
        const words: [*]usize = @ptrFromInt(@intFromPtr(stack.ptr) + offset);
        words[0] = arguments.len;
        @memcpy(words[1..][0..arguments.len], pointers[0..arguments.len]);
        words[1 + arguments.len] = 0;
        words[2 + arguments.len] = 0;
        words[3 + arguments.len ..][0..6].* = .{ 23, 0, 6, page_size, 0, 0 };
        return stack_base + offset;
    }

    fn activate(self: *AddressSpace, log: *const fn ([]const u8) void, storage: ?Storage, screen: Display) !Activation {
        const cr3 = asm volatile ("mov %%cr3, %[out]"
            : [out] "=r" (-> usize),
        );
        const root: *[512]u64 = @ptrFromInt(cr3 & ~@as(usize, page_size - 1));
        if (root[1] != 0) return error.UserSlotInUse;
        root[1] = @intFromPtr(self.pages.ptr) | user_writable;
        flush(cr3);
        active_heap = &self.heap;
        active_frames = self.frames;
        active_mappings = self.virtual;
        active_pages = self.mappings;
        mounted = storage;
        console = log;
        display = screen;
        return .{ .cr3 = cr3, .root = root, .gates = timer.installUserProofGates(&userSyscall, &userPageFault) };
    }
};

const Activation = struct {
    cr3: usize,
    root: *[512]u64,
    gates: timer.UserProofGates,

    fn restore(self: Activation) void {
        self.gates.restore();
        active_pages = null;
        active_frames = null;
        mounted = null;
        self.root[1] = 0;
        flush(self.cr3);
    }
};

pub const Program = struct {
    space: AddressSpace,
    process_id: u32,
    threads: user_threads.Group,
    descriptors: Descriptors = initial_descriptors,
    descriptor_flags: DescriptorFlags = @splat(false),
    files: Files = @splat(null),
    pipes: *Pipes,
    socket_epoch: usize = 0,
    child_epoch_seen: usize = 0,

    pub fn open(frames: *memory.Frames, storage: Storage, path: []const u8) !?Program {
        return openWithArgs(frames, storage, path, &.{}, allocateProcessId());
    }

    fn openWithArgs(frames: *memory.Frames, storage: Storage, path: []const u8, args: []const []const u8, process_id: u32) !?Program {
        const file = try storage.volume.lookup(storage.disk, path) orelse return null;
        if (file.directory or file.size == 0 or file.size > max_disk_program_size) return error.InvalidDiskUserProgram;
        const allocator = frames.allocator();
        const buffer = try allocator.alloc(u8, block.max_read_sectors * 512);
        defer allocator.free(buffer);
        var file_reader: fat.BufferedFileReader = .{
            .file = storage.volume.fileReader(storage.disk, file),
            .buffer = buffer,
        };
        var space = try AddressSpace.init(frames);
        errdefer space.deinit();
        const entry = try elf.loadFrom(allocator, &file_reader, code_address, space.mappings[0..image_pages]);
        const pipes = try allocator.create(Pipes);
        pipes.* = @splat(.{});
        const stack = space.initialStack(args);
        return .{ .space = space, .process_id = process_id, .threads = user_threads.Group.init(entry, stack), .pipes = pipes };
    }

    pub fn step(self: *Program, log: *const fn ([]const u8) void, storage: ?Storage, screen: Display, endpoint: ?ipc.Endpoint) !?usize {
        if (self.socket_epoch != sockets.epoch or self.child_epoch_seen != child_epoch) {
            self.socket_epoch = sockets.epoch;
            self.child_epoch_seen = child_epoch;
            self.threads.wakeDescriptors();
        }
        const index = self.threads.schedule(timer.ticks() * 10) orelse return if (self.threads.live == 0) 0 else null;
        const thread = &self.threads.threads[index];
        const activation = try self.space.activate(log, storage, screen);
        defer activation.restore();
        active_endpoint = endpoint;
        defer active_endpoint = null;
        active_descriptors = &self.descriptors;
        defer active_descriptors = null;
        active_descriptor_flags = &self.descriptor_flags;
        defer active_descriptor_flags = null;
        active_files = &self.files;
        defer active_files = null;
        active_pipes = self.pipes;
        defer active_pipes = null;
        active_threads = &self.threads;
        active_process_id = self.process_id;
        defer active_process_id = 0;
        active_thread_index = index;
        defer active_threads = null;
        wors_active_frame = @intFromPtr(&thread.frame);
        wors_active_fpu = @intFromPtr(&thread.fpu);
        wors_paused_stack = if (thread.paused) wors_active_frame else 0;
        defer {
            wors_active_frame = 0;
            wors_active_fpu = 0;
            wors_paused_stack = 0;
        }
        wors_user_can_yield = 1;
        defer wors_user_can_yield = 0;
        timer.preemptUserWith(&wors_user_suspend);
        defer timer.preemptUserWith(null);
        wors_user_fault_code = 0;
        wors_user_waiting = 0;
        wors_user_thread_exited = 0;
        active_thread_pointer = thread.thread_pointer;
        const result = enter(thread.entry, thread.stack, 0, false);
        thread.thread_pointer = active_thread_pointer;
        active_thread_pointer = 0;
        thread.paused = wors_paused_stack != 0;
        if (thread.paused) return null;
        if (wors_user_thread_exited == 0) return result;
        const stack = thread.owned_stack;
        if (stack.length != 0) {
            self.space.virtual.unmap(stack.address, stack.length) catch {};
        }
        self.threads.exitThread(index);
        return if (self.threads.live == 0) 0 else null;
    }

    pub fn close(self: *Program) void {
        for (self.descriptors) |slot| {
            if (slot) |descriptor| {
                if (descriptorAttachment(descriptor)) |attachment| releaseAttachment(attachment);
                if (descriptor == .directory) releaseDirectory(descriptor.directory);
            }
        }
        for (&children) |*slot| {
            const child = if (slot.*) |*entry| entry else continue;
            if (child.parent != self.process_id) continue;
            if (child.status != null) {
                slot.* = null;
            } else {
                child.parent = 0;
            }
        }
        self.space.heap.allocator.destroy(self.pipes);
        self.space.deinit();
    }
};

const Child = struct {
    parent: u32,
    pid: u32,
    program: ?Program = null,
    request: ?SpawnRequest = null,
    status: ?usize = null,
    auto_reap: bool = false,
    terminate: bool = false,
};

var children: [4]?Child = @splat(null);

fn allocateProcessId() u32 {
    const pid = next_process_id;
    next_process_id += 1;
    return pid;
}

fn finishChild(slot: *?Child, status: usize) void {
    const child = &slot.*.?;
    if (child.request) |request| {
        if (request.inherited) |inherited| releaseAttachment(inherited.attachment);
    }
    if (child.program) |*program| program.close();
    if (child.parent == 0 or child.auto_reap) {
        slot.* = null;
    } else {
        child.request = null;
        child.program = null;
        child.status = status;
    }
    child_epoch +%= 1;
}

pub fn stepChildren(frames: *memory.Frames, log: *const fn ([]const u8) void, storage: ?Storage, screen: Display) !void {
    for (&children) |*slot| {
        const child = if (slot.*) |*entry| entry else continue;
        if (child.terminate) {
            finishChild(slot, 137);
            continue;
        }
        if (child.request) |*request| {
            var args: [max_spawn_arguments][]const u8 = undefined;
            for (request.arguments[0..request.count], 0..) |argument, index| {
                args[index] = request.bytes[argument.offset..][0..argument.length];
            }
            child.program = if (storage) |disk| Program.openWithArgs(frames, disk, request.path[0..request.path_length], args[0..request.count], child.pid) catch null else null;
            if (child.program == null) {
                log("WORS_METAL: child program load failed\r\n");
                finishChild(slot, 127);
                continue;
            }
            if (request.inherited) |inherited| {
                child.program.?.descriptors[inherited.target] = attachmentDescriptor(inherited.attachment);
            }
            child.request = null;
        }
        const program = if (child.program) |*entry| entry else continue;
        const status = (try program.step(log, storage, screen, null)) orelse continue;
        finishChild(slot, status);
    }
}

pub fn verify(frames: *memory.Frames, log: *const fn ([]const u8) void, storage: ?Storage, test_disk: bool, screen: Display) !void {
    try cpu.enableNoExecute();
    const allocator = frames.allocator();
    var space = try AddressSpace.init(frames);
    defer space.deinit();
    const code = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), page_size);
    defer allocator.free(code);
    const activation = try space.activate(log, storage, screen);
    defer activation.restore();

    try verifyProtection(space.mappings, code, activation.cr3);
    const entry = try elf.load(allocator, demo, code_address, space.mappings[0..image_pages]);
    flush(activation.cr3);
    if (enter(entry, stack_top, @intFromPtr(code.ptr), test_disk) != 42) return error.UserElfExitFailed;
}

fn verifyProtection(mappings: *[table_count * entries_per_table]u64, code: []u8, cr3: usize) !void {
    mappings[0] = @intFromPtr(code.ptr) | user_readonly;
    defer mappings[0] = 0;
    flush(cr3);
    // push $42; pop %rdi; xor %eax,%eax; int $0x80; ud2
    @memcpy(code[0..9], &[_]u8{ 0x6a, 42, 0x5f, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(code_address, stack_top, 0, false) != 42) return error.UserProofExitFailed;

    // mov (%rdx),%rax; exit(0); ud2. The physical alias of the same
    // code page is supervisor-only, even though its high alias is readable.
    @memcpy(code[0..11], &[_]u8{ 0x48, 0x8b, 0x02, 0x31, 0xff, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    wors_user_fault_code = 5; // A user read violated a present supervisor mapping.
    if (enter(code_address, stack_top, @intFromPtr(code.ptr), false) != 5) return error.UserProofProtectionFailed;

    wors_user_fault_code = 0x15; // A user instruction fetch violated a present NX page.
    if (enter(stack_base, stack_top, stack_base, false) != 0x15) return error.UserProofExecutableStack;
}
