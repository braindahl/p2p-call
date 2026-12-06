const { chromium } = require('playwright');
const url = process.argv[2];
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
    args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--no-sandbox','--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext(); // same context fine; separate pages
  const pages = [await ctx.newPage(), await ctx.newPage()];
  const errs = [];
  pages.forEach((p, i) => { p.on('console', m => { if (m.type()==='error'||m.type()==='warning') errs.push(`p${i} ${m.text()}`); }); p.on('pageerror', e => errs.push(`p${i} pageerror: ${e.message}`)); });
  for (const p of pages) { await p.goto(url); await p.click('#joinBtn'); }
  let ok = true;
  for (const [i,p] of pages.entries()) {
    try {
      await p.waitForFunction(() => window.__p2p.pc && window.__p2p.pc.connectionState === 'connected' && document.getElementById('remote').videoWidth > 0, null, { timeout: 20000 });
    } catch (e) { ok = false; console.log(`page${i} did not connect`); }
    const info = await p.evaluate(async () => {
      const pc = window.__p2p.pc; const s = pc && pc.getSenders().find(s => s.track && s.track.kind === 'video');
      const par = s && s.getParameters();
      await new Promise(r => setTimeout(r, 2500));
      return { state: pc && pc.connectionState, w: document.getElementById('remote').videoWidth, h: document.getElementById('remote').videoHeight,
        maxBitrate: par && par.encodings[0].maxBitrate, maxFramerate: par && par.encodings[0].maxFramerate, deg: par && par.degradationPreference,
        stats: document.getElementById('stats').textContent, waitingHidden: document.getElementById('waiting').hidden,
        opus: /maxaveragebitrate=(\d+)/.exec(pc.localDescription.sdp)?.[1], rem: /maxaveragebitrate=(\d+)/.exec(pc.remoteDescription.sdp)?.[1] };
    });
    console.log(`page${i}`, JSON.stringify(info));
  }
  // peer-left / rejoin
  await pages[1].click('#hangBtn');
  await pages[0].waitForFunction(() => !document.getElementById('waiting').hidden && !window.__p2p.pc, null, { timeout: 5000 }).then(()=>console.log('peer-left -> waiting OK'), ()=>{ok=false;console.log('peer-left FAIL')});
  await pages[1].click('#rejoinBtn');
  for (const [i,p] of pages.entries()) await p.waitForFunction(() => window.__p2p.pc && window.__p2p.pc.connectionState === 'connected' && document.getElementById('remote').videoWidth > 0, null, { timeout: 20000 }).then(()=>console.log(`rejoin page${i} connected`), ()=>{ok=false;console.log(`rejoin page${i} FAIL`)});
  // flip camera should not error
  await pages[0].click('#flipBtn'); await pages[0].waitForTimeout(1500);
  console.log('console msgs (debug off => errors only)'.length && 'console errors/warnings:', errs.length ? errs : 'none');
  await browser.close(); process.exit(ok && !errs.length ? 0 : 1);
})();
