#pragma once

#include <mlibc/sysdep-signatures.hpp>

namespace mlibc {

struct WorsSysdepTags :
    AnonAllocate, AnonFree, ClockGet, Clone, Close, Dup, Dup2, Exit, FutexWait, FutexWake,
    GetTid, Isatty, LibcLog, LibcPanic, Open, Openat, Pipe, Poll, Ppoll, Pread,
    PrepareStack, Read, Seek, Stat, TcbSet, ThreadExit, VmMap, VmProtect,
    VmUnmap, Write {};

template<typename Tag>
using Sysdeps = SysdepOf<WorsSysdepTags, Tag>;

struct SysdepTraits {
    static constexpr bool usesRtNetlink = false;
};

} // namespace mlibc
