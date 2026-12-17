// Small, self-contained panoramic covers used by the six built-in stories.

const repeat = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('');
const stars = repeat(
  34,
  (i) =>
    `<circle cx="${(i * 83 + 17) % 319}" cy="${(i * i * 31 + 9) % 67}" r="${i % 4 === 0 ? 0.9 : 0.5}" fill="#ffefd4"/>`,
);
const skyline = repeat(30, (i) => {
  const y = 39 + ((i * i * 11) % 32);
  return `<path d="M${i * 11} 88V${y}h10v50" fill="#281e40"/><path d="M${i * 11 + 3} ${y + 4}v12" stroke="#ffbd72" stroke-width="2" stroke-dasharray="1 3"/>`;
});
const covers = {
  doomsday: [
    '#342251',
    '#fc7156',
    `<circle cx="160" cy="53" r="44" fill="#ffb55e"/>${skyline}
 <path d="M0 88v-9l124-10 13-22 8-33h30l8 33 13 22 124 10v9" fill="#16162d"/>
 <path d="M150 12V1m20 12V4" stroke="#17162b" stroke-width="2"/>
 <path d="M103 29Q160 5 217 29Q160 61 103 29" fill="#18162e" stroke="#ffac68"/>
 <circle cx="160" cy="30" r="11" fill="#ff6053"/><circle cx="160" cy="30" r="5" fill="#fff1af"/>
 <path d="M160 44v43m-9-35-7 36m25-36 7 36" stroke="#ff7557" stroke-dasharray="3 2"/>
 <path d="M0 22L100 29 0 32m320-10-100 7 100 3" fill="#ffde9d" opacity=".5"/>`,
  ],
  trolley: [
    '#2b335d',
    '#fe9972',
    `<circle cx="221" cy="38" r="25" fill="#ffe6ae"/>
 <path d="M0 53l47-18 45 18 48-12 21 9 38-5 31 8 47-21 43 12v44H0" fill="#554669"/>
 <path d="M0 59l160-4 160 4v29H0" fill="#23213b"/>
 <path d="M41 89L142 56M78 89l72-33m17 0 76 33m-65-33 106 33" fill="none" stroke="#ffd8a2" stroke-width="3"/>
 <path d="M0 3l160 16 160-14M30 0v68m262-68v67" fill="none" stroke="#24233e" stroke-width="2"/>
 <path d="M154 31l7-12 8 12" stroke="#211c31" fill="none"/>
 <rect x="134" y="25" width="52" height="44" rx="7" fill="#171d32"/>
 <path d="M139 35h19v14h-19zm23 0h19v14h-19z" fill="#ffcb84"/>
 <path d="M151 30h18" stroke="#ffe8b1" stroke-width="3"/><circle cx="143" cy="59" r="3" fill="#fff8dd"/><circle cx="177" cy="59" r="3" fill="#fff8dd"/>`,
  ],
  mars: [
    '#171f4a',
    '#c95965',
    `<circle cx="224" cy="27" r="16" fill="#f7c6a1"/><circle cx="230" cy="22" r="15" fill="#54305a"/>
 <path d="M0 38l32 16 53-8 62 13 37-17 21 8 49-10 52 17 14-7v38H0" fill="#de7250"/>
 <path d="M0 76l68-18 66 8 70-6 116 10v18H0" fill="#963f4d"/>
 <path d="M0 78q55-24 148-4t172-6v20H0" fill="#27203e"/>
 <g fill="#221e3d" stroke="#221e3d"><path d="M90 74l13-34 12 34h-6l-6-20-8 20z"/><path d="M80 27q8 41 51 23z" stroke-width="3"/>
 <path d="M80 27l33-6 18 29" fill="none"/><circle cx="113" cy="21" r="2.4"/></g>
 <path d="M122 19q4 1 5 5m-4-11q9 2 11 12m-9-18q14 3 16 18" fill="none" stroke="#ffdda0" stroke-width="1.6"/>`,
  ],
  final: [
    '#102f4a',
    '#26848c',
    `<path d="M0 26Q160 84 320 26v62H0" fill="#102b48"/>
 ${repeat(3, (j) => `<path d="M0 ${32 + j * 6}q160 49 320 0" stroke="#fee795" opacity=".7" stroke-width="2" stroke-dasharray="1 5" fill="none"/>`)}
 <path d="M0 88V66Q160 54 320 66v22" fill="#29aa87"/><path d="M160 61v27m-56-8a56 12 0 1 0 112 0a56 12 0 1 0-112 0" stroke="#dcffde" stroke-width="1.5" fill="none"/>
 <path d="M29 7l202 72H11zM291 7L89 79h220z" fill="#eeffed" opacity=".16"/>
 ${[32, 288].map((x) => `<g transform="translate(${x} 13)"><path d="M0 0v32" stroke="#0c2542" stroke-width="3"/>${repeat(16, (i) => `<circle cx="${(i % 8) * 4 - 14}" cy="${Math.floor(i / 8) * 5}" r="1.8" fill="#fffcd4"/>`)}</g>`).join('')}
 <g transform="translate(160 31)"><circle r="18" fill="#edf8e8"/><path d="M-7-3l7-6 7 6-3 9h-8zM-7-16l7 2 7-2-7-2zm-10 10 3 6-3 6zm34 0-3 6 3 6zm-28 20 6-3 5 7zm22 0-6-3-5 7z" fill="#152b41"/></g>`,
  ],
  museum: [
    '#381f48',
    '#be6380',
    `<path d="M0 75h320v13H0" fill="#361c3a"/>
 <path d="M151 0h18l67 81H85z" fill="#ffda99" opacity=".24"/>
 ${[31, 243].map((x) => `<rect x="${x}" y="18" width="46" height="39" fill="#572947" stroke="#de946a" stroke-width="3"/><circle cx="${x + 22}" cy="32" r="7" fill="#dd865f"/><path d="M${x + 2} 54l14-16 8 9 8-12 12 19" fill="#291b40"/>`).join('')}
 <path d="M131 22L160 6l28 16" stroke="#452245" fill="none"/>
 <path d="M121 20h78v43h-78z" stroke="#693848" stroke-width="10" fill="none"/><path d="M121 19h78v43h-78z" stroke="#ffc56b" stroke-width="6" fill="none"/><path d="M121 19h78v43h-78z" stroke="#fff0a2" fill="none"/>
 <path d="M90 67q70 33 140 0" stroke="#771942" stroke-width="4" fill="none"/>
 ${[90, 230].map((x) => `<path d="M${x} 64v23" stroke="#251d34" stroke-width="5"/><circle cx="${x}" cy="64" r="5" fill="#ffbf73"/>`).join('')}`,
  ],
  encore: [
    '#26194e',
    '#a44fd3',
    `<path d="M30 0h16l116 88H65zM260 0h16l-35 88h-100z" opacity=".18" fill="#ffc7ed"/>
 ${repeat(45, (i) => `<path d="M${i * 7 + 5} 49v${-(4 + Math.round(Math.sin(i * 2) * 6 + Math.cos(i * 0.8) * 10 + 16))}" transform="translate(0 8)" stroke="#ffb9d4" opacity=".53" stroke-width="3"/>`)}
 <g transform="translate(160 35) rotate(19)"><rect x="-13" y="-25" width="26" height="42" rx="13" fill="#211735" stroke="#ffe1ba" stroke-width="2"/>
 ${repeat(5, (i) => `<path d="M-9 ${i * 5 - 16}h18" stroke="#f58cab" stroke-width="2"/>`)}
 <path d="M-19 1v5a19 19 0 0 0 38 0V1M0 25v40" fill="none" stroke="#201632" stroke-width="5"/></g>
 ${repeat(28, (i) => `<circle cx="${i * 12}" cy="${85 + Math.sin(i) * 4}" r="10" fill="#19132f"/>`)}`,
  ],
};

export function storyCover(flow) {
  const id = flow.id.slice('tpl_fun_'.length);
  const [top, bottom, scene] = covers[id];
  return `<svg aria-hidden="true" class="story-cover" viewBox="0 0 320 88" xmlns="http://www.w3.org/2000/svg">
 <defs><linearGradient id="sky-${id}" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
 <path d="M0 0h320v88H0z" fill="url(#sky-${id})"/>${stars}${scene}</svg>`;
}
