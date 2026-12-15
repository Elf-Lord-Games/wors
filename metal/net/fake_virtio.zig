//! A fake legacy virtio-net card for the driver's tests: PCI configuration
//! space with one device in slot 3, its port header, and the device's side of
//! the two split queues, worked on the test's own memory.
const std = @import("std");
const virtio = @import("virtio.zig");

pub const mac = [6]u8{ 0x52, 0x54, 0x00, 0x12, 0x34, 0x56 };
const base_port: u16 = 0xc000;
const slot_number = 3;

pub const State = struct {
    present: bool = true,
    queue_size: u16 = 256,
    config_select: u32 = 0,
    command: u16 = 0,
    status: u8 = 0,
    guest_features: u32 = 0,
    selected: u16 = 0,
    pages: [2]u32 = .{ 0, 0 },
    /// Available-ring entries the device has taken, per queue.
    seen: [2]u16 = .{ 0, 0 },
    used_next: [2]u16 = .{ 0, 0 },
    /// Leave sent frames in flight until completeTransmit().
    hold_transmit: bool = false,
    sent_count: usize = 0,
    last_sent: [virtio.page_size]u8 = undefined,
    last_length: usize = 0,
};
pub var state: State = .{};

pub fn reset(queue_size: u16) void {
    state = .{ .queue_size = queue_size };
}

fn ring(queue: usize) [*]u8 {
    return @ptrFromInt(@as(usize, state.pages[queue]) * virtio.page_size);
}

fn layout() virtio.Layout {
    return .of(state.queue_size);
}

fn read16At(address: [*]u8) u16 {
    return std.mem.readInt(u16, address[0..2], .little);
}

fn availableIndex(queue: usize) u16 {
    return read16At(ring(queue) + layout().available + 2);
}

fn availableEntry(queue: usize, position: u16) u16 {
    return read16At(ring(queue) + layout().available + 4 + 2 * @as(usize, position % state.queue_size));
}

fn descriptor(queue: usize, index: u16) virtio.Descriptor {
    const table: [*]const virtio.Descriptor = @ptrCast(@alignCast(ring(queue)));
    return table[index];
}

fn pushUsed(queue: usize, id: u16, length: u32) void {
    const used = layout().used;
    const entry: *virtio.Used = @ptrCast(@alignCast(ring(queue) + used + 4 + 8 * @as(usize, state.used_next[queue] % state.queue_size)));
    entry.* = .{ .id = id, .length = length };
    state.used_next[queue] +%= 1;
    std.mem.writeInt(u16, (ring(queue) + used + 2)[0..2], state.used_next[queue], .little);
}

/// Receive buffers the driver has offered and the device hasn't filled.
pub fn receiveBuffers() usize {
    return availableIndex(0) -% state.seen[0];
}

/// A frame arrives from the wire. False when the driver left no buffer.
pub fn inject(frame: []const u8) bool {
    if (receiveBuffers() == 0) return false;
    const head = availableEntry(0, state.seen[0]);
    state.seen[0] +%= 1;
    const header = descriptor(0, head);
    const data = descriptor(0, header.next_index);
    std.debug.assert(header.flags & virtio.next != 0 and data.flags & virtio.device_writes != 0);
    std.debug.assert(frame.len <= data.length);
    @memset(@as([*]u8, @ptrFromInt(header.address))[0..header.length], 0);
    @memcpy(@as([*]u8, @ptrFromInt(data.address))[0..frame.len], frame);
    pushUsed(0, head, @intCast(header.length + frame.len));
    return true;
}

/// The device sends every frame the driver queued.
pub fn completeTransmit() void {
    while (state.seen[1] != availableIndex(1)) {
        const head = availableEntry(1, state.seen[1]);
        state.seen[1] +%= 1;
        const header = descriptor(1, head);
        const data = descriptor(1, header.next_index);
        std.debug.assert(header.length == 10);
        @memcpy(state.last_sent[0..data.length], @as([*]const u8, @ptrFromInt(data.address))[0..data.length]);
        state.last_length = data.length;
        state.sent_count += 1;
        pushUsed(1, head, 0);
    }
}

pub fn lastSent() []const u8 {
    return state.last_sent[0..state.last_length];
}

/// Port I/O as virtio.zig expects it from the kernel.
pub const Io = struct {
    pub fn pause() void {}

    pub fn readPort(port: u16) u8 {
        const offset = port -% base_port;
        if (offset == virtio.device_status) return state.status;
        if (offset >= virtio.device_config and offset < virtio.device_config + 6) return mac[offset - virtio.device_config];
        return 0;
    }

    pub fn writePort(port: u16, value: u8) void {
        if (port -% base_port == virtio.device_status) state.status = value;
    }

    pub fn read16(port: u16) u16 {
        if (port == 0xcfc) return state.command;
        if (port -% base_port == virtio.queue_size) return state.queue_size;
        return 0;
    }

    pub fn write16(port: u16, value: u16) void {
        if (port == 0xcfc) {
            state.command = value;
            return;
        }
        switch (port -% base_port) {
            virtio.queue_select => state.selected = value,
            virtio.queue_notify => if (value == 1 and !state.hold_transmit) completeTransmit(),
            else => {},
        }
    }

    pub fn read32(port: u16) u32 {
        if (port == 0xcfc) {
            const select = state.config_select;
            if (!state.present or (select >> 11) & 31 != slot_number or (select >> 8) & 7 != 0) return 0xffff_ffff;
            return switch (select & 0xfc) {
                0 => 0x1000_1af4,
                0x10 => @as(u32, base_port) | 1,
                else => 0,
            };
        }
        if (port -% base_port == virtio.host_features) return (1 << 5) | (1 << 16);
        return 0;
    }

    pub fn write32(port: u16, value: u32) void {
        if (port == 0xcf8) {
            state.config_select = value;
            return;
        }
        switch (port -% base_port) {
            virtio.guest_features => state.guest_features = value,
            virtio.queue_address => state.pages[state.selected] = value,
            else => {},
        }
    }
};
