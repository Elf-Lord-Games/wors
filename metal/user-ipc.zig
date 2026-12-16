const std = @import("std");

pub const max_message_size = 256;
const queue_capacity = 4;

pub const Side = enum(u1) {
    foreground,
    worker,

    fn peer(self: Side) Side {
        return if (self == .foreground) .worker else .foreground;
    }
};

const Queue = struct {
    buffers: [queue_capacity][max_message_size]u8 = undefined,
    lengths: [queue_capacity]usize = undefined,
    head: usize = 0,
    count: usize = 0,
};

pub const Channel = struct {
    online: [2]bool,
    inboxes: [2]Queue = @splat(.{}),

    pub fn send(self: *Channel, sender: Side, bytes: []const u8) !void {
        if (bytes.len == 0 or bytes.len > max_message_size) return error.InvalidSize;
        const peer = @intFromEnum(sender.peer());
        if (!self.online[peer]) return error.PeerClosed;
        const queue = &self.inboxes[peer];
        if (queue.count == queue_capacity) return error.WouldBlock;
        const index = (queue.head + queue.count) % queue_capacity;
        @memcpy(queue.buffers[index][0..bytes.len], bytes);
        queue.lengths[index] = bytes.len;
        queue.count += 1;
    }

    pub fn peek(self: *const Channel, receiver: Side) !?[]const u8 {
        const queue = &self.inboxes[@intFromEnum(receiver)];
        if (queue.count != 0) return queue.buffers[queue.head][0..queue.lengths[queue.head]];
        if (self.online[@intFromEnum(receiver.peer())]) return error.WouldBlock;
        return null;
    }

    /// Remove the message returned by peek after it has been copied.
    pub fn consume(self: *Channel, receiver: Side) void {
        const queue = &self.inboxes[@intFromEnum(receiver)];
        std.debug.assert(queue.count != 0);
        queue.head = (queue.head + 1) % queue_capacity;
        queue.count -= 1;
    }

    pub fn close(self: *Channel, side: Side) void {
        const index = @intFromEnum(side);
        self.online[index] = false;
        self.inboxes[index].count = 0;
    }
};

pub const Endpoint = struct {
    channel: *Channel,
    side: Side,
};

test "messages keep their order and drain after the sender exits" {
    var channel: Channel = .{ .online = .{ true, true } };
    try std.testing.expectError(error.WouldBlock, channel.peek(.worker));
    try channel.send(.foreground, "one");
    try channel.send(.foreground, "two");
    try channel.send(.foreground, "three");
    try channel.send(.foreground, "four");
    try std.testing.expectError(error.WouldBlock, channel.send(.foreground, "five"));
    try std.testing.expectEqualStrings("one", (try channel.peek(.worker)).?);
    channel.consume(.worker);
    try channel.send(.foreground, "five");
    channel.close(.foreground);
    try std.testing.expectError(error.PeerClosed, channel.send(.worker, "no receiver"));
    for ([_][]const u8{ "two", "three", "four", "five" }) |expected| {
        try std.testing.expectEqualStrings(expected, (try channel.peek(.worker)).?);
        channel.consume(.worker);
    }
    try std.testing.expectEqual(null, try channel.peek(.worker));
}
