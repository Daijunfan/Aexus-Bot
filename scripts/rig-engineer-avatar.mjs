// Landmarks measured on the 256px portrait crops, in viewer-left to viewer-right order.
// Each eye records its center, half-width, and the rise/fall of the open eyelids.
const eyes = {
  'aexus-slate': [[109,101,14,5,4],[151,101,14,5,4]],
  'aexus-pine': [[108,104,14,5,4],[153,102,14,5,4]],
  'aexus-alloy': [[109,97,14,4,4],[150,97,14,4,4]],
  'aexus-ember': [[108,102,14,5,4],[155,102,15,5,4]],
  'aexus-vector': [[105,111,15,5,4],[155,110,15,5,4]],
  'aexus-alder': [[104,105,15,5,4],[153,104,15,5,4]],
  'aexus-rhone': [[107,105,15,5,4],[159,105,15,5,4]],
}

export const motionFrames = 64
export const motionDelay = 50
const size = 256
const waistOfHead = 169
const blink = [0.15,0.55,0.92,0.97,0.62,0.22]
const clamp = (value, min, max) => Math.max(min, Math.min(value, max))
const smooth = (value) => value * value * (3 - 2 * value)

function eyelidSample(x, y, eye, closed) {
  const [center, line, radius, upper, lower] = eye
  const relative = (x - center) / radius
  if (Math.abs(relative) >= 1 || Math.abs(y-line) > 15) return
  const curve = Math.sqrt(1 - relative * relative)
  const top = line - upper * curve
  const bottom = line + lower * curve
  if (y <= top || y >= bottom) return
  const closedTop = top + (bottom - top) * closed
  if (y < closedTop) {
    // Sample skin just under the eye to cover the shrinking aperture without stretching the brow.
    return { y: bottom + 1.9 + 0.6 * (closedTop-y) / (closedTop-top), opacity:smooth(clamp((y-top+0.45) / 1.25,0,1)) }
  }
  return { y: top + (bottom - top) * (y - closedTop) / (bottom - closedTop), opacity:1 }
}

export function paintEngineerMotion(id, source, context, frame) {
  const face = eyes[id]
  if (!face) throw Error('Missing eye landmarks for ' + id)
  const offset = Object.keys(eyes).indexOf(id)
  const phase = frame * Math.PI * 2 / motionFrames
  const amount = blink[frame - 23 - (offset * 3) % 11] ?? 0
  const angle = 0.022 * Math.sin(phase)
  const sine = Math.sin(angle), cosine = Math.cos(angle)
  const headX = 2.35 * Math.sin(phase)
  const headY = 1.5 * (1 - Math.cos(phase))
  const target = context.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    const neck = smooth(clamp((199 - y) / 41, 0, 1))
    for (let x = 0; x < size; x++) {
      const influence = neck * smooth(clamp((111 - Math.abs(x - 128)) / 20, 0, 1))
      const ox = x - 128, oy = y - waistOfHead
      const px = clamp(x + ((cosine - 1) * ox + sine * oy - headX) * influence, 0, size - 1)
      const originalY = clamp(y + ((cosine - 1) * oy - sine * ox + headY) * influence, 0, size - 1)
      const lid = amount ? eyelidSample(px, originalY, face[0], amount) ?? eyelidSample(px, originalY, face[1], amount) : undefined
      const py = lid?.y ?? originalY
      const x0 = Math.floor(px), y0 = Math.floor(py)
      const x1 = Math.min(x0 + 1, size - 1), y1 = Math.min(y0 + 1, size - 1)
      const fx = px - x0, fy = py - y0
      const a = (y0 * size + x0) * 4, b = (y0 * size + x1) * 4
      const c = (y1 * size + x0) * 4, d = (y1 * size + x1) * 4
      const output = (y * size + x) * 4
      const untouched = (Math.round(originalY) * size + Math.round(px)) * 4
      for (let channel = 0; channel < 4; channel++) {
        const top = source[a + channel] * (1 - fx) + source[b + channel] * fx
        const bottom = source[c + channel] * (1 - fx) + source[d + channel] * fx
        const color = top * (1 - fy) + bottom * fy
        target.data[output + channel] = lid ? color * lid.opacity + source[untouched + channel] * (1 - lid.opacity) : color
      }
    }
  }
  context.putImageData(target, 0, 0)
}
