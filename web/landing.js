// Links made before the app moved to /app (invite links, bookmarks like /#/join/…) still work.
if (location.hash.startsWith('#/')) location.replace('/app' + location.hash);

// The menu bar gets a solid backing once the page has scrolled.
const nav = document.getElementById('nav');
const onScroll = () => nav.classList.toggle('stuck', scrollY > 12);
addEventListener('scroll', onScroll, { passive: true });
onScroll();

// Sections ease in as they come into view. Without this script (or with reduced motion) everything just shows.
if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.documentElement.classList.add('anim');
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      seen.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach((el) => seen.observe(el));
}
