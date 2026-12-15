const std = @import("std");
const io = @import("io.zig");

const data = 0x60;
const status = 0x64;
const output_full = 1 << 0;
const input_full = 1 << 1;
const auxiliary_data = 1 << 5;
const receive_error = (1 << 6) | (1 << 7);

fn write(port: u16, byte: u8) !void {
    for (0..100_000) |_| {
        if (io.readPort(status) & input_full == 0) {
            io.writePort(port, byte);
            return;
        }
        std.atomic.spinLoopHint();
    }
    return error.Ps2WriteTimeout;
}

fn read(auxiliary: bool) !u8 {
    for (0..100_000) |_| {
        const flags = io.readPort(status);
        if (flags & output_full != 0) {
            const byte = io.readPort(data);
            if (flags & receive_error == 0 and (flags & auxiliary_data != 0) == auxiliary) return byte;
        }
        std.atomic.spinLoopHint();
    }
    return error.Ps2ReadTimeout;
}

fn deviceCommand(byte: u8, auxiliary: bool) !void {
    for (0..3) |_| {
        if (auxiliary) try write(status, 0xd4);
        try write(data, byte);
        switch (try read(auxiliary)) {
            0xfa => return,
            0xfe => continue,
            else => return error.Ps2UnexpectedReply,
        }
    }
    return error.Ps2ResendLimit;
}

fn startPointer() !void {
    try write(status, 0xa8);
    try deviceCommand(0xf6, true); // Defaults, including three-byte packets.
    try deviceCommand(0xf4, true); // Enable reporting.
}

pub fn start() !bool {
    // Take over the QEMU i8042 without depending on OVMF's keyboard settings.
    try write(status, 0xad); // Disable the keyboard port.
    try write(status, 0xa7); // Disable the auxiliary port.
    for (0..32) |_| {
        if (io.readPort(status) & output_full == 0) break;
        _ = io.readPort(data);
    }
    try write(status, 0x20); // Read the controller configuration byte.
    const config = try read(false);
    try write(status, 0x60); // Write it with IRQs and translation disabled.
    try write(data, config & ~@as(u8, 0x43));
    try write(status, 0xae); // Enable the keyboard port.

    try deviceCommand(0xf5, false); // Stop scanning while changing scan sets.
    try deviceCommand(0xf0, false);
    try deviceCommand(0x02, false); // Use raw scan code set 2.
    const pointer = if (startPointer()) |_| true else |_| available: {
        try write(status, 0xa7);
        break :available false;
    };
    try deviceCommand(0xf4, false); // Resume scanning.
    return pointer;
}

pub const Record = struct {
    byte: u8,
    auxiliary: bool,
    bad: bool,
};

pub fn poll() ?Record {
    const flags = io.readPort(status);
    if (flags & output_full == 0) return null;
    return .{
        .byte = io.readPort(data),
        .auxiliary = flags & auxiliary_data != 0,
        .bad = flags & receive_error != 0,
    };
}

pub const PointerEvent = struct {
    x: i16,
    y: i16,
    buttons: u3,
};

pub const Pointer = struct {
    header: u8 = 0,
    x: u8 = 0,
    length: u2 = 0,

    fn delta(byte: u8, negative: bool) i16 {
        return @as(i16, byte) - (if (negative) @as(i16, 256) else 0);
    }

    pub fn accept(self: *Pointer, record: Record) ?PointerEvent {
        if (record.bad) {
            self.length = 0;
            return null;
        }
        switch (self.length) {
            0 => if (record.byte & 0x08 != 0) {
                self.header = record.byte;
                self.length = 1;
            },
            1 => {
                self.x = record.byte;
                self.length = 2;
            },
            else => {
                self.length = 0;
                return .{
                    .x = if (self.header & 0x40 == 0) delta(self.x, self.header & 0x10 != 0) else 0,
                    .y = if (self.header & 0x80 == 0) -delta(record.byte, self.header & 0x20 != 0) else 0,
                    .buttons = @truncate(self.header),
                };
            },
        }
        return null;
    }
};

pub const SpaceKey = struct {
    extended: bool = false,
    released: bool = false,
    pause_bytes: u3 = 0,
    down: bool = false,

    /// Returns a state change, skipping repeat events and unrelated keys.
    pub fn accept(self: *SpaceKey, record: Record) ?bool {
        if (record.bad) {
            self.extended = false;
            self.released = false;
            self.pause_bytes = 0;
            return null;
        }
        if (self.pause_bytes > 0) {
            self.pause_bytes -= 1;
            return null;
        }
        switch (record.byte) {
            0xe0 => self.extended = true,
            0xe1 => {
                self.pause_bytes = 7;
                self.extended = false;
                self.released = false;
            },
            0xf0 => self.released = true,
            else => {
                const is_space = !self.extended and record.byte == 0x29;
                const pressed = !self.released;
                self.extended = false;
                self.released = false;
                if (is_space and pressed != self.down) {
                    self.down = pressed;
                    return pressed;
                }
            },
        }
        return null;
    }
};
