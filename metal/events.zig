const std = @import("std");

pub const PointerMotion = struct {
    x: i16,
    y: i16,
    buttons: u3,
};

pub const Event = union(enum) {
    timer: u64,
    space: bool,
    pointer: PointerMotion,
    frame: []const u8,
};

/// The kernel loop owns this ring. Interrupt handlers publish device status
/// separately, and the loop turns it into events before entering JavaScript.
pub const Queue = struct {
    const capacity = 32;
    entries: [capacity]Event = undefined,
    head: usize = 0,
    count: usize = 0,

    pub fn push(self: *Queue, event: Event) error{EventQueueFull}!void {
        if (self.count == capacity) return error.EventQueueFull;
        self.entries[(self.head + self.count) % capacity] = event;
        self.count += 1;
    }

    pub fn pop(self: *Queue) ?Event {
        if (self.count == 0) return null;
        const event = self.entries[self.head];
        self.head = (self.head + 1) % capacity;
        self.count -= 1;
        return event;
    }
};

test "kernel events retain FIFO order across wrap and queue-full leaves them intact" {
    var queue: Queue = .{};
    for (0..Queue.capacity) |tick| try queue.push(.{ .timer = tick });
    try std.testing.expectError(error.EventQueueFull, queue.push(.{ .space = true }));
    try std.testing.expectEqual(@as(u64, 0), queue.pop().?.timer);
    try queue.push(.{ .space = false });
    for (1..Queue.capacity) |tick| try std.testing.expectEqual(@as(u64, tick), queue.pop().?.timer);
    try std.testing.expectEqual(false, queue.pop().?.space);
    try std.testing.expect(queue.pop() == null);
}
