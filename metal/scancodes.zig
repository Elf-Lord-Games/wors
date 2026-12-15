const std = @import("std");

pub const Key = struct {
    /// Raw scan code set 2, with bit 8 set for an E0-prefixed key.
    code: u9,
    pressed: bool,
    repeat: bool,

    pub fn isSpaceTransition(self: Key) bool {
        return self.code == 0x29 and !self.repeat;
    }
};

pub const Keyboard = struct {
    extended: bool = false,
    released: bool = false,
    pause_bytes: u3 = 0,
    held: std.StaticBitSet(512) = .empty,

    pub fn accept(self: *Keyboard, byte: u8, bad: bool) ?Key {
        if (bad) {
            self.extended = false;
            self.released = false;
            self.pause_bytes = 0;
            return null;
        }
        if (self.pause_bytes != 0) {
            self.pause_bytes -= 1;
            return null;
        }
        switch (byte) {
            0xe0 => {
                self.extended = true;
                return null;
            },
            0xe1 => {
                self.pause_bytes = 7;
                self.extended = false;
                self.released = false;
                return null;
            },
            0xf0 => {
                self.released = true;
                return null;
            },
            else => {},
        }

        const extended = self.extended;
        const pressed = !self.released;
        self.extended = false;
        self.released = false;
        // Print Screen carries synthetic shift bytes around its real scan code.
        if (extended and byte == 0x12) return null;

        const code = @as(u9, byte) | if (extended) @as(u9, 0x100) else 0;
        const was_held = self.held.isSet(code);
        if (!pressed and !was_held) return null;
        self.held.setValue(code, pressed);
        return .{ .code = code, .pressed = pressed, .repeat = pressed and was_held };
    }
};

test "scan set 2 reports normal, extended, repeat and release events" {
    var keyboard: Keyboard = .{};
    try std.testing.expectEqual(Key{ .code = 0x1c, .pressed = true, .repeat = false }, keyboard.accept(0x1c, false).?);
    try std.testing.expectEqual(Key{ .code = 0x1c, .pressed = true, .repeat = true }, keyboard.accept(0x1c, false).?);
    try std.testing.expect(keyboard.accept(0xf0, false) == null);
    try std.testing.expectEqual(Key{ .code = 0x1c, .pressed = false, .repeat = false }, keyboard.accept(0x1c, false).?);
    try std.testing.expect(keyboard.accept(0xe0, false) == null);
    try std.testing.expectEqual(Key{ .code = 0x16b, .pressed = true, .repeat = false }, keyboard.accept(0x6b, false).?);
    try std.testing.expect(keyboard.accept(0xe0, false) == null);
    try std.testing.expect(keyboard.accept(0xf0, false) == null);
    try std.testing.expectEqual(Key{ .code = 0x16b, .pressed = false, .repeat = false }, keyboard.accept(0x6b, false).?);
}
