import type { SVGProps } from 'react'

/**
 * Bespoke macOS Control Center dual-toggle emblem exclusively for Global Application Settings (总设置),
 * creating an unmistakable visual distinction from in-page entity settings gears (settings-gear).
 */
export function AppControlCenterIcon({
  strokeWidth = 1.75,
  ...props
}: SVGProps<SVGSVGElement> & { strokeWidth?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {/* Top toggle pill — knob left */}
      <rect x="2.75" y="4.25" width="18.5" height="6.5" rx="3.25" fill="none" />
      <circle cx="6.25" cy="7.5" r="1.85" fill="currentColor" stroke="none" />
      {/* Bottom toggle pill — knob right */}
      <rect x="2.75" y="13.25" width="18.5" height="6.5" rx="3.25" fill="none" />
      <circle cx="17.75" cy="16.5" r="1.85" fill="currentColor" stroke="none" />
    </svg>
  )
}
