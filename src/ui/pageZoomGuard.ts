/**
 * Only the globe zooms.
 *
 * A trackpad pinch (ctrl+wheel, or Safari's gesture events) over a panel would otherwise zoom
 * the whole page, UI included, and leave it stuck at an odd scale. Over the globe the engine
 * handles the pinch itself.
 */
export function installPageZoomGuard(): () => void {
  const outsideGlobe = (event: Event) => !(event.target instanceof Element && event.target.closest('.globe'));
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey && outsideGlobe(event)) event.preventDefault();
  };
  const onGesture = (event: Event) => {
    if (outsideGlobe(event)) event.preventDefault();
  };
  window.addEventListener('wheel', onWheel, {passive: false});
  window.addEventListener('gesturestart', onGesture, {passive: false});
  window.addEventListener('gesturechange', onGesture, {passive: false});
  return () => {
    window.removeEventListener('wheel', onWheel);
    window.removeEventListener('gesturestart', onGesture);
    window.removeEventListener('gesturechange', onGesture);
  };
}
