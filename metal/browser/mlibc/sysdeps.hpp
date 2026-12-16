#pragma once

#include <mlibc/sysdep-signatures.hpp>

namespace mlibc {

struct WorsSysdepTags :
    AnonAllocate, AnonFree, ClockGet, Close, Exit, FutexWait, FutexWake,
    Isatty, LibcLog, LibcPanic, Open, Openat, Pread, Read, Seek, Stat, TcbSet,
    VmMap, VmProtect, VmUnmap, Write {};

template<typename Tag>
using Sysdeps = SysdepOf<WorsSysdepTags, Tag>;

struct SysdepTraits {
    static constexpr bool usesRtNetlink = false;
};

} // namespace mlibc
