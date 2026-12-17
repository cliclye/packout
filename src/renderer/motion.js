// A click covers mouse, touch and keyboard activation, including taps that
// finish before the browser paints :active. Never delay the actual action.
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const running = new Map();

function stop(button) {
  running.get(button)?.cancel();
  running.delete(button);
}

function control(event) {
  return event.target.closest?.('button, [role="button"], .step.clickable');
}

document.addEventListener('pointerdown', event => stop(control(event)), true);
document.addEventListener('click', event => {
  const button = control(event);
  if (!button || reduced.matches || button.matches(':disabled, [aria-disabled="true"]')) return;
  stop(button);
  // Ripple from the click point on regular buttons.
  if (button.matches('.btn') && event.clientX) {
    const r = button.getBoundingClientRect();
    const dot = document.createElement('span');
    const d = Math.max(r.width, r.height) * 2.2;
    dot.className = 'ripple';
    Object.assign(dot.style, { width: `${d}px`, height: `${d}px`, left: `${event.clientX - r.left}px`, top: `${event.clientY - r.top}px` });
    button.appendChild(dot);
    setTimeout(() => dot.remove(), 650);
  }
  // Wide tiles need less travel than compact buttons.
  const wide = button.matches('.metric-tile, .quick, .run-row, .team-row, .quality-row, .leaders > button, .acc-banner');
  const animation = button.animate([
    { scale: wide ? '0.985' : '0.955' },
    { scale: wide ? '1.006' : '1.022', offset: 0.46 },
    { scale: wide ? '0.999' : '0.996', offset: 0.76 },
    { scale: '1' },
  ].map(frame => ({ ...frame, easing: 'ease-in-out' })), { duration: 310, id: 'button-spring' });
  running.set(button, animation);
  animation.onfinish = animation.oncancel = () => {
    if (running.get(button) === animation) running.delete(button);
  };
}, true);

reduced.addEventListener('change', () => running.forEach((_, button) => stop(button)));
