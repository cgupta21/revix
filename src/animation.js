export const DOCUMENTS = [
  { label: 'Report', title: 'Analytics report', file: 'report' },
  { label: 'Invoice', title: 'Invoice', file: 'invoice' },
  { label: 'Resume', title: 'Resume', file: 'resume' },
  { label: 'Cover', title: 'Editorial cover', file: 'cover' },
];

export const CYCLE = 6000;
export const clamp = (value) => Math.max(0, Math.min(1, value));
const ease = (value) => value * value * (3 - 2 * value);

export function frameAt(ms) {
  const time = Math.max(0, ms);
  const index = Math.floor(time / CYCLE) % DOCUMENTS.length;
  const progress = (time % CYCLE) / CYCLE;
  const scan = clamp((progress - 0.22) / 0.53);
  let offset = 0;
  if (progress < 0.17) {
    offset = -560 * (1 - ease(progress / 0.17));
  } else if (progress > 0.83) {
    offset = 560 * ease(clamp((progress - 0.83) / 0.16));
  }
  const returnProgress = ease(clamp((progress - 0.83) / 0.16));
  const triangle = 1 - Math.abs(((scan * 4) % 2) - 1);
  return {
    index,
    progress,
    offset,
    scan,
    rail: 232 * scan * (1 - returnProgress),
    head: -65 + 130 * triangle,
    beam: progress >= 0.22 && progress < 0.75,
    phase:
      progress < 0.22 ? 'Alignment' : progress < 0.75 ? 'Laser editing' : 'Export ready',
  };
}

const scene = `
<svg viewBox="0 0 800 370" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="metal" x2="0" y2="1">
      <stop stop-color="#b9bbbd" />
      <stop offset=".18" stop-color="#77797c" />
      <stop offset=".48" stop-color="#414345" />
      <stop offset=".78" stop-color="#717376" />
      <stop offset="1" stop-color="#292b2d" />
    </linearGradient>
    <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse">
      <path d="M25 0H0V25" stroke="#242424" stroke-width=".6" fill="none" />
    </pattern>
    <pattern id="groove" width="18" height="18" patternUnits="userSpaceOnUse">
      <path d="M9 0V18" stroke="#3b3d37" stroke-width="2" />
    </pattern>
    <clipPath id="viewport">
      <rect x="42" y="21" width="716" height="316" rx="6" />
    </clipPath>
    <clipPath id="reveal">
      <rect id="reveal-rect" x="315" y="61" width="170" height="0" />
    </clipPath>
  </defs>
  <rect width="800" height="370" fill="#101010" />
  <rect width="800" height="370" fill="url(#grid)" />
  <rect x="42" y="21" width="716" height="316" rx="6" fill="#1b1c1a" stroke="#555750" />
  <rect x="65" y="32" width="670" height="294" rx="3" fill="#262820" />
  <rect x="65" y="32" width="670" height="294" fill="url(#groove)" />
  <g fill="#999b9c">
    <circle cx="53" cy="32" r="3" /><circle cx="747" cy="32" r="3" />
    <circle cx="53" cy="326" r="3" /><circle cx="747" cy="326" r="3" />
  </g>
  <g clip-path="url(#viewport)">
    <g id="sheet">
      <rect x="321" y="67" width="170" height="232" rx="2" fill="#080808" opacity=".65" />
      <image id="before" x="315" y="61" width="170" height="232" />
      <g clip-path="url(#reveal)">
        <image id="after" x="315" y="61" width="170" height="232" />
      </g>
    </g>
    <rect x="80" y="28" width="24" height="298" fill="url(#metal)" stroke="#747679" />
    <rect x="696" y="28" width="24" height="298" fill="url(#metal)" stroke="#747679" />
    <path d="M92 35V320M708 35V320" stroke="#242626" stroke-width="5" />
    <g id="gantry">
      <rect x="70" y="25" width="45" height="39" rx="3" fill="url(#metal)" stroke="#828486" />
      <rect x="685" y="25" width="45" height="39" rx="3" fill="url(#metal)" stroke="#828486" />
      <rect x="100" y="29" width="600" height="20" rx="2" fill="url(#metal)" stroke="#919395" />
      <rect x="114" y="34" width="572" height="4" fill="#292b2d" />
      <path d="M120 43H680" stroke="#b5b7b9" opacity=".5" />
      <g id="head">
        <rect x="375" y="17" width="50" height="29" rx="3" fill="url(#metal)" stroke="#b2b4b6" />
        <path d="M382 23H418M382 27H418" stroke="#27292a" stroke-width="2" />
        <rect x="385" y="46" width="30" height="6" fill="#77797c" />
        <path d="M389 52H411L406 58H394Z" fill="#b3b5b7" />
        <rect x="397" y="56" width="6" height="3" fill="#ffc93c" />
        <g id="beam-tip" opacity="0">
          <path d="M400 59V61" stroke="#ffc93c" stroke-width="2" />
          <circle cx="400" cy="61" r="3" fill="#ffc93c" />
        </g>
      </g>
      <g id="beam-line" opacity="0">
        <path d="M315 61H485" stroke="#ffc93c" stroke-width="1.5" />
        <path d="M309 55V67M491 55V67" stroke="#ffc93c" stroke-width="1.5" />
      </g>
    </g>
  </g>
  <path d="M299 74V55H310M490 55H501V74M299 281V299H310M490 299H501V281"
    stroke="#ffc93c" opacity=".55" fill="none" stroke-width="1.2" />
  <text x="42" y="354" font-size="9" fill="#999b94" font-family="monospace">ALIGN / SCAN / TRANSFORM / EXPORT</text>
  <text x="758" y="354" text-anchor="end" font-size="9" fill="#999b94" font-family="monospace">RX-03 · DEMO</text>
</svg>`;

export function mountLaser() {
  const root = document.querySelector('#laser');
  root.innerHTML = scene;
  const nodes = Object.fromEntries(
    [
      'sheet',
      'before',
      'after',
      'gantry',
      'head',
      'beam-tip',
      'beam-line',
      'reveal-rect',
    ].map((id) => [id, root.querySelector(`#${id}`)]),
  );
  const phase = document.querySelector('#laser-phase');
  const progress = document.querySelector('#laser-progress');
  const toggle = document.querySelector('#laser-toggle');
  const sequence = document.querySelector('#laser-sequence');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let elapsed = motion.matches ? 4800 : 0;
  let paused = motion.matches;
  let last = 0;
  let active = -1;
  const buttons = DOCUMENTS.map((item, index) => {
    // Preload both variants before the animation reaches this page.
    for (const state of ['before', 'after']) {
      const image = new Image();
      image.src = `assets/documents/${item.file}-${state}.svg`;
    }
    const button = document.createElement('button');
    button.textContent = `0${index + 1} ${item.label}`;
    button.setAttribute('aria-label', `Show ${item.title}`);
    button.addEventListener('click', () => {
      elapsed = index * CYCLE + (paused ? 4800 : 0);
      render();
    });
    sequence.append(button);
    return button;
  });
  function render() {
    const frame = frameAt(elapsed);
    if (active !== frame.index) {
      active = frame.index;
      const name = DOCUMENTS[active].file;
      nodes.before.setAttribute('href', `assets/documents/${name}-before.svg`);
      nodes.after.setAttribute('href', `assets/documents/${name}-after.svg`);
      buttons.forEach((button, index) => {
        button.setAttribute('aria-pressed', String(index === active));
      });
    }
    nodes.sheet.setAttribute('transform', `translate(${frame.offset} 0)`);
    nodes.gantry.setAttribute('transform', `translate(0 ${frame.rail})`);
    nodes.head.setAttribute('transform', `translate(${frame.head} 0)`);
    nodes['reveal-rect'].setAttribute('height', String(232 * frame.scan));
    nodes['beam-tip'].setAttribute('opacity', frame.beam ? '1' : '0');
    nodes['beam-line'].setAttribute('opacity', frame.beam ? '1' : '0');
    phase.textContent = `${DOCUMENTS[active].title} / ${frame.phase}`;
    progress.style.transform = `scaleX(${frame.progress})`;
  }
  function updateButton() {
    toggle.textContent = paused ? 'Play' : 'Pause';
    toggle.setAttribute('aria-label', paused ? 'Play animation' : 'Pause animation');
  }
  toggle.addEventListener('click', () => {
    paused = !paused;
    updateButton();
  });
  motion.addEventListener('change', (event) => {
    if (event.matches) {
      paused = true;
      elapsed = Math.floor(elapsed / CYCLE) * CYCLE + 4800;
      render();
      updateButton();
    }
  });
  function tick(now) {
    if (!paused && last) {
      elapsed += Math.min(now - last, 80);
      render();
    }
    last = now;
    requestAnimationFrame(tick);
  }
  render();
  updateButton();
  requestAnimationFrame(tick);
}
