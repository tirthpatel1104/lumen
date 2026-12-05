'use strict';
/* Lumen: first-run setup — projector & stage screens (with a test pattern), output size, the default look for
   kirtans, the logo, and the YouTube tools. Runs once; Settings › Run Setup Again… reopens it. */

function testPattern(on) {
  live.testPattern = !!on;
  broadcast();
}

async function runSetup() {
  if (!desktopOnly()) return;
  const st = data.settings;
  let step = 0, screens = await lumen.screens().catch(() => []);
  const pick = { audience: st.audienceDisplay ?? screens.find(s => !s.control)?.id ?? null, stage: st.stageDisplay ?? null, matchRes: true,
    theme: st.kirtanTheme || KIRTAN_THEME.id, bg: st.kirtanBg ?? null };
  const body = h('div', { class: 'setup' });
  const dots = h('div', { class: 'setup-dots' });
  const STEPS = ['Welcome', 'Screens', 'Look', 'Logo', 'YouTube', 'Done'];

  const screenCard = (s, role) => {
    const on = pick[role] === s.id;
    const c = h('button', { class: 'screen-card' + (on ? ' on' : '') },
      h('div', { class: 'sc-shape', style: { aspectRatio: `${s.width} / ${s.height}` } }, s.control ? 'This screen' : role === 'audience' ? 'Projector?' : 'Monitor?'),
      h('div', { class: 'sc-name' }, s.label), h('div', { class: 'hint-text' }, `${s.width} × ${s.height}${s.primary ? ' · main' : ''}`));
    c.onclick = () => { pick[role] = on ? null : s.id; draw(); };
    return c;
  };
  const pages = [
    () => [h('h2', {}, 'Welcome to Lumen'),
      h('p', {}, 'A few quick choices and you’re ready for the program. Everything here can be changed later in Settings.'),
      h('ul', { class: 'setup-list' }, h('li', {}, 'Which screen is the projector'), h('li', {}, 'How kirtan alphas look'), h('li', {}, 'Your logo for Clear to Logo'), h('li', {}, 'YouTube downloads'))],
    () => {
      const res = pick.audience != null ? screens.find(s => s.id === pick.audience) : null;
      const tp = h('button', { class: 'small-btn' + (live.testPattern ? ' on' : '') }, live.testPattern ? 'Hide Test Pattern' : 'Show Test Pattern');
      tp.onclick = async () => {
        if (!live.testPattern) await lumen.openWindow('output', pick.audience);
        testPattern(!live.testPattern); draw();
      };
      const match = h('input', { type: 'checkbox' }); match.checked = pick.matchRes; match.onchange = () => (pick.matchRes = match.checked);
      return [h('h2', {}, 'Screens'),
        h('p', { class: 'hint-text' }, screens.length < 2 ? 'Only one screen is connected right now. Plug in the projector and press Refresh, or carry on — the Audience window can be dragged to it later.' : 'Pick the projector for the Audience output. A stage monitor is optional.'),
        h('div', { class: 'setup-sub' }, 'Audience (projector)'), h('div', { class: 'screen-row' }, screens.map(s => screenCard(s, 'audience'))),
        h('div', { class: 'setup-sub' }, 'Stage display (optional)'), h('div', { class: 'screen-row' }, screens.map(s => screenCard(s, 'stage'))),
        h('div', { class: 'inline setup-actions' }, tp, h('button', { class: 'small-btn', onclick: async () => { screens = await lumen.screens(); draw(); } }, 'Refresh')),
        res ? h('label', { class: 'bar-field chk' }, match, `Set the output to this screen’s resolution (${res.width} × ${res.height})`) : null];
    },
    () => {
      const grid = h('div', { class: 'theme-grid' });
      for (const t of data.themes) {
        const th = h('div', { class: 'mthumb' }); const c = makeScreen(th);
        const bgM = data.media.find(m => m.id === pick.bg);
        c.append(bgM ? mediaNode(bgM, { play: false }) : h('div', { class: 'media-fill', style: { background: 'linear-gradient(135deg,#203a43,#2c5364)' } }));
        renderElements(c, t.roles ? [...themeExtras(t), roleEl('ગુજરાતી પંક્તિ', t, 'gu'), roleEl('English line', t, 'en')] : [...themeExtras(t), textElFromTheme('Sample text', t)], {});
        const card = h('div', { class: 'theme-card' + (pick.theme === t.id ? ' on' : '') }, th, h('div', { class: 'mname' }, t.name));
        card.onclick = () => { pick.theme = t.id; draw(); };
        grid.append(card);
      }
      const bg = h('select', {}, h('option', { value: '' }, 'None — keep whatever background is live'),
        data.media.filter(m => ['color', 'video', 'image'].includes(m.type)).map(m => h('option', { value: m.id, selected: m.id === pick.bg }, m.name)));
      bg.onchange = () => { pick.bg = bg.value || null; draw(); };
      return [h('h2', {}, 'Kirtan look'), h('p', { class: 'hint-text' }, 'New kirtans use this style. “Kirtan Alpha” shows the Gujarati line over the English one.'),
        grid, h('div', { class: 'irow' }, h('label', {}, 'Background'), bg)];
    },
    () => [h('h2', {}, 'Logo'), h('p', {}, 'Clear to Logo (F7) clears the lyrics and shows your logo — handy between kirtans.'),
      h('div', { class: 'inline' }, h('button', { class: 'small-btn primary', onclick: () => logoDialog() }, data.settings.logo ? 'Change Logo…' : 'Upload Logo…'),
        h('span', { class: 'hint-text' }, data.settings.logo ? data.settings.logo.name || 'Logo set' : 'You can skip this'))],
    () => {
      const box = h('div', {}, h('div', { class: 'hint-text' }, 'Checking…'));
      lumen.ytCheck().then(t => {
        box.innerHTML = '';
        box.append(t?.ytdlp && t?.ffmpeg ? h('p', {}, `✓ Ready — yt-dlp ${t.version || ''}${t.managed ? ' (Lumen keeps it up to date)' : ''}`) : toolsInstallBox(() => draw()));
      });
      return [h('h2', {}, 'YouTube downloads'), h('p', { class: 'hint-text' }, 'Lumen can download backgrounds and audio from YouTube. It uses two free tools; install them now or later from the YouTube window.'), box];
    },
    () => [h('h2', {}, 'All set'), h('p', {}, 'Press ⌘K to find a kirtan, and use the Project button to save or export your program.'),
      h('ul', { class: 'setup-list' },
        h('li', {}, 'Audience: ' + (screens.find(s => s.id === pick.audience)?.label || 'choose later')),
        h('li', {}, 'Stage display: ' + (screens.find(s => s.id === pick.stage)?.label || 'none')),
        h('li', {}, 'Kirtan look: ' + themeById(pick.theme).name),
        h('li', {}, 'Logo: ' + (data.settings.logo ? 'set' : 'not set')))],
  ];
  function draw() {
    body.innerHTML = ''; clearNode(body);
    body.append(...pages[step]().filter(Boolean));
    dots.innerHTML = '';
    STEPS.forEach((n, i) => dots.append(h('span', { class: 'dot' + (i === step ? ' on' : i < step ? ' done' : '') }, n)));
    const back = $$('.modal-foot .small-btn', wrap)[1], nextB = $$('.modal-foot .small-btn', wrap)[2];
    if (back) back.disabled = step === 0;
    if (nextB) nextB.textContent = step === STEPS.length - 1 ? 'Finish' : 'Next';
  }
  function finish() {
    testPattern(false);
    Object.assign(st, { audienceDisplay: pick.audience, stageDisplay: pick.stage, kirtanTheme: pick.theme, kirtanBg: pick.bg, setupDone: true });
    commit();
    const res = screens.find(s => s.id === pick.audience);
    if (pick.matchRes && res && (res.width !== st.output.w || res.height !== st.output.h)) setOutputSize(res.width, res.height);
    if (pick.audience != null) lumen.openWindow('output', pick.audience);
    if (pick.stage != null) lumen.openWindow('stage', pick.stage);
    close();
  }
  const close = openModal('Set Up Lumen', h('div', {}, dots, body), [
    { label: 'Skip Setup', onClick: () => { testPattern(false); st.setupDone = true; commit(); close(); } },
    { label: 'Back', onClick: () => { if (step > 0) { step--; draw(); } } },
    { label: 'Next', primary: true, onClick: () => { if (step < STEPS.length - 1) { step++; draw(); } else finish(); } },
  ], { wide: true, cls: 'setup-modal' });
  const wrap = body.closest('.modal');
  draw();
}
