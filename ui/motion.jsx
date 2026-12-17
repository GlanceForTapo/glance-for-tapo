import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { animateMini, motion, MotionConfig } from 'motion/react';

const ease = [0.2, 0.75, 0.18, 1];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const sheet = matchMedia('(max-width: 899px) and (orientation: portrait), (max-width: 539px)');
const instant = () => reduced.matches || !Element.prototype.animate;

function useMedia(query) {
  return useSyncExternalStore(
    (notify) => {
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => query.matches
  );
}

// Short entrances for the existing DOM views. Release inline styles on
// completion so they don't interfere with stacking contexts or responsive CSS.
const pending = new WeakMap();
function transition(element, frames, duration, done) {
  if (!element) return;
  pending.get(element)?.cancel();
  pending.delete(element);
  if (instant()) return done?.();

  const previous = {};
  for (const name of Object.keys(frames)) previous[name] = element.style[name];
  const animation = animateMini(element, frames, { duration, ease });
  pending.set(element, animation);
  animation.then(() => {
    if (pending.get(element) !== animation) return;
    pending.delete(element);
    Object.assign(element.style, previous);
    done?.();
  });
}
function reveal(element, effect = 'fade') {
  const frames = { opacity: [effect === 'fade' ? 0.55 : 0, 1] };
  if (effect === 'slide') frames.transform = ['translateY(7px)', 'translateY(0)'];
  if (effect === 'pop') frames.transform = ['translateY(5px) scale(.985)', 'translateY(0) scale(1)'];
  transition(element, frames, 0.17);
}
function dismiss(element) {
  transition(element, { opacity: [1, 0] }, 0.12, () => {
    element.hidden = true;
  });
}
function transform(element, previous, next) {
  // Repeated zoom clicks should continue from the visible frame. Keep the
  // final transform inline even if reduced motion skips the animation.
  const from = pending.has(element) ? getComputedStyle(element).transform : previous;
  element.style.transform = next;
  transition(element, { transform: [from, next] }, 0.19);
}

window.addEventListener('glance:section', ({ detail }) => {
  reveal(document.getElementById(detail.section), detail.section === 'fleet' ? 'fade' : 'slide');
});
// Use the real open attribute so keyboard and programmatic opens work too.
// Native close, focus return and session teardown are always synchronous.
new MutationObserver((changes) => {
  for (const { target } of changes) {
    if (!target.open) continue;
    if (target.tagName === 'DIALOG') reveal(target, 'pop');
    if (target.tagName === 'DETAILS')
      for (const child of target.children) if (child.tagName !== 'SUMMARY' && !child.hidden) reveal(child);
  }
}).observe(document.body, { subtree: true, attributeFilter: ['open'] });

// Let native links and buttons handle navigation, accessibility and focus.
// Motion shares the highlight between them as their semantic state changes.
function Highlight({ container, selector, attribute, name }) {
  const [active, setActive] = useState(() => container?.querySelector(selector));
  useLayoutEffect(() => {
    if (!container) return;
    const update = () => setActive(container.querySelector(selector));
    const observer = new MutationObserver(update);
    observer.observe(container, { subtree: true, childList: true, attributeFilter: [attribute] });
    return () => observer.disconnect();
  }, [container, selector, attribute]);
  if (!active) return null;
  return createPortal(
    <motion.span
      className="motionHighlight"
      layoutId={name}
      aria-hidden="true"
      transition={{ ease, duration: 0.2 }}
    />,
    active
  );
}

const host = document.getElementById('cameraDrawer');
const root = createRoot(host);

function Drawer({ panel, onChange, reduce }) {
  const body = useRef(null);
  const lastPanel = useRef('');
  const open = Boolean(panel);
  const [present, setPresent] = useState(false);
  const mobile = useMedia(sheet);
  // Panel hosts persist for the lifetime of the app. Their controllers
  // populate the hosts and toggle visibility after the synchronous first render.
  useLayoutEffect(() => {
    if (panel && lastPanel.current && panel !== lastPanel.current) reveal(body.current, 'slide');
    lastPanel.current = panel;
    if (open || reduce) setPresent(open);
  }, [panel, open, reduce]);

  const size = mobile ? 'height' : 'width';
  const extent = 'var(--drawer-' + size + ')';
  const title = { ptz: 'Pan & tilt', settings: 'Camera settings' }[panel || lastPanel.current];
  return (
    <motion.div
      className="drawerFrame"
      hidden={!open && (!present || reduce)}
      inert={!open}
      initial={false}
      style={{
        [size]: reduce ? extent : 'calc(' + extent + ' * var(--progress))',
        opacity: reduce ? 1 : 'var(--progress)',
      }}
      animate={{ '--progress': open ? 1 : 0 }}
      transition={{ duration: reduce ? 0 : open ? 0.24 : 0.15, ease }}
      onAnimationComplete={() => {
        if (!open) setPresent(false);
      }}
    >
      <aside className="drawerSurface" aria-labelledby="drawerTitle">
        <div className="drawerHead">
          <h2 id="drawerTitle">{title}</h2>
          <button
            type="button"
            className="drawerClose icon"
            aria-label="Close controls"
            onClick={() => onChange('')}
            dangerouslySetInnerHTML={{ __html: window.glanceIcon('close') }}
          />
        </div>
        <div className="drawerBody" ref={body}>
          <div id="ptzPanel" hidden />
          <div id="cameraPanel" hidden={panel !== 'settings'}>
            <div id="viewPanel" hidden />
            <div id="devicePanel" hidden />
            <button type="button" data-action="remove" className="plain" hidden>
              <span dangerouslySetInnerHTML={{ __html: window.glanceIcon('logout') }} />
              Disconnect
            </button>
          </div>
        </div>
      </aside>
    </motion.div>
  );
}

function AppMotion(props) {
  const reduce = useMedia(reduced) || !Element.prototype.animate;
  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'never'}>
      <Drawer {...props} reduce={reduce} />
      {!reduce && (
        <>
          <Highlight
            container={document.querySelector('nav')}
            selector="a[aria-current]"
            attribute="aria-current"
            name="page"
          />
          <Highlight
            container={document.querySelector('.switcher')}
            selector="button[aria-pressed=true]"
            attribute="aria-pressed"
            name="filter"
          />
          <Highlight
            container={host}
            selector=".ptzSize button[aria-pressed=true]"
            attribute="aria-pressed"
            name="step"
          />
        </>
      )}
    </MotionConfig>
  );
}

function drawer(props) {
  // Fleet moves keyboard focus immediately after opening the panel.
  flushSync(() => root.render(<AppMotion {...props} />));
}
drawer({ panel: '' });
window.GlanceMotion = { drawer, reveal, dismiss, transform };
