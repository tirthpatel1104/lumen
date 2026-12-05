'use strict';
/* Lumen's on-disk library and the jobs a web page can't do itself:
   - the library file (no browser storage limits) and automatic backups
   - media files, served to every window with byte-range support so videos seek and loop
   - YouTube downloads through the user's yt-dlp + ffmpeg
   - kirtan lookups on anirdesh.com (fetched on demand, only from that site's kirtan pages)
   - program files and project folders (program + every media file it uses), optionally zipped */
const { ipcMain, dialog, shell, net } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const { Readable } = require('stream');

let DIR, MEDIA, BACKUPS, LIB_FILE, DOCS, TOOLS, fromUs, getWin, isLicensed, testPaths = null;
// Development builds can answer file dialogs from LUMEN_TEST_SAVE / LUMEN_TEST_OPEN, for automated tests.
const askSave = opts => (testPaths?.save ? { canceled: false, filePath: testPaths.save } : dialog.showSaveDialog(getWin(), opts));
const askOpen = opts => (testPaths?.open ? { canceled: false, filePaths: [testPaths.open] } : dialog.showOpenDialog(getWin(), opts));
const revealable = new Set(); // folders this session created or chose, the only ones Lumen will reveal

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
};
const EXT_FOR_TYPE = Object.fromEntries(Object.entries(MIME).map(([e, t]) => [t, e]));

// Only plain file names inside the media folder: no separators, no "..".
const safeName = n => typeof n === 'string' && n.length > 0 && n.length < 240 && !/[\\/]|^\.\.?$|\0/.test(n);
const mediaPath = n => { if (!safeName(n)) throw new Error('Bad file name'); return path.join(MEDIA, n); };
function cleanName(n) {
  return String(n || 'file').normalize('NFC').replace(/[\\/:*?"<>|\0-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) || 'file';
}
// A free name in the media folder: "Song.mp4", then "Song (2).mp4", …
async function freeName(name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${base} (${i})${ext}`;
    try { await fsp.access(path.join(MEDIA, n)); } catch { return n; }
  }
}
async function sameFile(a, b) {
  try { const [x, y] = await Promise.all([fsp.stat(a), fsp.stat(b)]); return x.size === y.size; } catch { return false; }
}

// ---------- Serving media (with Range, so <video> can seek) ----------
function serveMedia(rel, req) {
  let abs;
  try { abs = mediaPath(rel); } catch { return new Response('Not found', { status: 404 }); }
  let st;
  try { st = fs.statSync(abs); if (!st.isFile()) throw 0; } catch { return new Response('Not found', { status: 404 }); }
  const size = st.size, type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1] === '') { start = Math.max(0, size - +m[2]); end = size - 1; }
    else { start = +m[1]; end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(abs, { start, end })), {
      status: 206, headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(abs)), { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
}

// ---------- Library file & backups ----------
async function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}
const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
async function pruneBackups(keep = 40) {
  const files = (await fsp.readdir(BACKUPS)).filter(f => f.endsWith('.lumen')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) await fsp.unlink(path.join(BACKUPS, f)).catch(() => {});
}

// ---------- YouTube (yt-dlp) ----------
function findBin(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name;
  const home = os.homedir();
  // Lumen's own copy (installed from the YouTube window) comes first.
  const own = TOOLS && path.join(TOOLS, exe);
  try { if (own) { fs.accessSync(own, fs.constants.X_OK); return own; } } catch {}
  // Apps started from the Dock/Finder don't get the shell's PATH, so look where installers put these too.
  const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(home, '.local', 'bin'), path.join(home, 'bin'),
    ...(process.platform === 'win32' ? [path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'), 'C:\\ProgramData\\chocolatey\\bin', path.join(home, 'scoop', 'shims')] : [])];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, exe);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
const run = (bin, args, opts = {}) => new Promise((res, rej) => execFile(bin, args, { maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...opts }, (err, out, errOut) => (err ? rej(new Error((errOut || err.message).trim().split('\n').pop())) : res(out))));
const isYouTube = u => { try { const h = new URL(u).hostname.replace(/^www\.|^m\./, ''); return ['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com'].includes(h); } catch { return false; } };
const jobs = new Map();

function formatArgs(kind, quality) {
  if (kind === 'audio') {
    const q = { 'mp3-320': ['mp3', '320K'], 'mp3-192': ['mp3', '192K'], 'mp3-128': ['mp3', '128K'], m4a: ['m4a', '0'], wav: ['wav', '0'] }[quality] || ['mp3', '320K'];
    return ['-f', 'ba/b', '-x', '--audio-format', q[0], '--audio-quality', q[1]];
  }
  // Largest resolution at or under the limit; H.264 + AAC preferred when equal (plays everywhere, decodes cheaply).
  const res = /^\d+$/.test(String(quality)) ? `res:${quality}` : 'res';
  return ['-f', 'bv*+ba/b', '-S', `${res},fps,vcodec:h264,acodec:m4a`, '--merge-output-format', 'mp4'];
}

// ---------- One-click install of yt-dlp + ffmpeg into Lumen's own Tools folder ----------
// yt-dlp comes from its official GitHub releases (checksum verified). ffmpeg/ffprobe come from Martin Riedl's
// macOS builds (native Apple Silicon and Intel), falling back to evermeet.cx, or BtbN's builds on Windows.
const GH = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
function toolSources() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'win32') return { ytdlp: 'yt-dlp.exe', ffZip: [`https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${process.arch === 'arm64' ? 'winarm64' : 'win64'}-gpl.zip`] };
  if (process.platform === 'darwin') return {
    ytdlp: 'yt-dlp_macos',
    ffmpeg: [`https://ffmpeg.martin-riedl.de/redirect/latest/macos/${arch}/release/ffmpeg.zip`, 'https://evermeet.cx/ffmpeg/getrelease/zip'],
    ffprobe: [`https://ffmpeg.martin-riedl.de/redirect/latest/macos/${arch}/release/ffprobe.zip`, 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip'],
  };
  return { ytdlp: 'yt-dlp_linux' };
}
async function download(url, dest, onPct) {
  const r = await net.fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  const total = +r.headers.get('content-length') || 0;
  const out = fs.createWriteStream(dest), reader = r.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(value)) await new Promise(res => out.once('drain', res));
    if (total) onPct(got / total);
  }
  await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
  return dest;
}
// Try each mirror a few times: some build servers answer 404 now and then.
async function downloadAny(urls, dest, onPct) {
  let last;
  for (const u of urls) for (let i = 0; i < 3; i++) {
    try { return await download(u, dest, onPct); } catch (e) { last = e; await new Promise(r => setTimeout(r, 800)); }
  }
  throw last;
}
const sha256 = file => new Promise((res, rej) => { const h = require('crypto').createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
async function findFile(dir, name) {
  for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && ent.name.toLowerCase() === name.toLowerCase()) return p;
    if (ent.isDirectory()) { const f = await findFile(p, name); if (f) return f; }
  }
  return null;
}
let installing = null;
async function installTools(send, { ytOnly = false } = {}) {
  const src = toolSources(), win = process.platform === 'win32', exe = n => (win ? n + '.exe' : n);
  await fsp.mkdir(TOOLS, { recursive: true });
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-tools-'));
  try {
    // yt-dlp, checked against the release's published SHA-256 list.
    send({ step: 'yt-dlp', pct: 0 });
    const yt = await download(GH + src.ytdlp, path.join(tmp, src.ytdlp), pct => send({ step: 'yt-dlp', pct }));
    const sums = await (await net.fetch(GH + 'SHA2-256SUMS')).text();
    const want = sums.split('\n').map(l => l.trim().split(/\s+/)).find(([, n]) => n === src.ytdlp)?.[0];
    if (!want || want !== await sha256(yt)) throw new Error('The yt-dlp download didn’t match its published checksum');
    await fsp.copyFile(yt, path.join(TOOLS, exe('yt-dlp')));
    if (!win) await fsp.chmod(path.join(TOOLS, 'yt-dlp'), 0o755);
    await ensureDeno(send).catch(() => {}); // not fatal: retried the next time YouTube is used
    if (ytOnly) { await fsp.writeFile(path.join(TOOLS, 'state.json'), JSON.stringify({ ...toolsState(), installed: toolsState().installed || Date.now(), updated: Date.now() })); return { ok: true }; }
    // ffmpeg + ffprobe.
    const unzip = async (zip, name) => { const d = await fsp.mkdtemp(path.join(tmp, 'x-')); await unzipTo(zip, d); const f = await findFile(d, exe(name)); if (!f) throw new Error(`${name} wasn’t in the download`); await fsp.copyFile(f, path.join(TOOLS, exe(name))); if (!win) await fsp.chmod(path.join(TOOLS, name), 0o755); };
    if (src.ffZip) {
      send({ step: 'ffmpeg', pct: 0 });
      const z = await downloadAny(src.ffZip, path.join(tmp, 'ff.zip'), pct => send({ step: 'ffmpeg', pct }));
      await unzip(z, 'ffmpeg'); await unzip(z, 'ffprobe');
    } else if (src.ffmpeg) {
      for (const name of ['ffmpeg', 'ffprobe']) {
        send({ step: name, pct: 0 });
        const z = await downloadAny(src[name], path.join(tmp, name + '.zip'), pct => send({ step: name, pct }));
        await unzip(z, name);
      }
    }
    // Make sure they actually run here (an Intel-only ffmpeg needs Rosetta on Apple Silicon).
    send({ step: 'check', pct: 1 });
    for (const n of ['yt-dlp', 'ffmpeg']) {
      const bin = path.join(TOOLS, exe(n));
      if (!fs.existsSync(bin)) continue;
      try { await run(bin, [n === 'yt-dlp' ? '--version' : '-version'], { timeout: 30000 }); }
      catch (e) { throw new Error(`${n} was downloaded but won’t run on this computer${process.platform === 'darwin' && process.arch === 'arm64' ? ' (if it’s the Intel build, install Rosetta: softwareupdate --install-rosetta)' : ''}: ${e.message}`); }
    }
    await fsp.writeFile(path.join(TOOLS, 'state.json'), JSON.stringify({ installed: Date.now(), updated: Date.now() }));
    return { ok: true };
  } finally { fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}
// YouTube now hides most videos unless a small JavaScript engine solves its checks ("This video is not available").
// yt-dlp uses Deno for that. Apps opened from the Dock can't see a Homebrew copy, so Lumen keeps its own, next to yt-dlp.
const DENO_RELEASES = 'https://github.com/denoland/deno/releases/latest/download/';
function denoAsset() {
  const a = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  return process.platform === 'darwin' ? `deno-${a}-apple-darwin.zip` : process.platform === 'win32' ? 'deno-x86_64-pc-windows-msvc.zip' : `deno-${a}-unknown-linux-gnu.zip`;
}
let denoInstalling = null;
async function ensureDeno(send) {
  const have = findBin('deno');
  if (have) return have;
  denoInstalling ||= (async () => {
    const win = process.platform === 'win32', name = denoAsset();
    await fsp.mkdir(TOOLS, { recursive: true });
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-deno-'));
    try {
      send?.({ step: 'deno', pct: 0 });
      const zip = await download(DENO_RELEASES + name, path.join(tmp, name), pct => send?.({ step: 'deno', pct }));
      const want = (await (await net.fetch(DENO_RELEASES + name + '.sha256sum')).text()).trim().split(/\s+/)[0].toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(want) || want !== await sha256(zip)) throw new Error('The Deno download didn’t match its published checksum');
      const dir = path.join(tmp, 'x'); await fsp.mkdir(dir); await unzipTo(zip, dir);
      const f = await findFile(dir, win ? 'deno.exe' : 'deno');
      if (!f) throw new Error('deno wasn’t in the download');
      const dest = path.join(TOOLS, win ? 'deno.exe' : 'deno');
      await fsp.copyFile(f, dest);
      if (!win) await fsp.chmod(dest, 0o755);
      return dest;
    } finally { fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); denoInstalling = null; }
  })();
  return denoInstalling;
}
// The engine for yt-dlp (fetched the first time if needed; YouTube still works for some videos without it).
const jsArgs = async () => { const d = await ensureDeno().catch(() => null); return d ? ['--js-runtimes', 'deno:' + d] : []; };
const toolsState = () => { try { return JSON.parse(fs.readFileSync(path.join(TOOLS, 'state.json'), 'utf8')); } catch { return {}; } };

// ---------- anirdesh.com ----------
// Only the kirtan search endpoint and individual kirtan / dhun pages may be fetched.
const ANIRDESH = 'https://www.anirdesh.com/kirtan/';
const ANIRDESH_OK = /^(search\.php|getAlpha-Kirtan-List\.php|data\.js|dhoon\.php|index\.php\?lang=(gu|en)&part=\d{1,2}&no=\d{1,5})$/;

// ---------- Project folders ----------
async function copyInto(src, destDir) {
  const name = path.basename(src), dest = path.join(destDir, name);
  if (!(await sameFile(src, dest))) await fsp.copyFile(src, dest);
  return name;
}
function zipFolder(folder) {
  const zip = folder.replace(/[\\/]+$/, '') + '.zip';
  if (process.platform === 'darwin') return run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, zip]).then(() => zip);
  if (process.platform === 'win32') return run('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath '${folder.replace(/'/g, "''")}' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`]).then(() => zip);
  return run('zip', ['-r', '-q', zip, path.basename(folder)], { cwd: path.dirname(folder) }).then(() => zip);
}
function unzipTo(zip, dest) {
  if (process.platform === 'darwin') return run('/usr/bin/ditto', ['-x', '-k', zip, dest]);
  if (process.platform === 'win32') return run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`]);
  return run('unzip', ['-q', '-o', zip, '-d', dest]);
}
async function findProgramFile(dir, depth = 0) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const hit = entries.find(e => e.isFile() && e.name === 'program.lumen') || entries.find(e => e.isFile() && e.name.endsWith('.lumen'));
  if (hit) return path.join(dir, hit.name);
  if (depth < 2) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== '__MACOSX') { const f = await findProgramFile(path.join(dir, e.name), depth + 1); if (f) return f; }
  return null;
}

function handle(name, fn) {
  ipcMain.handle(name, async (e, ...args) => {
    if (!fromUs(e) || !isLicensed()) throw new Error('Not allowed');
    return fn(e, ...args);
  });
}

function init(opts) {
  ({ fromUs, getWin, isLicensed } = opts);
  testPaths = opts.testPaths || null;
  DIR = path.join(opts.userData, 'Library');
  MEDIA = path.join(DIR, 'Media');
  BACKUPS = path.join(DIR, 'Backups');
  LIB_FILE = path.join(DIR, 'library.json');
  DOCS = path.join(opts.documents, 'Lumen');
  TOOLS = path.join(opts.userData, 'Tools');
  for (const d of [DIR, MEDIA, BACKUPS]) fs.mkdirSync(d, { recursive: true });
  revealable.add(MEDIA); revealable.add(BACKUPS);

  // Library
  handle('lib:load', async () => { try { return await fsp.readFile(LIB_FILE, 'utf8'); } catch { return null; } });
  handle('lib:save', async (e, text) => { if (typeof text !== 'string') throw new Error('Bad data'); await writeAtomic(LIB_FILE, text); return true; });
  ipcMain.on('lib:saveSync', (e, text) => {
    try { if (fromUs(e) && isLicensed() && typeof text === 'string') { fs.writeFileSync(LIB_FILE + '.tmp', text, 'utf8'); fs.renameSync(LIB_FILE + '.tmp', LIB_FILE); } e.returnValue = true; }
    catch { e.returnValue = false; }
  });
  handle('backup:save', async (e, text) => { await fsp.writeFile(path.join(BACKUPS, `Lumen Backup ${stamp()}.lumen`), text, 'utf8'); await pruneBackups(); return true; });
  handle('backup:list', async () => {
    const files = (await fsp.readdir(BACKUPS)).filter(f => f.endsWith('.lumen')).sort().reverse();
    return Promise.all(files.map(async f => { const st = await fsp.stat(path.join(BACKUPS, f)); return { name: f, size: st.size, time: st.mtimeMs }; }));
  });
  handle('backup:read', async (e, name) => { if (!safeName(name) || !name.endsWith('.lumen')) throw new Error('Bad name'); return fsp.readFile(path.join(BACKUPS, name), 'utf8'); });

  // Media files
  // ---------- Video formats: alpha (transparent) videos and codecs the player can't decode ----------
  // ProRes (4444 with alpha, or 422), QuickTime Animation, PNG-in-MOV, DNxHR, CineForm and HAP are converted once,
  // on import, into files Lumen plays smoothly: WebM VP9 with an alpha channel for transparent video, H.264 MP4
  // for everything else. The original copy in the library is replaced by the converted one.
  handle('media:probe', async (e, file) => {
    const ffprobe = findBin('ffprobe');
    if (!ffprobe) return { tools: false };
    const out = JSON.parse(await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', mediaPath(file)], { timeout: 60000 }));
    const v = (out.streams || []).find(x => x.codec_type === 'video' && !x.disposition?.attached_pic);
    if (!v) return { tools: true, video: false };
    const tags = Object.fromEntries(Object.entries(v.tags || {}).map(([k, x]) => [k.toLowerCase(), String(x)]));
    const pix = v.pix_fmt || '';
    const alpha = /^(yuva|rgba|bgra|argb|abgr|gbrap|ya|rgba64|bgra64)/.test(pix) || tags.alpha_mode === '1' || /alpha/i.test(v.profile || '') || /4444/.test(v.profile || '') && /a/.test(pix)
      || (v.codec_name === 'hap' && /alpha/i.test(v.codec_tag_string + ' ' + (v.profile || '')));
    const ext = path.extname(file).toLowerCase();
    const browserCodec = ['h264', 'hevc', 'vp8', 'vp9', 'av1'].includes(v.codec_name);
    // Chromium plays VP8/VP9 alpha only from WebM; HEVC with alpha doesn't keep its transparency in the browser.
    const playable = browserCodec && ['.mp4', '.m4v', '.mov', '.webm', '.mkv'].includes(ext) && (!alpha || (['vp8', 'vp9'].includes(v.codec_name) && ext === '.webm'));
    return { tools: true, video: true, alpha, playable, codec: v.codec_name, profile: v.profile || '', pix, width: v.width, height: v.height, duration: +out.format?.duration || +v.duration || 0 };
  });
  handle('media:convert', (e, { file, alpha, job }) => new Promise((resolve, reject) => {
    const ffmpeg = findBin('ffmpeg');
    if (!ffmpeg) return reject(new Error('ffmpeg is not installed'));
    const src = mediaPath(file), base = path.basename(file, path.extname(file));
    freeName(cleanName(base + (alpha ? '.webm' : '.mp4'))).then(name => {
      const dst = path.join(MEDIA, name), tmp = dst + '.part';
      const video = alpha
        ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '20', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-tile-columns', '2', '-auto-alt-ref', '0', '-c:a', 'libopus', '-b:a', '160k', '-f', 'webm']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-f', 'mp4'];
      const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', ...video, '-progress', 'pipe:1', '-nostats', tmp], { windowsHide: true });
      jobs.set(job, child);
      let dur = 0, errTail = '', buf = '';
      const send = msg => getWin()?.webContents.send('media:convertProgress', { job, ...msg });
      child.stderr.on('data', d => {
        errTail = (errTail + d).slice(-4000);
        const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(errTail); if (m && !dur) dur = +m[1] * 3600 + +m[2] * 60 + +m[3];
      });
      child.stdout.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          const m = /^out_time_us=(\d+)/.exec(line);
          if (m && dur) send({ pct: Math.min(99.5, +m[1] / 1e6 / dur * 100) });
        }
      });
      child.on('error', err => { jobs.delete(job); reject(err); });
      child.on('close', async code => {
        const cancelled = child.cancelled; jobs.delete(job);
        if (cancelled || code !== 0) { await fsp.unlink(tmp).catch(() => {}); return reject(new Error(cancelled ? 'Cancelled' : errTail.trim().split('\n').filter(l => /error|invalid|unknown/i.test(l)).pop() || `ffmpeg exited with code ${code}`)); }
        await fsp.rename(tmp, dst);
        await fsp.unlink(src).catch(() => {}); // the big original copy isn't needed any more
        const st = await fsp.stat(dst).catch(() => null);
        resolve({ file: name, size: st?.size || 0 });
      });
    }, reject);
  }));
  handle('media:convertCancel', async (e, job) => { const c = jobs.get(job); if (c) { c.cancelled = true; c.kill('SIGTERM'); } return !!c; });

  handle('media:importPath', async (e, src) => {
    if (typeof src !== 'string' || !path.isAbsolute(src)) throw new Error('Bad path');
    const st = await fsp.stat(src);
    if (!st.isFile()) throw new Error('Not a file');
    const name = await freeName(cleanName(path.basename(src)));
    await fsp.copyFile(src, path.join(MEDIA, name));
    return { file: name, size: st.size };
  });
  handle('media:write', async (e, name, buf) => {
    const n = await freeName(cleanName(name));
    await fsp.writeFile(path.join(MEDIA, n), Buffer.from(buf));
    return n;
  });
  handle('media:read', async (e, name) => fsp.readFile(mediaPath(name)));
  // Which of these library files are gone (e.g. a project opened without its Media folder)?
  handle('media:missing', async (e, names) => {
    const out = [];
    for (const n of Array.isArray(names) ? names : []) { try { await fsp.access(mediaPath(n)); } catch { out.push(n); } }
    return out;
  });
  // Relink: search a folder the operator picks for files with the missing names, and copy matches into the library.
  // Names match ignoring case and Lumen's " (2)" suffixes, so renamed copies are still found.
  handle('media:findIn', async (e, names) => {
    const { canceled, filePaths } = await askOpen({ title: 'Choose a folder to search for the missing files', properties: ['openDirectory'] });
    if (canceled || !filePaths?.[0]) return null;
    const key = n => path.basename(n, path.extname(n)).replace(/ \(\d+\)$/, '').toLowerCase() + path.extname(n).toLowerCase();
    const want = new Map((names || []).map(n => [key(n), n]));
    const found = {};
    let seen = 0;
    const walk = async (dir, depth) => {
      if (depth > 6 || seen > 50000 || Object.keys(found).length === want.size) return;
      for (const ent of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (ent.name.startsWith('.')) continue;
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) await walk(p, depth + 1);
        else if (ent.isFile() && ++seen && want.has(key(ent.name))) {
          const orig = want.get(key(ent.name));
          if (found[orig]) continue;
          const n = await freeName(cleanName(ent.name));
          await fsp.copyFile(p, path.join(MEDIA, n));
          found[orig] = n;
        }
      }
    };
    await walk(filePaths[0], 0);
    return { found, searched: seen };
  });
  handle('media:prune', async (e, keep) => {
    const used = new Set(Array.isArray(keep) ? keep : []);
    let n = 0, bytes = 0;
    for (const f of await fsp.readdir(MEDIA)) {
      if (used.has(f) || f.startsWith('.')) continue;
      const p = path.join(MEDIA, f), st = await fsp.stat(p);
      if (st.isFile()) { await fsp.unlink(p); n++; bytes += st.size; }
    }
    return { files: n, bytes };
  });
  handle('reveal', async (e, which) => {
    const p = which === 'media' ? MEDIA : which === 'backups' ? BACKUPS : revealable.has(which) ? which : null;
    if (!p) throw new Error('Not allowed');
    shell.openPath(p);
  });

  // YouTube
  handle('yt:check', async () => {
    const ytdlp = findBin('yt-dlp'), ffmpeg = findBin('ffmpeg');
    let version = null;
    if (ytdlp) version = (await run(ytdlp, ['--version']).catch(() => '')).trim() || null;
    const own = p => !!p && p.startsWith(TOOLS + path.sep);
    return { ytdlp: !!ytdlp, ffmpeg: !!ffmpeg, version, platform: process.platform, managed: own(ytdlp), managedFfmpeg: own(ffmpeg), updated: toolsState().updated || null };
  });
  // Lumen's own up-to-date yt-dlp (it takes priority over one installed elsewhere); ffmpeg is left as it is.
  handle('tools:installYt', async () => {
    installing ||= installTools(msg => getWin()?.webContents.send('tools:progress', msg), { ytOnly: true }).finally(() => { installing = null; });
    await installing;
    const bin = findBin('yt-dlp');
    return { version: bin ? (await run(bin, ['--version'], { timeout: 30000 })).trim() : '' };
  });
  handle('tools:install', async () => {
    installing ||= installTools(msg => getWin()?.webContents.send('tools:progress', msg)).finally(() => { installing = null; });
    return installing;
  });
  // Keep Lumen's own yt-dlp current (YouTube changes often break older versions). A Homebrew copy is left alone.
  handle('tools:update', async () => {
    const bin = findBin('yt-dlp');
    if (!bin || !bin.startsWith(TOOLS + path.sep)) return { managed: false };
    const out = await run(bin, ['-U'], { timeout: 120000 }).catch(e => e.message);
    const st = toolsState(); st.updated = Date.now();
    await fsp.writeFile(path.join(TOOLS, 'state.json'), JSON.stringify(st)).catch(() => {});
    const version = (await run(bin, ['--version']).catch(() => '')).trim();
    return { managed: true, version, changed: /Updated yt-dlp to/i.test(out), message: String(out).trim().split('\n').pop() };
  });
  // A video, or (a /playlist link, or { playlist: true }) a whole playlist: its name and the videos in it.
  handle('yt:info', async (e, url, opts = {}) => {
    if (!isYouTube(url)) throw new Error('That isn’t a YouTube link');
    const bin = findBin('yt-dlp'); if (!bin) throw new Error('yt-dlp is not installed');
    let list = null, plPage = false;
    try { const u = new URL(url); list = u.searchParams.get('list'); plPage = /^\/playlist\/?$/.test(u.pathname); } catch {}
    if (list && !/^[\w-]{2,64}$/.test(list)) list = null;
    if (list && (plPage || opts?.playlist)) {
      const j = JSON.parse(await run(bin, [...await jsArgs(), '-J', '--flat-playlist', '--yes-playlist', '--no-warnings', '--playlist-end', '500', 'https://www.youtube.com/playlist?list=' + list], { timeout: 180000 }));
      const entries = (j.entries || []).filter(x => x?.id && /^[\w-]{6,20}$/.test(x.id) && !/^\[(private|deleted)/i.test(x.title || ''))
        .map(x => ({ id: x.id, title: x.title || x.id, duration: x.duration || 0, url: 'https://www.youtube.com/watch?v=' + x.id }));
      if (!entries.length) throw new Error('That playlist is empty or private');
      return { playlist: true, id: list, title: j.title || 'YouTube playlist', uploader: j.uploader || j.channel || '', thumbnail: j.thumbnails?.at(-1)?.url || '', entries };
    }
    const j = JSON.parse(await run(bin, [...await jsArgs(), '-J', '--no-playlist', '--no-warnings', url], { timeout: 120000 }));
    const heights = [...new Set((j.formats || []).filter(f => f.vcodec && f.vcodec !== 'none' && f.height).map(f => f.height))].sort((a, b) => b - a);
    return { id: j.id, title: j.title, uploader: j.uploader || j.channel || '', duration: j.duration || 0, thumbnail: j.thumbnail || '', heights, live: !!j.is_live, list };
  });
  handle('yt:download', async (e, { url, kind, quality, job, id }) => { const js = await jsArgs(); return new Promise((resolve, reject) => {
    if (!isYouTube(url)) return reject(new Error('That isn’t a YouTube link'));
    const bin = findBin('yt-dlp'), ffmpeg = findBin('ffmpeg');
    if (!bin) return reject(new Error('yt-dlp is not installed'));
    if (!ffmpeg) return reject(new Error('ffmpeg is not installed'));
    const args = [...js, url, '--no-playlist', '--no-colors', '--newline', '--progress', '--no-mtime', '--windows-filenames',
      '--ffmpeg-location', ffmpeg, ...formatArgs(kind, quality),
      '--progress-template', 'download:LUMEN %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(info.format_id)s',
      '--print', 'after_move:LUMENFILE %(filepath)s',
      '-o', path.join(MEDIA, '%(title).90B [%(id)s].%(ext)s')];
    const child = spawn(bin, args, { windowsHide: true });
    jobs.set(job, child);
    let file = null, errTail = '', part = 0, lastFmt = '';
    const send = msg => getWin()?.webContents.send('yt:progress', { job, ...msg });
    const onLine = line => {
      let m;
      if ((m = /^LUMEN\s+([\d.]+)%\|([^|]*)\|([^|]*)\|(.*)$/.exec(line.trim()))) {
        if (m[4] !== lastFmt) { lastFmt = m[4]; part++; }
        send({ stage: 'download', pct: +m[1], speed: m[2].trim(), eta: m[3].trim(), part });
      } else if ((m = /^LUMENFILE (.+)$/.exec(line.trim()))) file = m[1];
      else if (/\[(Merger|ExtractAudio|VideoConvertor|FixupM3u8|FixupM4a)\]/.test(line)) send({ stage: 'process' });
    };
    let buf = '';
    child.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } });
    child.stderr.on('data', d => { errTail = (errTail + d).slice(-2000); });
    child.on('error', err => { jobs.delete(job); reject(err); });
    child.on('close', async code => {
      const cancelled = child.cancelled;
      jobs.delete(job);
      if (buf) onLine(buf);
      if (cancelled || code !== 0 || !file) {
        // Leave nothing half-downloaded behind.
        if (id) for (const f of await fsp.readdir(MEDIA).catch(() => [])) if (f.includes(`[${id}]`) && /\.(part|ytdl|temp|f\d+\.\w+)$|\.part-Frag/.test(f)) await fsp.unlink(path.join(MEDIA, f)).catch(() => {});
        return reject(new Error(cancelled ? 'Cancelled' : (errTail.trim().split('\n').filter(l => /ERROR/.test(l)).pop() || errTail.trim().split('\n').pop() || `yt-dlp exited with code ${code}`).replace(/^ERROR:\s*/, '')));
      }
      const st = await fsp.stat(file).catch(() => null);
      resolve({ file: path.basename(file), size: st?.size || 0 });
    });
  }); });
  handle('yt:cancel', async (e, job) => { const c = jobs.get(job); if (c) { c.cancelled = true; c.kill(process.platform === 'win32' ? undefined : 'SIGTERM'); } return !!c; });

  // anirdesh.com
  // Offline kirtans: every kirtan's words, saved compressed in one file (about 1–2 MB for all of them).
  const KFILE = path.join(DIR, 'kirtans.json.gz');
  let kcache = null;
  const kload = () => {
    if (kcache) return kcache;
    try { kcache = JSON.parse(zlib.gunzipSync(fs.readFileSync(KFILE)).toString('utf8')); } catch { kcache = {}; }
    return kcache;
  };
  let ksaveT = 0;
  const ksave = () => { clearTimeout(ksaveT); ksaveT = setTimeout(() => { try { const tmp = KFILE + '.tmp'; fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(kcache), { level: 9 })); fs.renameSync(tmp, KFILE); } catch {} }, 800); };
  handle('kirtan:cacheKeys', async () => Object.keys(kload()));
  handle('kirtan:cacheGet', async (e, key) => kload()[String(key)] || null);
  handle('kirtan:cachePut', async (e, entries) => {
    const c = kload();
    for (const x of Array.isArray(entries) ? entries.slice(0, 500) : []) if (x && typeof x.key === 'string' && x.key.length < 40) c[x.key] = x.value;
    ksave(); return Object.keys(c).length;
  });
  handle('kirtan:cacheAll', async () => kload());
  handle('kirtan:cacheSize', async () => { try { return fs.statSync(KFILE).size; } catch { return 0; } });

  handle('anirdesh:fetch', async (e, rel, form) => {
    if (typeof rel !== 'string' || !ANIRDESH_OK.test(rel)) throw new Error('Not allowed');
    const opts = form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: new URLSearchParams(form).toString() } : {};
    const r = await net.fetch(ANIRDESH + rel, opts);
    if (!r.ok) throw new Error(`anirdesh.com answered ${r.status}`);
    return r.text();
  });

  // Program files
  handle('program:save', async (e, text, suggested) => {
    await fsp.mkdir(DOCS, { recursive: true });
    const { canceled, filePath } = await askSave({ title: 'Save Program', defaultPath: path.join(DOCS, cleanName(suggested || 'Program') + '.lumen'), filters: [{ name: 'Lumen Program', extensions: ['lumen'] }] });
    if (canceled || !filePath) return null;
    await writeAtomic(filePath, text);
    revealable.add(path.dirname(filePath));
    return { path: filePath, folder: path.dirname(filePath) };
  });

  // Project folder: <Name>/program.lumen + <Name>/Media/… (+ optional <Name>.zip)
  handle('project:export', async (e, { name, program, files, blobs, zip, decks: deckIds }) => {
    await fsp.mkdir(DOCS, { recursive: true });
    const { canceled, filePath } = await askSave({ title: 'Export Project Folder', buttonLabel: 'Export', defaultPath: path.join(DOCS, cleanName(name || 'Lumen Project')), properties: ['createDirectory', 'showOverwriteConfirmation'] });
    if (canceled || !filePath) return null;
    const folder = filePath.replace(/\.lumen$/i, ''), mediaDir = path.join(folder, 'Media'), embDir = path.join(mediaDir, 'Embedded');
    await fsp.mkdir(embDir, { recursive: true });
    const missing = [];
    let bytes = 0;
    for (const f of files || []) {
      try { await copyInto(mediaPath(f), mediaDir); bytes += (await fsp.stat(path.join(mediaDir, f))).size; } catch { missing.push(f); }
    }
    for (const b of blobs || []) {
      if (!/^[\w-]{1,40}$/.test(b.id)) continue;
      const out = path.join(embDir, b.id + (EXT_FOR_TYPE[b.type] || '.bin'));
      await fsp.writeFile(out, Buffer.from(b.buffer)); bytes += b.buffer.byteLength;
    }
    if (!(blobs || []).length) await fsp.rmdir(embDir).catch(() => {});
    // HTML slide decks travel in Decks/<id>/.
    for (const id of deckIds || []) {
      const from = require('./decks').deckDir(id);
      if (from && fs.existsSync(from)) await fsp.cp(from, path.join(folder, 'Decks', id), { recursive: true });
    }
    await writeAtomic(path.join(folder, 'program.lumen'), program);
    await fsp.writeFile(path.join(folder, 'README.txt'), `This is a Lumen project.\n\nTo play it: open Lumen, choose File › Open Program or Project…, and pick this folder (or the .zip).\nEverything the program uses is in the Media folder.\n`, 'utf8');
    revealable.add(folder);
    let zipPath = null;
    if (zip) { zipPath = await zipFolder(folder); revealable.add(path.dirname(zipPath)); }
    return { folder, zip: zipPath, bytes, missing };
  });

  // Open a .lumen file, a project folder, or a zipped project. Media goes into this computer's library.
  handle('project:open', async () => {
    const { canceled, filePaths } = await askOpen({
      title: 'Open Program or Project', defaultPath: fs.existsSync(DOCS) ? DOCS : undefined,
      properties: ['openFile', 'openDirectory'], filters: [{ name: 'Lumen Program or Project', extensions: ['lumen', 'zip'] }],
    });
    if (canceled || !filePaths?.[0]) return null;
    let src = filePaths[0], tmp = null;
    if (/\.zip$/i.test(src)) { tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-')); await unzipTo(src, tmp); src = tmp; }
    try {
      const st = await fsp.stat(src);
      const progFile = st.isDirectory() ? await findProgramFile(src) : src;
      if (!progFile) throw new Error('No Lumen program found there');
      const program = await fsp.readFile(progFile, 'utf8');
      const mediaDir = path.join(path.dirname(progFile), 'Media'), renamed = {}, blobs = [];
      let copied = 0;
      for (const ent of await fsp.readdir(mediaDir, { withFileTypes: true }).catch(() => [])) {
        if (!ent.isFile() || ent.name.startsWith('.')) continue;
        const from = path.join(mediaDir, ent.name), here = path.join(MEDIA, ent.name);
        if (await sameFile(from, here)) continue; // already in this library
        const n = await freeName(ent.name);
        await fsp.copyFile(from, path.join(MEDIA, n)); copied++;
        if (n !== ent.name) renamed[ent.name] = n;
      }
      for (const ent of await fsp.readdir(path.join(mediaDir, 'Embedded'), { withFileTypes: true }).catch(() => [])) {
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        blobs.push({ id: path.basename(ent.name, ext), type: MIME[ext] || 'application/octet-stream', buffer: await fsp.readFile(path.join(mediaDir, 'Embedded', ent.name)) });
      }
      for (const ent of await fsp.readdir(path.join(path.dirname(progFile), 'Decks'), { withFileTypes: true }).catch(() => [])) {
        const to = ent.isDirectory() && require('./decks').deckDir(ent.name);
        if (to && !fs.existsSync(to)) await fsp.cp(path.join(path.dirname(progFile), 'Decks', ent.name), to, { recursive: true });
      }
      return { program, renamed, blobs, copied, from: path.basename(filePaths[0]) };
    } finally {
      if (tmp) fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// Where a library file lives on disk (for the presenter links, which check access first).
const mediaFilePath = n => mediaPath(n);

module.exports = { init, serveMedia, mediaFilePath };
