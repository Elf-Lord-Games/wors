pub const saved_words = 20;
const max_threads = 16;

pub const Wait = struct {
    address: ?usize, // Null waits for a descriptor change.
    deadline_ms: ?u64,
};

pub const StackRange = extern struct {
    address: usize,
    length: usize,
};

pub const Thread = struct {
    entry: usize = 0,
    stack: usize = 0,
    owned_stack: StackRange = .{ .address = 0, .length = 0 },
    frame: [saved_words]usize align(16) = undefined,
    fpu: [512]u8 align(16) = undefined,
    paused: bool = false,
    suspended: bool = false,
    thread_pointer: usize = 0,
    wait: ?Wait = null,

    fn resumeFromWait(self: *Thread, result: isize) void {
        self.wait = null;
        self.frame[0] = @bitCast(result); // Saved user RAX.
    }
};

pub const Group = struct {
    threads: [max_threads]Thread = @splat(.{}),
    next: usize = 0,
    live: usize = 1,

    pub fn init(entry: usize, stack: usize) Group {
        var self: Group = .{};
        self.threads[0] = .{ .entry = entry, .stack = stack };
        return self;
    }

    pub fn create(self: *Group, entry: usize, stack: usize, thread_pointer: usize, owned_stack: StackRange) !usize {
        for (&self.threads, 0..) |*thread, index| {
            if (thread.entry != 0) continue;
            thread.* = .{ .entry = entry, .stack = stack, .thread_pointer = thread_pointer, .owned_stack = owned_stack };
            self.live += 1;
            return index + 1;
        }
        return error.ThreadLimit;
    }

    pub fn schedule(self: *Group, now_ms: u64) ?usize {
        for (0..self.threads.len) |offset| {
            const index = (self.next + offset) % self.threads.len;
            const thread = &self.threads[index];
            if (thread.entry == 0 or thread.suspended) continue;
            if (thread.wait) |wait| {
                if (now_ms < (wait.deadline_ms orelse continue)) continue;
                thread.resumeFromWait(if (wait.address != null) -110 else 0);
            }
            self.next = (index + 1) % self.threads.len;
            return index;
        }
        return null;
    }

    pub fn wake(self: *Group, address: usize, all: bool) void {
        for (&self.threads) |*thread| {
            const wait = thread.wait orelse continue;
            if (wait.address != address) continue;
            thread.resumeFromWait(0);
            if (!all) break;
        }
    }

    pub fn wakeDescriptors(self: *Group) void {
        for (&self.threads) |*thread| {
            const wait = thread.wait orelse continue;
            if (wait.address == null) thread.resumeFromWait(-115); // Retry I/O.
        }
    }

    pub fn exitThread(self: *Group, index: usize) void {
        self.threads[index] = .{};
        self.live -= 1;
    }
};
