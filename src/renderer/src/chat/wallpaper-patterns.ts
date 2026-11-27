import type { MessageWallpaperSettings } from '../../../shared/message-wallpaper'

/**
 * Retired noisy motif arrays — kept as lightweight type-safe exports so legacy callers compile
 * while MessageWallpaper renders a pure, zero-distraction reading canvas.
 */
export const WALLPAPER_MOTIFS = {
  daydream: [] as const,
  botanical: [] as const,
  cosmos: [] as const,
  studio: [] as const,
  geometric: [] as const,
} as const

export type WallpaperPattern = keyof typeof WALLPAPER_MOTIFS
export const WALLPAPER_TILE_SIZE = 384
export type WallpaperMark = { x: number; y: number; size: number; angle: number; motif: number }

export function wallpaperMarks(
  _pattern: WallpaperPattern,
  _layout: MessageWallpaperSettings['layout'],
): WallpaperMark[] {
  return []
}

export function wallpaperSpeckles(
  _pattern: WallpaperPattern,
  _layout: MessageWallpaperSettings['layout'],
): { x: number; y: number }[] {
  return []
}

export const WALLPAPER_FILLERS: readonly string[] = []
