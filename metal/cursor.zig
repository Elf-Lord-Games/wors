const std = @import("std");
const PointerMotion = @import("events.zig").PointerMotion;

pub const Surface = struct {
    pixels: [*]volatile u32,
    width: usize,
    height: usize,
    stride: usize,
};

const sprite = [_][7]u8{
    "  ###  ".*,
    "  #.#  ".*,
    "###.###".*,
    "#.....#".*,
    "###.###".*,
    "  #.#  ".*,
    "  ###  ".*,
};

pub const Cursor = struct {
    const SavedPixel = struct { index: usize, value: u32 };

    x: usize,
    y: usize,
    pressed: bool = false,
    saved: [sprite.len * sprite[0].len]SavedPixel = undefined,
    count: usize = 0,

    pub fn centered(surface: Surface) Cursor {
        return .{ .x = surface.width / 2, .y = surface.height / 2 };
    }

    pub fn erase(self: *Cursor, surface: Surface) void {
        for (self.saved[0..self.count]) |pixel| surface.pixels[pixel.index] = pixel.value;
        self.count = 0;
    }

    pub fn draw(self: *Cursor, surface: Surface) void {
        self.erase(surface);
        const width: i64 = @intCast(surface.width);
        const height: i64 = @intCast(surface.height);
        for (sprite, 0..) |row, row_index| {
            const y = @as(i64, @intCast(self.y + row_index)) - 3;
            if (y < 0 or y >= height) continue;
            for (row, 0..) |point, column| {
                if (point == ' ') continue;
                const x = @as(i64, @intCast(self.x + column)) - 3;
                if (x < 0 or x >= width) continue;
                const index = @as(usize, @intCast(y)) * surface.stride + @as(usize, @intCast(x));
                self.saved[self.count] = .{ .index = index, .value = surface.pixels[index] };
                self.count += 1;
                surface.pixels[index] = if (point == '#') 0 else if (self.pressed) 0x0080_8080 else 0x00ff_ffff;
            }
        }
    }

    fn adjust(position: usize, displacement: i16, extent: usize) usize {
        const next = @as(i64, @intCast(position)) + displacement;
        return @min(@as(usize, @intCast(@max(next, 0))), extent - 1);
    }

    pub fn move(self: *Cursor, surface: Surface, motion: PointerMotion) void {
        self.x = adjust(self.x, motion.x, surface.width);
        self.y = adjust(self.y, motion.y, surface.height);
        self.pressed = motion.buttons & 1 != 0;
        self.draw(surface);
    }
};

test "cursor movement restores the old pixels and clips at framebuffer edges" {
    var pixels: [10 * 8]u32 = @splat(0x001a_2b3c);
    const surface: Surface = .{ .pixels = &pixels, .width = 8, .height = 8, .stride = 10 };
    var cursor = Cursor.centered(surface);
    cursor.draw(surface);
    try std.testing.expectEqual(@as(u32, 0x00ff_ffff), pixels[44]);
    cursor.move(surface, .{ .x = -50, .y = 50, .buttons = 1 });
    try std.testing.expectEqual(@as(u32, 0x001a_2b3c), pixels[44]);
    try std.testing.expectEqual(@as(u32, 0x0080_8080), pixels[70]);
    cursor.erase(surface);
    for (pixels) |pixel| try std.testing.expectEqual(@as(u32, 0x001a_2b3c), pixel);
}
