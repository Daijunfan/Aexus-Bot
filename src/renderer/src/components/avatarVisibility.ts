const visibleAvatars = new Map<Element,(visible: boolean) => void>()
let observer: IntersectionObserver | undefined

export function watchMessageAvatar(element: Element, update: (visible: boolean) => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) visibleAvatars.get(entry.target)?.(entry.isIntersecting)
  })
  visibleAvatars.set(element, update)
  observer.observe(element)
  return () => {
    observer?.unobserve(element)
    visibleAvatars.delete(element)
    if (!visibleAvatars.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}
