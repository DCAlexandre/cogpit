// Generates resources/icon.png AND resources/icon.ico — a brass gear on a dark
// plate. Pure Node (zlib), no image deps, so it runs anywhere. The .ico packs
// PNG-compressed entries (Vista+) at 256/48/32/16 px: Windows shortcuts and the
// AppUserModelId registration need a real .ico, a lone .png won't do.
// Re-run with `npm run gen:icon`.
const zlib = require('zlib')
const fs = require('fs')
const path = require('path')

const SIZE = 256
const CX = SIZE / 2
const CY = SIZE / 2
const TEETH = 10
const R_OUT = 104
const R_TOOTH = 16
const R_IN = 60
const R_HUB = 34
const R_HOLE = 15

const BG = [15, 17, 23]
const BRASS_HI = [224, 185, 104]
const BRASS_LO = [150, 105, 40]

function lerp(a, b, t) {
  return Math.round(a + (b - a) * t)
}

function brassAt(y) {
  const t = Math.min(1, Math.max(0, y / SIZE))
  return [lerp(BRASS_HI[0], BRASS_LO[0], t), lerp(BRASS_HI[1], BRASS_LO[1], t), lerp(BRASS_HI[2], BRASS_LO[2], t)]
}

function isGear(x, y) {
  const dx = x - CX
  const dy = y - CY
  const dist = Math.sqrt(dx * dx + dy * dy)
  const ang = Math.atan2(dy, dx)
  const tooth = Math.cos(ang * TEETH) > 0.4 ? R_TOOTH : 0
  const ring = dist >= R_IN && dist <= R_OUT + tooth
  const hub = dist <= R_HUB && dist >= R_HOLE
  const spoke = dist < R_IN && dist > R_HUB && Math.abs(Math.cos(ang * 3)) > 0.86
  return ring || hub || spoke
}

// Master art: plain RGBA at 256, no PNG row filters (added at encode time).
const rgba256 = Buffer.alloc(SIZE * SIZE * 4)
for (let y = 0; y < SIZE; y++) {
  const brass = brassAt(y)
  for (let x = 0; x < SIZE; x++) {
    const o = (y * SIZE + x) * 4
    const px = isGear(x, y) ? brass : BG
    rgba256[o] = px[0]
    rgba256[o + 1] = px[1]
    rgba256[o + 2] = px[2]
    rgba256[o + 3] = 255
  }
}

/** Box-average downscale (`from` is a multiple of `to` for our sizes). */
function downscale(rgba, from, to) {
  const out = Buffer.alloc(to * to * 4)
  const k = from / to
  for (let y = 0; y < to; y++) {
    for (let x = 0; x < to; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const o = ((y * k + dy) * from + (x * k + dx)) * 4
          r += rgba[o]
          g += rgba[o + 1]
          b += rgba[o + 2]
          a += rgba[o + 3]
        }
      }
      const n = k * k
      const o = (y * to + x) * 4
      out[o] = Math.round(r / n)
      out[o + 1] = Math.round(g / n)
      out[o + 2] = Math.round(b / n)
      out[o + 3] = Math.round(a / n)
    }
  }
  return out
}

// --- PNG chunk plumbing ---
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

function encodePng(rgba, size) {
  // Interleave the per-row filter byte (0 = none) expected by the PNG stream.
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** ICO container with PNG-compressed entries (valid since Vista). */
function encodeIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(entries.length, 4)
  const dirs = []
  const blobs = []
  let offset = 6 + entries.length * 16
  for (const { size, png } of entries) {
    const d = Buffer.alloc(16)
    d[0] = size === 256 ? 0 : size // 0 means 256
    d[1] = size === 256 ? 0 : size
    d[2] = 0 // palette
    d[3] = 0 // reserved
    d.writeUInt16LE(1, 4) // planes
    d.writeUInt16LE(32, 6) // bpp
    d.writeUInt32LE(png.length, 8)
    d.writeUInt32LE(offset, 12)
    dirs.push(d)
    blobs.push(png)
    offset += png.length
  }
  return Buffer.concat([header, ...dirs, ...blobs])
}

const outDir = path.join(__dirname, '..', 'resources')
fs.mkdirSync(outDir, { recursive: true })

const png256 = encodePng(rgba256, SIZE)
fs.writeFileSync(path.join(outDir, 'icon.png'), png256)
console.log('icon written:', path.join(outDir, 'icon.png'), `(${png256.length} bytes)`)

const ico = encodeIco(
  [256, 48, 32, 16].map((size) => ({
    size,
    png: size === SIZE ? png256 : encodePng(downscale(rgba256, SIZE, size), size)
  }))
)
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico)
console.log('icon written:', path.join(outDir, 'icon.ico'), `(${ico.length} bytes)`)
