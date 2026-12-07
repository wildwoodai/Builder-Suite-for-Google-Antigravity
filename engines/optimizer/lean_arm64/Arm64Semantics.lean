/-
  Arm64Semantics.lean — Self-contained Lean 4 Armv8-A (AArch64) Machine-Code
  Decoder, Operational Semantics, and Observational Equivalence Specification
  for Builder Suite's Lean 4 Assembly Optimization Gate (`lean_asm_gate.py`).

  Zero external dependencies (compiles directly with standard Lean 4).
  Zero `sorry`, zero custom `axiom`, zero `native_decide`, zero `unsafe`.
-/

namespace Arm64

-- ============================================================================
-- 1. Bit-level Helpers (IEEE 802.3 CRC-32 & GF(2) Carry-Less Multiply PMULL)
-- ============================================================================

/-- Reflected IEEE 802.3 CRC-32 polynomial (x^32 implied): 0xEDB88320. -/
def crc32Poly : BitVec 32 := 0xEDB88320#32

/-- One bit-step of reflected CRC-32 reduction. -/
def crc32BitStep (acc : BitVec 32) (bit : Bool) : BitVec 32 :=
  let lsb := acc.getLsbD 0 != bit
  let shifted := acc >>> 1
  if lsb then shifted ^^^ crc32Poly else shifted

/-- N-bit hardware CRC-32 step processing bits 0..(n-1) LSB-first. -/
def crc32Bits : (n : Nat) → BitVec 32 → BitVec 64 → Nat → BitVec 32
  | 0, acc, _, _ => acc
  | n + 1, acc, data, idx =>
      crc32Bits n (crc32BitStep acc (data.getLsbD idx)) data (idx + 1)

def crc32B (acc : BitVec 32) (data : BitVec 8) : BitVec 32 :=
  crc32Bits 8 acc (data.zeroExtend 64) 0

def crc32H (acc : BitVec 32) (data : BitVec 16) : BitVec 32 :=
  crc32Bits 16 acc (data.zeroExtend 64) 0

def crc32W (acc : BitVec 32) (data : BitVec 32) : BitVec 32 :=
  crc32Bits 32 acc (data.zeroExtend 64) 0

def crc32X (acc : BitVec 32) (data : BitVec 64) : BitVec 32 :=
  crc32Bits 64 acc data 0

/-- Arm64 `PMULL Vd.1Q, Vn.1D, Vm.1D`: 64x64 -> 128-bit GF(2) carry-less multiply. -/
def pmullLoop : (n : Nat) → BitVec 64 → BitVec 64 → Nat → BitVec 128 → BitVec 128
  | 0, _, _, _, acc => acc
  | n + 1, a, b, idx, acc =>
      let term : BitVec 128 :=
        if a.getLsbD idx then (b.zeroExtend 128) <<< idx else 0#128
      pmullLoop n a b (idx + 1) (acc ^^^ term)

def pmull64 (a b : BitVec 64) : BitVec 128 :=
  pmullLoop 64 a b 0 0#128

/-- Extract unsigned bitfield `word[hi:lo]` as `Nat`. -/
def bits (w : BitVec 32) (hi lo : Nat) : Nat :=
  ((w >>> lo) &&& ((1#32 <<< (hi - lo + 1)) - 1#32)).toNat

/-- Sign-extend an `n`-bit value (stored in `Nat`) to `Int`. -/
def signExtendNat (val n : Nat) : Int :=
  if val >= (1 <<< (n - 1)) then
    (val : Int) - ((1 <<< n : Nat) : Int)
  else
    (val : Int)

/-- Rotate a `width`-bit bitmask right by `rot` bits (for Arm64 `DecodeBitMasks`). -/
def rorNat (val width rot : Nat) : Nat :=
  if width == 0 then 0
  else
    let r := rot % width
    let mask := (1 <<< width) - 1
    let v := val &&& mask
    ((v >>> r) ||| ((v <<< (width - r)) &&& mask)) &&& mask

/-- Replicate an `esize`-bit pattern across `totalWidth` bits. -/
def replicatePattern (pat esize totalWidth : Nat) : Nat :=
  let rec go (fuel shift acc : Nat) : Nat :=
    match fuel with
    | 0 => acc
    | f + 1 =>
        if shift >= totalWidth then acc
        else go f (shift + esize) (acc ||| (pat <<< shift))
  go 64 0 0

/-- Official Armv8-A `DecodeBitMasks` for logical immediate instructions. -/
def decodeBitMask (is64 : Bool) (nBit immr imms : Nat) : Option (BitVec 64) :=
  let lenOpt : Option Nat :=
    if nBit == 1 then some 6
    else if (imms &&& 0x20) == 0 then some 5
    else if (imms &&& 0x10) == 0 then some 4
    else if (imms &&& 0x08) == 0 then some 3
    else if (imms &&& 0x04) == 0 then some 2
    else if (imms &&& 0x02) == 0 then some 1
    else none
  match lenOpt with
  | none => none
  | some len =>
      if !is64 && len >= 6 then none
      else
        let esize := 1 <<< len
        let levels := esize - 1
        let s := imms &&& levels
        let r := immr &&& levels
        if s == levels then none
        else
          let ones := (1 <<< (s + 1)) - 1
          let rot := rorNat ones esize r
          let totalW := if is64 then 64 else 32
          let rep := replicatePattern rot esize totalW
          some (BitVec.ofNat 64 rep)

-- ============================================================================
-- 2. Architectural Machine State (AAPCS64)
-- ============================================================================

structure State where
  regs   : Fin 31 → BitVec 64
  vregs  : Fin 32 → BitVec 128
  sp     : BitVec 64
  pc     : Nat            -- instruction word index (byte address = pc * 4)
  flagN  : Bool
  flagZ  : Bool
  flagC  : Bool
  flagV  : Bool
  mem    : BitVec 64 → BitVec 8
  halted : Bool

namespace State

/-- Read general-purpose register `r` (31 = XZR -> 0). -/
def getX (s : State) (r : Nat) : BitVec 64 :=
  if h : r < 31 then s.regs ⟨r, h⟩ else 0#64

/-- Read 32-bit W register (low 32 bits of X register; 31 = WZR -> 0). -/
def getW (s : State) (r : Nat) : BitVec 32 :=
  (s.getX r).truncate 32

/-- Read register where 31 means SP (used by ADD/SUB imm and base addresses). -/
def getXSp (s : State) (r : Nat) : BitVec 64 :=
  if h : r < 31 then s.regs ⟨r, h⟩ else s.sp

/-- Write 64-bit X register (writing 31 = XZR is a no-op). -/
def setX (s : State) (r : Nat) (v : BitVec 64) : State :=
  if h : r < 31 then
    { s with regs := fun i => if i = ⟨r, h⟩ then v else s.regs i }
  else s

/-- Write 32-bit W register (zero-extends to 64 bits per Arm64 ISA; 31 = WZR is no-op). -/
def setW (s : State) (r : Nat) (v : BitVec 32) : State :=
  s.setX r (v.zeroExtend 64)

/-- Write register where 31 means SP. -/
def setXSp (s : State) (r : Nat) (v : BitVec 64) : State :=
  if h : r < 31 then
    { s with regs := fun i => if i = ⟨r, h⟩ then v else s.regs i }
  else { s with sp := v }

/-- Read 128-bit SIMD/FP V register. -/
def getV (s : State) (r : Nat) : BitVec 128 :=
  if h : r < 32 then s.vregs ⟨r, h⟩ else 0#128

/-- Write 128-bit SIMD/FP V register. -/
def setV (s : State) (r : Nat) (v : BitVec 128) : State :=
  if h : r < 32 then
    { s with vregs := fun i => if i = ⟨r, h⟩ then v else s.vregs i }
  else s

def nextPc (s : State) : State :=
  { s with pc := s.pc + 1 }

def branchRel (s : State) (wordDelta : Int) : Option State :=
  let target : Int := (s.pc : Int) + wordDelta
  if target < 0 then none
  else some { s with pc := target.toNat }

def readMemBytes (s : State) (addr : BitVec 64) : (n : Nat) → BitVec (n * 8)
  | 0 => 0#0
  | n + 1 =>
      let b : BitVec 8 := s.mem addr
      let rest : BitVec (n * 8) := s.readMemBytes (addr + 1#64) n
      let lo : BitVec ((n + 1) * 8) := b.zeroExtend ((n + 1) * 8)
      let hi : BitVec ((n + 1) * 8) := (rest.zeroExtend ((n + 1) * 8)) <<< 8
      lo ||| hi

def writeMemByte (s : State) (addr : BitVec 64) (val : BitVec 8) : State :=
  { s with mem := fun a => if a = addr then val else s.mem a }

def writeMemBytes (s : State) (addr : BitVec 64) : (n : Nat) → BitVec (n * 8) → State
  | 0, _ => s
  | n + 1, val =>
      let s1 := s.writeMemByte addr (val.truncate 8)
      s1.writeMemBytes (addr + 1#64) n ((val >>> 8).truncate (n * 8))

end State

-- ============================================================================
-- 3. Decoded Arm64 Instruction AST
-- ============================================================================

inductive ShiftType where
  | lsl | lsr | asr | ror
  deriving DecidableEq, Repr

inductive Cond where
  | eq | ne | cs | cc | mi | pl | vs | vc | hi | ls | ge | lt | gt | le | al | nv
  deriving DecidableEq, Repr

def decodeCond (c : Nat) : Cond :=
  match c with
  | 0  => .eq | 1  => .ne | 2  => .cs | 3  => .cc
  | 4  => .mi | 5  => .pl | 6  => .vs | 7  => .vc
  | 8  => .hi | 9  => .ls | 10 => .ge | 11 => .lt
  | 12 => .gt | 13 => .le | 14 => .al | _  => .nv

def evalCond (s : State) (c : Cond) : Bool :=
  match c with
  | .eq => s.flagZ
  | .ne => !s.flagZ
  | .cs => s.flagC
  | .cc => !s.flagC
  | .mi => s.flagN
  | .pl => !s.flagN
  | .vs => s.flagV
  | .vc => !s.flagV
  | .hi => s.flagC && !s.flagZ
  | .ls => !s.flagC || s.flagZ
  | .ge => s.flagN == s.flagV
  | .lt => s.flagN != s.flagV
  | .gt => !s.flagZ && (s.flagN == s.flagV)
  | .le => s.flagZ || (s.flagN != s.flagV)
  | .al => true
  | .nv => true

inductive LogOp where
  | and | orr | eor | ands
  deriving DecidableEq, Repr

inductive CrcSize where
  | b | h | w | x
  deriving DecidableEq, Repr

inductive Inst where
  | addSubImm (is64 isSub setFlags : Bool) (rd rn : Nat) (imm : BitVec 64)
  | addSubReg (is64 isSub setFlags : Bool) (rd rn rm : Nat) (sh : ShiftType) (amt : Nat)
  | movWide   (is64 : Bool) (opc : Nat) (rd : Nat) (imm16 : BitVec 16) (hw : Nat)
  | logImm    (is64 : Bool) (op : LogOp) (rd rn : Nat) (imm : BitVec 64)
  | logReg    (is64 : Bool) (op : LogOp) (invert : Bool) (rd rn rm : Nat) (sh : ShiftType) (amt : Nat)
  | ubfm      (is64 : Bool) (rd rn immr imms : Nat)
  | csel      (is64 : Bool) (op : Nat) (rd rn rm : Nat) (cond : Cond)
  | mulAdd    (is64 isSub : Bool) (rd rn rm ra : Nat)
  | crc32     (sz : CrcSize) (rd rn rm : Nat)
  | fmovDFromX (rd rn : Nat)
  | fmovXFromD (rd rn : Nat)
  | pmull1Q   (rd rn rm : Nat)
  | bRel      (delta : Int)
  | bCond     (cond : Cond) (delta : Int)
  | cbz       (is64 isNz : Bool) (rt : Nat) (delta : Int)
  | tbz       (isNz : Bool) (rt bitPos : Nat) (delta : Int)
  | ldrUImm   (bytes : Nat) (rt rn : Nat) (offset : BitVec 64)
  | strUImm   (bytes : Nat) (rt rn : Nat) (offset : BitVec 64)
  | ret
  | nop
  deriving DecidableEq, Repr

-- ============================================================================
-- 4. Official Armv8-A 32-bit Machine-Word Decoder
-- ============================================================================

def decodeShift (s : Nat) : ShiftType :=
  match s with
  | 0 => .lsl
  | 1 => .lsr
  | 2 => .asr
  | _ => .ror

/-- Decode a raw 32-bit little-endian Arm64 instruction word into an `Inst`. -/
def decode (w : BitVec 32) : Option Inst :=
  -- RET / RETAB / PACIASP / AUTIASP / BTI / NOP
  if w == 0xD65F03C0#32 || w == 0xD65F0FFF#32 then
    some .ret
  else if w == 0xD503201F#32 || w == 0xD503233F#32 || w == 0xD50323BF#32 ||
          ((w &&& 0xFFFFFF3F#32) == 0xD503241F#32) then
    some .nop
  -- FMOV Dd, Xn (0x9E670000) and FMOV Xd, Dn (0x9E660000)
  else if (w &&& 0xFFFFFC00#32) == 0x9E670000#32 then
    some (.fmovDFromX (bits w 4 0) (bits w 9 5))
  else if (w &&& 0xFFFFFC00#32) == 0x9E660000#32 then
    some (.fmovXFromD (bits w 4 0) (bits w 9 5))
  -- PMULL Vd.1Q, Vn.1D, Vm.1D: 0_0_0_01110_11_1_Rm_111000_Rn_Rd = 0x0EE0E000 mask 0xFFE0FC00
  else if (w &&& 0xFFE0FC00#32) == 0x0EE0E000#32 then
    some (.pmull1Q (bits w 4 0) (bits w 9 5) (bits w 20 16))
  -- Unconditional Branch B imm26: 000101_imm26
  else if bits w 31 26 == 0b000101 then
    some (.bRel (signExtendNat (bits w 25 0) 26))
  -- Conditional Branch B.cond imm19: 01010100_imm19_0_cond
  else if bits w 31 24 == 0b01010100 && bits w 4 4 == 0 then
    some (.bCond (decodeCond (bits w 3 0)) (signExtendNat (bits w 23 5) 19))
  -- CBZ / CBNZ: sf_011010_op_imm19_Rt
  else if bits w 30 25 == 0b011010 then
    some (.cbz (bits w 31 31 == 1) (bits w 24 24 == 1) (bits w 4 0) (signExtendNat (bits w 23 5) 19))
  -- TBZ / TBNZ: b5_011011_op_b40_imm14_Rt
  else if bits w 30 25 == 0b011011 then
    let bpos := (bits w 31 31 <<< 5) ||| bits w 23 19
    some (.tbz (bits w 24 24 == 1) (bits w 4 0) bpos (signExtendNat (bits w 18 5) 14))
  -- Move Wide (MOVN=0, MOVZ=2, MOVK=3): sf_opc_100101_hw_imm16_Rd
  else if bits w 28 23 == 0b100101 then
    let opc := bits w 30 29
    if opc == 1 then none
    else
      some (.movWide (bits w 31 31 == 1) opc (bits w 4 0) (BitVec.ofNat 16 (bits w 20 5)) (bits w 22 21))
  -- Add/Sub Immediate: sf_op_S_100010_sh_imm12_Rn_Rd
  else if bits w 28 23 == 0b100010 then
    let sh := bits w 22 22
    let imm12 := bits w 21 10
    let immVal := if sh == 1 then imm12 <<< 12 else imm12
    some (.addSubImm (bits w 31 31 == 1) (bits w 30 30 == 1) (bits w 29 29 == 1)
            (bits w 4 0) (bits w 9 5) (BitVec.ofNat 64 immVal))
  -- Logical Immediate: sf_opc_100100_N_immr_imms_Rn_Rd
  else if bits w 28 23 == 0b100100 then
    let is64 := bits w 31 31 == 1
    let opc := bits w 30 29
    let op : LogOp := match opc with | 0 => .and | 1 => .orr | 2 => .eor | _ => .ands
    match decodeBitMask is64 (bits w 22 22) (bits w 21 16) (bits w 15 10) with
    | some imm => some (.logImm is64 op (bits w 4 0) (bits w 9 5) imm)
    | none => none
  -- UBFM (LSL #imm / LSR #imm / UBFX): sf_10_100110_N_immr_imms_Rn_Rd
  else if bits w 30 23 == 0b10100110 then
    let is64 := bits w 31 31 == 1
    let nBit := bits w 22 22 == 1
    if is64 != nBit then none
    else some (.ubfm is64 (bits w 4 0) (bits w 9 5) (bits w 21 16) (bits w 15 10))
  -- Logical Shifted Register: sf_opc_01010_shift_N_Rm_imm6_Rn_Rd
  else if bits w 28 24 == 0b01010 then
    let op : LogOp := match bits w 30 29 with | 0 => .and | 1 => .orr | 2 => .eor | _ => .ands
    some (.logReg (bits w 31 31 == 1) op (bits w 21 21 == 1)
            (bits w 4 0) (bits w 9 5) (bits w 20 16) (decodeShift (bits w 23 22)) (bits w 15 10))
  -- Add/Sub Shifted Register: sf_op_S_01011_shift_0_Rm_imm6_Rn_Rd
  else if bits w 28 24 == 0b01011 && bits w 21 21 == 0 then
    some (.addSubReg (bits w 31 31 == 1) (bits w 30 30 == 1) (bits w 29 29 == 1)
            (bits w 4 0) (bits w 9 5) (bits w 20 16) (decodeShift (bits w 23 22)) (bits w 15 10))
  -- Conditional Select (CSEL/CSINC/CSINV/CSNEG): sf_op_0_11010100_Rm_cond_0_o2_Rn_Rd
  else if bits w 29 21 == 0b011010100 && bits w 11 11 == 0 then
    let opCode := (bits w 30 30 <<< 1) ||| bits w 10 10
    some (.csel (bits w 31 31 == 1) opCode (bits w 4 0) (bits w 9 5) (bits w 20 16) (decodeCond (bits w 15 12)))
  -- Data-Processing (2-source) CRC32B/H/W/X: sf_0_0_11010110_Rm_0100_sz_Rn_Rd
  else if bits w 30 21 == 0b0011010110 && bits w 15 12 == 0b0100 then
    let is64 := bits w 31 31 == 1
    let szBits := bits w 11 10
    match is64, szBits with
    | false, 0 => some (.crc32 .b (bits w 4 0) (bits w 9 5) (bits w 20 16))
    | false, 1 => some (.crc32 .h (bits w 4 0) (bits w 9 5) (bits w 20 16))
    | false, 2 => some (.crc32 .w (bits w 4 0) (bits w 9 5) (bits w 20 16))
    | true,  3 => some (.crc32 .x (bits w 4 0) (bits w 9 5) (bits w 20 16))
    | _, _ => none
  -- MADD / MSUB (and MUL alias when Ra=31): sf_00_11011_000_Rm_o0_Ra_Rn_Rd
  else if bits w 30 21 == 0b0011011000 then
    some (.mulAdd (bits w 31 31 == 1) (bits w 15 15 == 1) (bits w 4 0) (bits w 9 5) (bits w 20 16) (bits w 14 10))
  -- Unsigned-offset LDR / STR (8, 16, 32, 64-bit): size_111_0_01_opc_imm12_Rn_Rt
  else if bits w 29 24 == 0b111001 then
    let sz := bits w 31 30
    let opc := bits w 23 22
    let nbytes := 1 <<< sz
    let off := BitVec.ofNat 64 (bits w 21 10 * nbytes)
    if opc == 1 then some (.ldrUImm nbytes (bits w 4 0) (bits w 9 5) off)
    else if opc == 0 then some (.strUImm nbytes (bits w 4 0) (bits w 9 5) off)
    else none
  else
    none

-- ============================================================================
-- 5. Exact Instruction Execution Semantics
-- ============================================================================

def applyShift64 (v : BitVec 64) (sh : ShiftType) (amt : Nat) : BitVec 64 :=
  match sh with
  | .lsl => v <<< (amt % 64)
  | .lsr => v >>> (amt % 64)
  | .asr => BitVec.sshiftRight v (amt % 64)
  | .ror => BitVec.rotateRight v (amt % 64)

def applyShift32 (v : BitVec 32) (sh : ShiftType) (amt : Nat) : BitVec 32 :=
  match sh with
  | .lsl => v <<< (amt % 32)
  | .lsr => v >>> (amt % 32)
  | .asr => BitVec.sshiftRight v (amt % 32)
  | .ror => BitVec.rotateRight v (amt % 32)

def addWithCarry64 (x y : BitVec 64) (carryIn : Bool) : BitVec 64 × Bool × Bool × Bool × Bool :=
  let cin : Nat := if carryIn then 1 else 0
  let uSum : Nat := x.toNat + y.toNat + cin
  let res : BitVec 64 := BitVec.ofNat 64 uSum
  let n := res.msb
  let z := res == 0#64
  let c := uSum >= (1 <<< 64)
  let v := (x.msb == y.msb) && (res.msb != x.msb)
  (res, n, z, c, v)

def addWithCarry32 (x y : BitVec 32) (carryIn : Bool) : BitVec 32 × Bool × Bool × Bool × Bool :=
  let cin : Nat := if carryIn then 1 else 0
  let uSum : Nat := x.toNat + y.toNat + cin
  let res : BitVec 32 := BitVec.ofNat 32 uSum
  let n := res.msb
  let z := res == 0#32
  let c := uSum >= (1 <<< 32)
  let v := (x.msb == y.msb) && (res.msb != x.msb)
  (res, n, z, c, v)

def execUbfm64 (src : BitVec 64) (immr imms : Nat) : BitVec 64 :=
  if imms >= immr then
    let width := imms - immr + 1
    let mask : BitVec 64 := if width >= 64 then BitVec.allOnes 64 else (1#64 <<< width) - 1#64
    (src >>> immr) &&& mask
  else
    let lshift := 64 - immr
    let width := imms + 1
    let mask : BitVec 64 := if width >= 64 then BitVec.allOnes 64 else (1#64 <<< width) - 1#64
    (src &&& mask) <<< lshift

def execUbfm32 (src : BitVec 32) (immr imms : Nat) : BitVec 32 :=
  if imms >= immr then
    let width := imms - immr + 1
    let mask : BitVec 32 := if width >= 32 then BitVec.allOnes 32 else (1#32 <<< width) - 1#32
    (src >>> immr) &&& mask
  else
    let lshift := 32 - immr
    let width := imms + 1
    let mask : BitVec 32 := if width >= 32 then BitVec.allOnes 32 else (1#32 <<< width) - 1#32
    (src &&& mask) <<< lshift

def execInst (inst : Inst) (s : State) : Option State :=
  match inst with
  | .nop => some s.nextPc
  | .ret => some { s with halted := true }
  | .bRel delta => s.branchRel delta
  | .bCond cond delta =>
      if evalCond s cond then s.branchRel delta else some s.nextPc
  | .cbz is64 isNz rt delta =>
      let isZero := if is64 then s.getX rt == 0#64 else s.getW rt == 0#32
      let taken := if isNz then !isZero else isZero
      if taken then s.branchRel delta else some s.nextPc
  | .tbz isNz rt bitPos delta =>
      let bit := (s.getX rt).getLsbD bitPos
      let taken := if isNz then bit else !bit
      if taken then s.branchRel delta else some s.nextPc
  | .movWide is64 opc rd imm16 hw =>
      let shift := hw * 16
      if is64 then
        let shifted : BitVec 64 := (imm16.zeroExtend 64) <<< shift
        let val : BitVec 64 :=
          match opc with
          | 0 => ~~~shifted
          | 2 => shifted
          | _ =>
              let clrMask : BitVec 64 := ~~~((0xFFFF#64) <<< shift)
              ((s.getX rd) &&& clrMask) ||| shifted
        some ((s.setX rd val).nextPc)
      else
        let shifted : BitVec 32 := (imm16.zeroExtend 32) <<< shift
        let val : BitVec 32 :=
          match opc with
          | 0 => ~~~shifted
          | 2 => shifted
          | _ =>
              let clrMask : BitVec 32 := ~~~((0xFFFF#32) <<< shift)
              ((s.getW rd) &&& clrMask) ||| shifted
        some ((s.setW rd val).nextPc)
  | .addSubImm is64 isSub setFlags rd rn imm =>
      if is64 then
        let lhs := s.getXSp rn
        let rhs := if isSub then ~~~imm else imm
        let (res, n, z, c, v) := addWithCarry64 lhs rhs isSub
        let s1 := if setFlags then { s with flagN := n, flagZ := z, flagC := c, flagV := v }.setX rd res
                  else s.setXSp rd res
        some s1.nextPc
      else
        let lhs := (s.getXSp rn).truncate 32
        let imm32 := imm.truncate 32
        let rhs := if isSub then ~~~imm32 else imm32
        let (res, n, z, c, v) := addWithCarry32 lhs rhs isSub
        let s1 := if setFlags then { s with flagN := n, flagZ := z, flagC := c, flagV := v }.setW rd res
                  else s.setXSp rd (res.zeroExtend 64)
        some s1.nextPc
  | .addSubReg is64 isSub setFlags rd rn rm sh amt =>
      if is64 then
        let lhs := s.getX rn
        let op2 := applyShift64 (s.getX rm) sh amt
        let rhs := if isSub then ~~~op2 else op2
        let (res, n, z, c, v) := addWithCarry64 lhs rhs isSub
        let s1 := if setFlags then { s with flagN := n, flagZ := z, flagC := c, flagV := v } else s
        some ((s1.setX rd res).nextPc)
      else
        let lhs := s.getW rn
        let op2 := applyShift32 (s.getW rm) sh amt
        let rhs := if isSub then ~~~op2 else op2
        let (res, n, z, c, v) := addWithCarry32 lhs rhs isSub
        let s1 := if setFlags then { s with flagN := n, flagZ := z, flagC := c, flagV := v } else s
        some ((s1.setW rd res).nextPc)
  | .logImm is64 op rd rn imm =>
      if is64 then
        let lhs := s.getX rn
        let res : BitVec 64 := match op with
          | .and | .ands => lhs &&& imm
          | .orr => lhs ||| imm
          | .eor => lhs ^^^ imm
        let s1 := match op with
          | .ands => { s with flagN := res.msb, flagZ := res == 0#64, flagC := false, flagV := false }.setX rd res
          | _ => s.setXSp rd res
        some s1.nextPc
      else
        let lhs := s.getW rn
        let imm32 := imm.truncate 32
        let res : BitVec 32 := match op with
          | .and | .ands => lhs &&& imm32
          | .orr => lhs ||| imm32
          | .eor => lhs ^^^ imm32
        let s1 := match op with
          | .ands => { s with flagN := res.msb, flagZ := res == 0#32, flagC := false, flagV := false }.setW rd res
          | _ => s.setXSp rd (res.zeroExtend 64)
        some s1.nextPc
  | .logReg is64 op invert rd rn rm sh amt =>
      if is64 then
        let lhs := s.getX rn
        let op2Raw := applyShift64 (s.getX rm) sh amt
        let op2 := if invert then ~~~op2Raw else op2Raw
        let res : BitVec 64 := match op with
          | .and | .ands => lhs &&& op2
          | .orr => lhs ||| op2
          | .eor => lhs ^^^ op2
        let s1 := match op with
          | .ands => { s with flagN := res.msb, flagZ := res == 0#64, flagC := false, flagV := false }
          | _ => s
        some ((s1.setX rd res).nextPc)
      else
        let lhs := s.getW rn
        let op2Raw := applyShift32 (s.getW rm) sh amt
        let op2 := if invert then ~~~op2Raw else op2Raw
        let res : BitVec 32 := match op with
          | .and | .ands => lhs &&& op2
          | .orr => lhs ||| op2
          | .eor => lhs ^^^ op2
        let s1 := match op with
          | .ands => { s with flagN := res.msb, flagZ := res == 0#32, flagC := false, flagV := false }
          | _ => s
        some ((s1.setW rd res).nextPc)
  | .ubfm is64 rd rn immr imms =>
      if is64 then
        some ((s.setX rd (execUbfm64 (s.getX rn) immr imms)).nextPc)
      else
        some ((s.setW rd (execUbfm32 (s.getW rn) immr imms)).nextPc)
  | .csel is64 op rd rn rm cond =>
      let takeTrue := evalCond s cond
      if is64 then
        let res :=
          if takeTrue then s.getX rn
          else
            let mv := s.getX rm
            match op with
            | 0 => mv
            | 1 => mv + 1#64
            | 2 => ~~~mv
            | _ => (~~~mv) + 1#64
        some ((s.setX rd res).nextPc)
      else
        let res :=
          if takeTrue then s.getW rn
          else
            let mv := s.getW rm
            match op with
            | 0 => mv
            | 1 => mv + 1#32
            | 2 => ~~~mv
            | _ => (~~~mv) + 1#32
        some ((s.setW rd res).nextPc)
  | .mulAdd is64 isSub rd rn rm ra =>
      if is64 then
        let prod := (s.getX rn) * (s.getX rm)
        let res := if isSub then (s.getX ra) - prod else (s.getX ra) + prod
        some ((s.setX rd res).nextPc)
      else
        let prod := (s.getW rn) * (s.getW rm)
        let res := if isSub then (s.getW ra) - prod else (s.getW ra) + prod
        some ((s.setW rd res).nextPc)
  | .crc32 sz rd rn rm =>
      let acc := s.getW rn
      let res := match sz with
        | .b => crc32B acc ((s.getX rm).truncate 8)
        | .h => crc32H acc ((s.getX rm).truncate 16)
        | .w => crc32W acc (s.getW rm)
        | .x => crc32X acc (s.getX rm)
      some ((s.setW rd res).nextPc)
  | .fmovDFromX rd rn =>
      some ((s.setV rd ((s.getX rn).zeroExtend 128)).nextPc)
  | .fmovXFromD rd rn =>
      some ((s.setX rd ((s.getV rn).truncate 64)).nextPc)
  | .pmull1Q rd rn rm =>
      let a := (s.getV rn).truncate 64
      let b := (s.getV rm).truncate 64
      some ((s.setV rd (pmull64 a b)).nextPc)
  | .ldrUImm nbytes rt rn off =>
      let addr := s.getXSp rn + off
      let val64 : BitVec 64 :=
        match nbytes with
        | 1 => (s.readMemBytes addr 1).zeroExtend 64
        | 2 => (s.readMemBytes addr 2).zeroExtend 64
        | 4 => (s.readMemBytes addr 4).zeroExtend 64
        | _ => (s.readMemBytes addr 8).zeroExtend 64
      some ((s.setX rt val64).nextPc)
  | .strUImm nbytes rt rn off =>
      let addr := s.getXSp rn + off
      let v := s.getX rt
      let s1 :=
        match nbytes with
        | 1 => s.writeMemBytes addr 1 (v.truncate 8)
        | 2 => s.writeMemBytes addr 2 (v.truncate 16)
        | 4 => s.writeMemBytes addr 4 (v.truncate 32)
        | _ => s.writeMemBytes addr 8 v
      some s1.nextPc

-- ============================================================================
-- 6. Fetch-Decode-Execute Semantics & Observational Equivalence Theorem
-- ============================================================================

/-- Execute one machine-code step from raw 32-bit Arm64 word array `prog`. -/
def step (prog : Array (BitVec 32)) (s : State) : Option State :=
  if s.halted then some s
  else
    match prog[s.pc]? with
    | none => none
    | some word =>
        match decode word with
        | none => none
        | some inst => execInst inst s

/-- Run `prog` for up to `fuel` steps; returns `some t` iff halted cleanly in `t`. -/
def execFuel (prog : Array (BitVec 32)) : Nat → State → Option State
  | 0, s => if s.halted then some s else none
  | fuel + 1, s =>
      if s.halted then some s
      else
        match step prog s with
        | none => none
        | some s' => execFuel prog fuel s'

/-- AAPCS64 caller-observable state equivalence after function return. -/
def ObsEquiv (t1 t2 : State) : Prop :=
  t1.halted = true ∧
  t2.halted = true ∧
  t1.getX 0 = t2.getX 0 ∧
  (∀ i : Nat, 19 ≤ i → i ≤ 30 → t1.getX i = t2.getX i) ∧
  (∀ i : Nat, 8 ≤ i → i ≤ 15 → (t1.getV i).truncate 64 = (t2.getV i).truncate 64) ∧
  t1.sp = t2.sp ∧
  t1.mem = t2.mem

/--
  Fixed Tacit-style Observational Equivalence Theorem Statement:
  For EVERY initial machine state `s` (pc = 0, not halted), if the original
  compiled Arm64 machine code `orig` terminates cleanly in state `t1`, then
  the rewritten Arm64 machine code `rewrite` ALSO terminates cleanly in some
  state `t2` that is caller-indistinguishable (`ObsEquiv t1 t2`) from `t1`.
-/
def ProgramEquiv (orig rewrite : Array (BitVec 32)) : Prop :=
  ∀ (s : State) (n : Nat) (t1 : State),
    s.pc = 0 →
    s.halted = false →
    execFuel orig n s = some t1 →
    ∃ (m : Nat) (t2 : State),
      execFuel rewrite m s = some t2 ∧ ObsEquiv t1 t2

end Arm64
