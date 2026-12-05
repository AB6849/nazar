// Links made before the app moved to /app (invite links, bookmarks like /#/join/…) still work.
if (location.hash.startsWith('#/')) location.replace('/app' + location.hash);

// The amulet keeps an eye on the pointer.
const iris = document.getElementById('iris');
if (iris && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  addEventListener('pointermove', (e) => {
    const box = iris.ownerSVGElement.getBoundingClientRect();
    const dx = e.clientX - (box.left + box.width / 2);
    const dy = e.clientY - (box.top + box.height / 2);
    const far = Math.hypot(dx, dy) || 1;
    const reach = Math.min(far / 12, 26); // SVG units: the iris stays inside the white of the eye
    iris.setAttribute('transform', `translate(${(dx / far) * reach} ${(dy / far) * reach})`);
  }, { passive: true });
}
