#pragma once

#include <mlibc/sysdep-signatures.hpp>

namespace mlibc {

struct WorsSysdepTags :
    AnonAllocate, AnonFree, ClockGet, Clone, Close, Exit, FutexWait, FutexWake,
    GetTid, Isatty, LibcLog, LibcPanic, Open, Openat, Pread, PrepareStack,
    Read, Seek, Stat, TcbSet, ThreadExit, VmMap, VmProtect, VmUnmap, Write {};

template<typename Tag>
using Sysdeps = SysdepOf<WorsSysdepTags, Tag>;

struct SysdepTraits {
    static constexpr bool usesRtNetlink = false;
};

} // namespace mlibc
