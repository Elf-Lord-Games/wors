ARM7TDMI (ARMv4T) instruction interpreter from [gba.js](https://github.com/endrift/gbajs),
commit `0cf0ac7d624eaae032e19ba2f154e0ae1ce73796`.

Only `core.js`, `arm.js`, and `thumb.js` are used. WOrS supplies its own sparse
address space, Linux ELF loader, and Linux syscall layer; no GBA peripherals
or ROMs are included. Local changes add ES module exports/imports and remove
the constructor's dependency on `Object.prototype.inherit`. Two unused implicit
global assignments in address calculations were removed for strict-mode compatibility.

The upstream BSD license is in [COPYING](COPYING).
