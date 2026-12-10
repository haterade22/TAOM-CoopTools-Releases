// node --test .github/scripts/   (Node 18+, no packages)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectReports, applyTally, serialize, parseJsonc, renderModsPage, renderListPage, coopStatusText, playersText, playedText, newestReport, parseForm, NOT_CHECKED, REPORT_FORM_URL } from './tally-mod-compat.mjs';

let number = 0;

/** An anonymous report as the worker files it (approved unless pending is passed). */
function anon(reporter, modId, result, mods = [], extra = {}) {
  number++;
  const list = mods.length ? '```\n' + mods.map(id => `${id} | 1.0`).join('\n') + '\n```' : '_No response_';
  return {
    number,
    user: { login: 'coodsz', type: 'User' },
    // One hour apart, so every report has a real date and a later one is newer.
    created_at: new Date(Date.UTC(2026, 9, 10, number)).toISOString(),
    updated_at: extra.updated_at,
    labels: [{ name: 'mod-compat' }, { name: 'mod-report' }, ...(extra.labels ?? []).map(name => ({ name }))],
    body: `<!-- coodsz-mod-report v1 -->\n### Mod id\n\n${modId}\n\n### Mod name\n\n${modId}\n\n### Result\n\n${result}\n\n### Works only with\n\n${extra.with ?? '_No response_'}\n\n${extra.versions ? `### Mod version\n\n${extra.versions[0]}\n\n### Coop version\n\n${extra.versions[1]}\n\n### Bannerlord version\n\n${extra.versions[2]}\n\n` : ''}### Mod list\n\n${list}\n\n### Reporter\n\n${reporter}\n`,
  };
}

/** A report from the GitHub issue form, as before. */
function form(login, modId, result) {
  number++;
  return {
    number, user: { login, type: 'User' }, created_at: '2026-10-01T00:00:00Z', labels: [{ name: 'mod-compat' }],
    body: `### Mod id\n\n${modId}\n\n### Result\n\n${result}\n\n### Coop version\n\nv0.1.6\n`,
  };
}

const tally = (mods, issues) => {
  const { reports, skipped } = collectReports(issues);
  applyTally(mods, reports);
  return { mods, skipped };
};

test('pending reports do not count until Coodsz removes the label', () => {
  const { mods, skipped } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [anon('anon-aaaaaaaa', 'A', 'works', [], { labels: ['pending'] })]);
  assert.equal(mods[0].works, 0);
  assert.equal(skipped[0][1], 'pending');
});

test('one anonymous reporter counts once per mod, the latest vote wins', () => {
  const issues = [
    anon('anon-aaaaaaaa', 'A', 'works'),
    anon('anon-aaaaaaaa', 'A', 'broken'),
    anon('anon-bbbbbbbb', 'A', 'works'),
  ];
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], issues);
  assert.deepEqual([mods[0].works, mods[0].broken], [1, 1]);
});

test('approving an older version report later does not beat a newer vote', () => {
  // The 1.0 report is filed first, then 1.1 (a new issue, since the worker keeps one per version).
  // Coodsz removes pending from the 1.0 issue last, which bumps its updated_at.
  const older = anon('anon-cccccccc', 'B', 'broken', [], { updated_at: '2026-12-01T00:00:00Z' });
  const newer = anon('anon-cccccccc', 'B', 'works', [], { updated_at: '2026-11-01T00:00:00Z' });
  const { mods } = tally([{ id: 'B', status: 'Unknown', works: 0, broken: 0 }], [older, newer]);
  assert.deepEqual([mods[0].works, mods[0].broken], [1, 0]);
});

test('a reporter line only counts on worker issues; a form issue goes by its login', () => {
  const fake = anon('anon-cccccccc', 'A', 'works');
  fake.labels = [{ name: 'mod-compat' }];
  fake.user = { login: 'someone', type: 'User' };
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [fake, form('someone', 'A', 'works')]);
  assert.equal(mods[0].works, 1, 'the same login twice is one vote');
});

test('mod lists give tested with, conflicts and works only with', () => {
  const issues = [
    anon('anon-00000001', 'A', 'works', ['Bannerlord.Harmony', 'A', 'B', 'C']),
    anon('anon-00000002', 'A', 'works', ['A', 'B']),
    anon('anon-00000003', 'A', 'broken', ['A', 'X', 'B']),
    anon('anon-00000004', 'A', 'broken', ['A', 'X']),
    anon('anon-00000005', 'A', 'works-only-with', ['A', 'B'], { with: 'B' }),
    anon('anon-00000006', 'D', 'broken', ['D', 'X']),
    anon('anon-00000007', 'D', 'broken', ['D', 'X']),
  ];
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }, { id: 'D', status: 'Unknown', works: 0, broken: 0 }], issues);
  const a = mods.find(m => m.id === 'A');
  assert.deepEqual([a.works, a.broken], [3, 2], 'works only with counts as works');
  assert.deepEqual(a.testedWith, ['B', 'C'], 'Harmony and the mod itself are left out');
  assert.deepEqual(a.conflicts, ['X'], 'X was in two broken lists and no works list; B was in a works list too');
  assert.deepEqual(a.needs, ['B']);
  const d = mods.find(m => m.id === 'D');
  assert.equal(d.conflicts, undefined, 'a mod nobody got working has no conflicts to blame');
});

test('TAOM reports are left for the hand kept TAOM list', () => {
  const { mods, skipped } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [anon('anon-aaaaaaaa', 'A', 'works', [], { labels: ['taom'] })]);
  assert.equal(mods[0].works, 0);
  assert.equal(skipped[0][1], 'TAOM report');
});

test('form reports still count as before and an old list keeps its shape', () => {
  const original = '{\n  // comment\n  "mods": [\n    { "id": "A", "name": "A", "status": "Unknown", "works": 0, "broken": 0 }\n  ]\n}\n';
  const doc = parseJsonc(original);
  const issues = [form('p1', 'A', 'works'), form('p2', 'A', 'works'), form('p3', 'A', 'works')];
  const { reports } = collectReports(issues);
  applyTally(doc.mods, reports);
  assert.equal(doc.mods[0].status, 'Works');
  const text = serialize(original, doc.mods);
  assert.ok(!text.includes('testedWith') && !text.includes('conflicts') && !text.includes('needs'), 'no empty new fields');
  assert.ok(text.startsWith('{\n  // comment'));
});

test('the tally is the same when run twice', () => {
  const issues = [anon('anon-00000001', 'A', 'works', ['A', 'B']), anon('anon-00000002', 'A', 'works', ['A', 'C'])];
  const once = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], issues).mods;
  const twice = tally(structuredClone(once), issues).mods;
  assert.deepEqual(twice, once);
});

test('AD1259 reports are left out of the count like the TAOM ones', () => {
  const { mods, skipped } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [anon('anon-aaaaaaaa', 'A', 'broken', [], { labels: ['ad1259'] })]);
  assert.equal(mods[0].broken, 0);
  assert.equal(skipped[0][1], 'AD1259 report');
});

test('Burning Empires reports filed here by mistake are left out of the count too', () => {
  const { mods, skipped } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [anon('anon-bbbbbbbb', 'A', 'broken', [], { labels: ['be'] })]);
  assert.equal(mods[0].broken, 0);
  assert.equal(skipped[0][1], 'Burning Empires report');
});

test('Realm of Thrones reports filed here by mistake are left out of the count too', () => {
  const { mods, skipped } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], [anon('anon-bbbbbbbb', 'A', 'broken', [], { labels: ['rot'] })]);
  assert.equal(mods[0].broken, 0);
  assert.equal(skipped[0][1], 'Realm of Thrones report');
});

test('client only reports and the day of the newest report are kept next to the counts, never moving the status', () => {
  const issues = [form('p1', 'A', 'client-only'), form('p2', 'A', 'client-only'), form('p3', 'A', 'client-only'), anon('anon-aaaaaaaa', 'A', 'works')];
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }, { id: 'B', status: 'Unknown', works: 0, broken: 0 }], issues);
  const [a, b] = mods;
  assert.deepEqual([a.status, a.works, a.broken, a.clientOnly], ['Unknown', 1, 0, 3]);
  assert.equal(a.lastReport, issues[3].created_at.slice(0, 10));
  assert.ok(!('clientOnly' in b) && !('lastReport' in b), 'nothing for a mod nobody reported');
  const text = serialize('{\n  "mods": [\n  ]\n}\n', mods);
  assert.match(text, /"works": 1, "broken": 0, "clientOnly": 3, "lastReport": "2026-10-\d\d" \}/);
  // Once the reports drop out, both fields go away again.
  const cleared = tally(mods, []).mods;
  assert.ok(!('clientOnly' in cleared[0]) && !('lastReport' in cleared[0]));
});

const page = mods => renderModsPage({ mods });
// The rows of the mod tables (each starts with a "| Mod |" header), without header and separator lines.
const rowsOf = text => {
  const rows = [];
  let inTable = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('| Mod |')) inTable = true;
    else if (!line.startsWith('|')) inTable = false;
    else if (inTable && !line.startsWith('| --')) rows.push(line);
  }
  return rows;
};
// The heading of each mod table, in page order.
const sectionsOf = text => text.split('\n').filter(l => l.startsWith('## ')).map(l => l.slice(3));

test('MODS.md has one table per status, with links, player counts, the played on versions and the Coop version Coodsz checked', () => {
  const text = page([
    { id: 'Z', name: 'Zed', status: 'Unknown', works: 1, broken: 1, lastReport: '2026-10-20' },
    { id: 'Fix', name: 'Fixer', status: 'Works', coop: 'v0.1.6', note: 'Works with issues. Remove the Assets folder.', works: 0, broken: 0 },
    { id: 'Bad', name: 'Bad Mod', status: 'Broken', coop: '0.1.5', note: 'Crashes on join.', workshop: '', nexus: 4600, works: 0, broken: 2 },
    { id: 'Good', name: 'Good Mod', status: 'Works', coop: 'v0.1.8', workshop: '2880158010', works: 3, broken: 0, clientOnly: 1, lastReport: '2026-10-21', played: { mod: '1.2', coop: 'v0.1.8', game: 'v1.5.7' } },
    { id: 'Crowd', name: 'Crowd Pick', status: 'Works', works: 4, broken: 0 },
    { id: 'One', name: 'One Vote', status: 'Unknown', works: 1, broken: 0, played: { coop: 'v0.1.8' } },
    { id: 'Crowd.Bad', name: 'Crowd Bad', status: 'Broken', works: 0, broken: 3 },
    { id: 'Looks', name: 'Looks', status: 'ClientOnly', coop: 'v0.1.6', works: 0, broken: 0 },
    { id: 'Old', name: 'Old Pin', status: 'Unknown', coop: 'v0.1.5', works: 2, broken: 0 },
    { id: 'Alpha', name: 'Alpha', status: 'Unknown', works: 0, broken: 0, idGuess: true },
  ]);
  assert.deepEqual(sectionsOf(text), ['Setup', 'Statuses', 'Works', 'Works with issues', 'Client only', 'Reported working', 'Reported broken', 'Broken', NOT_CHECKED, 'How to report a mod']);
  assert.deepEqual(rowsOf(text), [
    '| [Good Mod](https://steamcommunity.com/sharedfiles/filedetails/?id=2880158010) | 3 works, 0 broken, 1 client only<br>last 2026-10-21 | Mod v1.2<br>Coop v0.1.8<br>Bannerlord v1.5.7 | Coop v0.1.8 |  |',
    '| Fixer |  |  | Coop v0.1.6 | Works with issues. Remove the Assets folder. |',
    '| Looks |  |  | Coop v0.1.6 |  |',
    '| Crowd Pick | 4 works, 0 broken |  |  |  |',
    '| Old Pin | 2 works, 0 broken |  |  |  |',
    '| One Vote | 1 works, 0 broken | Coop v0.1.8 |  |  |',
    '| Crowd Bad | 0 works, 3 broken |  |  |  |',
    '| [Bad Mod](https://www.nexusmods.com/mountandblade2bannerlord/mods/4600) | 0 works, 2 broken |  | Coop v0.1.5 | Crashes on join. |',
    '| Alpha |  |  |  |  |',
    '| Zed | 1 works, 1 broken<br>last 2026-10-20 |  |  |  |',
  ]);
  assert.match(text, /^# Coop and Friends mod list/);
  assert.match(text, /\| \*\*Bannerlord\*\* \| v1\.5\.7 \|/);
  assert.match(text, /\| \[Reported working\]\(#reported-working\) \| 3 \| /);
  assert.match(text, /\| Mod \| Players \| Played on \| Checked by Coodsz \| Note \|\n\| --- \| --- \| --- \| --- \| --- \|/);
  assert.ok(text.includes(`[report form](${REPORT_FORM_URL})`));
  assert.ok(text.includes('Report a mod'));
  assert.ok(text.includes('**Played on** is the mod, Coop and Bannerlord version of the newest report.'));
  assert.ok(text.endsWith('10 mods.\n'));
});

test('the status words: Coodsz\'s verdict for hand kept entries, any lead in the player reports for the rest', () => {
  assert.equal(coopStatusText({ status: 'Works', works: 3, broken: 0 }), 'Reported working');
  assert.equal(coopStatusText({ status: 'Unknown', works: 1, broken: 0 }), 'Reported working', 'one more works than broken is enough on the page');
  assert.equal(coopStatusText({ status: 'Unknown', works: 1, broken: 2 }), 'Reported broken');
  assert.equal(coopStatusText({ status: 'Works', works: 2, broken: 2 }), NOT_CHECKED, 'even reports say nothing');
  assert.equal(coopStatusText({ status: 'Works', coop: ' ', works: 1, broken: 0 }), 'Reported working', 'an empty coop is not hand kept');
  assert.equal(coopStatusText({ status: 'Works', coop: 'v0.1.6', note: 'works with issues. x' }), 'Works with issues');
  assert.equal(coopStatusText({ status: 'Unknown', coop: 'v0.1.5', works: 5, broken: 0 }), 'Reported working', 'a hand kept Unknown shows the reports on the page');
  assert.equal(coopStatusText({ status: 'Broken', coop: 'v0.1.6', works: 5, broken: 0 }), 'Broken', 'a hand verdict never follows the reports');
  assert.equal(coopStatusText({ status: 'Odd' }), NOT_CHECKED);
  assert.equal(coopStatusText({}), NOT_CHECKED);
});

test('the players and played on cells', () => {
  assert.equal(playersText({ works: 0, broken: 0 }), '');
  assert.equal(playersText({ works: 0, broken: 0, clientOnly: 2 }), '0 works, 0 broken, 2 client only');
  assert.equal(playersText({ works: 2, broken: 1, lastReport: '2026-12-01' }), '2 works, 1 broken<br>last 2026-12-01');
  assert.equal(playersText({ works: 2, broken: 1, lastReport: 'soon' }), '2 works, 1 broken');
  assert.equal(playedText(undefined), '');
  assert.equal(playedText('v0.1.8'), '');
  assert.equal(playedText({ mod: '2.1.0', coop: 'v0.1.9-nightly', game: '1.5.7' }), 'Mod v2.1.0<br>Coop v0.1.9-nightly<br>Bannerlord v1.5.7');
  assert.equal(playedText({ mod: 'e1.5.2', coop: '<b>' }), 'Mod e1.5.2', 'text that is not a version is left out');
  assert.equal(playedText({ mod: '8.8.8.8', coop: 'v0.1.8 Bob', game: '76561198000000000' }), '', 'a saved address, name or Steam ID never shows');
});

test('the tally keeps the versions of the newest counted report and drops odd ones', () => {
  const issues = [
    anon('anon-aaaaaaaa', 'A', 'works', [], { versions: ['1.0', 'v0.1.7', 'v1.4.8'] }),
    anon('anon-bbbbbbbb', 'A', 'broken', [], { versions: ['2.0', 'v0.1.8', 'see <a href=x>'] }),
    anon('anon-cccccccc', 'B', 'works'),
  ];
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }, { id: 'B', status: 'Unknown', works: 0, broken: 0 }], issues);
  assert.deepEqual(mods.find(m => m.id === 'A').played, { mod: '2.0', coop: 'v0.1.8' });
  assert.ok(!('played' in mods.find(m => m.id === 'B')), 'a report without versions leaves nothing');
  assert.match(serialize('{\n  "mods": [\n  ]\n}\n', mods), /"lastReport": "2026-10-\d\d", "played": \{"mod":"2\.0","coop":"v0\.1\.8"\} \}/);
  assert.ok(!('played' in tally(mods, []).mods[0]), 'it goes away when the reports drop out');
  assert.deepEqual(newestReport([]), { lastReport: undefined, played: undefined });
  assert.deepEqual(newestReport([{ number: 1, created: '2026-11-01T05:00:00Z', version: 'x'.repeat(41), coop: 'v0.1.8', game: '76561198000000000' }]),
    { lastReport: '2026-11-01', played: { coop: 'v0.1.8' } }, 'too long text and a Steam ID are dropped');
});

test('a player\'s newer report without versions replaces their older one with versions', () => {
  const issues = [
    anon('anon-aaaaaaaa', 'A', 'works', [], { versions: ['1.0', 'v0.1.7', 'v1.4.8'] }),
    anon('anon-aaaaaaaa', 'A', 'broken'),
  ];
  const { mods } = tally([{ id: 'A', status: 'Unknown', works: 0, broken: 0 }], issues);
  assert.equal(mods[0].broken, 1);
  assert.ok(!('played' in mods[0]));
});

test('a hand kept Unknown stays Unknown in the tools and shows the reports on the page', () => {
  const issues = ['anon-aaaaaaaa', 'anon-bbbbbbbb', 'anon-cccccccc'].map(r => anon(r, 'P', 'works'));
  const { mods } = tally([{ id: 'P', name: 'Pinned', status: 'Unknown', coop: 'v0.1.5', works: 0, broken: 0 }], issues);
  assert.equal(mods[0].status, 'Unknown');
  const text = page(mods);
  assert.deepEqual(sectionsOf(text).filter(s => s !== 'Setup' && s !== 'Statuses' && s !== 'How to report a mod'), ['Reported working']);
  assert.ok(!text.includes('Checked by Coodsz |'), 'no Checked column, the Coop version only locks the status');
});

test('a hand verdict keeps its status and checked version while newer reports show what players played', () => {
  const issues = ['anon-aaaaaaaa', 'anon-bbbbbbbb', 'anon-cccccccc'].map(r => anon(r, 'H', 'works', [], { versions: ['3.0', 'v0.1.8', 'v1.5.7'] }));
  const { mods } = tally([{ id: 'H', name: 'Held', status: 'Broken', coop: 'v0.1.6', works: 0, broken: 0 }], issues);
  const saved = parseJsonc(serialize('{\n  "mods": [\n  ]\n}\n', mods)).mods[0];
  assert.equal(saved.status, 'Broken');
  assert.equal(saved.works, 3);
  assert.deepEqual(saved.played, { mod: '3.0', coop: 'v0.1.8', game: 'v1.5.7' });
  const text = page([saved]);
  assert.deepEqual(sectionsOf(text).filter(s => !['Setup', 'Statuses', 'How to report a mod'].includes(s)), ['Broken']);
  assert.deepEqual(rowsOf(text), [`| Held | 3 works, 0 broken<br>last ${saved.lastReport} | Mod v3.0<br>Coop v0.1.8<br>Bannerlord v1.5.7 | Coop v0.1.6 |  |`]);
});

test('every report form ends with What happened, where parseForm stops', () => {
  for (const dir of ['']) {
    const form = fs.readFileSync(fileURLToPath(new URL(`../../${dir}.github/ISSUE_TEMPLATE/mod-compat.yml`, import.meta.url)), 'utf8');
    const labels = [...form.matchAll(/^\s+label:\s*(.+)$/gm)].map(m => m[1].trim());
    assert.equal(labels.at(-1), 'What happened?', `${dir || 'root'} form`);
  }
});

test('a row whose status has no table stops the page instead of going missing', () => {
  assert.throws(() => renderListPage({ title: 'T', about: [], setup: [], statuses: [['Works', 'w']], rows: [{ status: 'Gone', mod: 'M' }], report: [] }), /no table for the status "Gone"/);
});

test('the newest report is the one filed last, and the higher issue number breaks a tie', () => {
  const older = { number: 9, created: '2026-11-01T00:00:00Z', coop: 'v0.1.7' };
  const newer = { number: 3, created: '2026-11-02T00:00:00Z', coop: 'v0.1.8' };
  assert.deepEqual(newestReport([older, newer]).played, { coop: 'v0.1.8' });
  assert.deepEqual(newestReport([newer, older]).played, { coop: 'v0.1.8' });
  assert.equal(newestReport([newer, older]).lastReport, '2026-11-02');
  const tie = { number: 4, created: newer.created, coop: 'v0.1.9' };
  assert.deepEqual(newestReport([tie, newer]).played, { coop: 'v0.1.9' });
  assert.deepEqual(newestReport([newer, tie]).played, { coop: 'v0.1.9' }, 'in either order');
});

test('only text that reads like a version shows as played', () => {
  const played = v => newestReport([{ number: 1, created: '2026-11-01T00:00:00Z', version: v }]).played?.mod;
  for (const ok of ['1.2', 'v0.1.8', 'e1.5.2', 'V2.0.1-beta']) assert.equal(played(ok), ok);
  for (const no of ['John Smith', 'DESKTOP-ABC123', '76561198000000000', '76561200123456789', 'v0.1 76561200123456789', '1 Bob', 'v0.1.8 Bob', 'V2.0.1 beta', '0.1.9 nightly 2026-11-27', '12', '192.168.1.10', '8.8.8.8', '1.2.3.4', '2.4.2.248', '']) assert.equal(played(no), undefined, no);
});

test('headings pasted into What happened are not answers', () => {
  const body = '### Mod id\n\nA\n\n### Result\n\nWorks\n\n### Coop version\n\nv0.1.8\n\n### Bannerlord version\n\nv1.5.7\n\n### What happened?\n\nSee my log\n### Bannerlord version\nv9.9.9\n### Coop version\nfake';
  const f = parseForm(body);
  assert.equal(f.game, 'v1.5.7');
  assert.equal(f.coop, 'v0.1.8');
  assert.equal(f.result, 'Works');
  const missing = parseForm('### Mod id\n\nA\n\n### Result\n\nWorks\n\n### What happened?\n\n### Bannerlord version\nv9.9.9');
  assert.equal(missing.game, undefined, 'a missing answer is not filled from the pasted text');
});

test('renderListPage leaves out columns no row fills and statuses with no mods have no table', () => {
  const text = renderListPage({
    title: 'T', about: ['About.'], setup: [['Bannerlord', 'v1.5.7'], ['Coop', '']], statuses: [['Works', 'w'], ['Broken', 'b']],
    rows: [{ status: 'Works', mod: 'M', version: '', players: '', played: '', checked: '', note: 'n' }], report: ['Report.'], updated: '2026-12-01',
  });
  assert.ok(text.includes('| Mod | Note |\n| --- | --- |\n| M | n |'));
  assert.ok(!text.includes('**Coop**'), 'a setup row without a value is left out');
  assert.ok(text.includes('| Broken | 0 | b |') && !text.includes('## Broken'));
  assert.ok(!text.includes('**Players**') && !text.includes('**Played on**'), 'the legend only names columns the page shows');
  assert.ok(text.endsWith('1 mods. List updated 2026-12-01.\n'));
});

test('names and notes cannot break the MODS.md table or add HTML', () => {
  const text = page([{ id: 'x', name: 'A | B [c] <script>', status: 'Broken', coop: 'v0.1.6', workshop: '12', note: 'n <b>\nnext' }]);
  assert.deepEqual(rowsOf(text), ['| [A \\| B \\[c\\] &lt;script>](https://steamcommunity.com/sharedfiles/filedetails/?id=12) | Coop v0.1.6 | n &lt;b> next |']);
});

test('the shipped list renders a row for every entry, and the tally keeps its comment block', () => {
  const path = fileURLToPath(new URL('../../compat-list/mods.json', import.meta.url));
  const original = fs.readFileSync(path, 'utf8');
  const doc = parseJsonc(original);
  assert.equal(rowsOf(renderModsPage(doc)).length, doc.mods.length);
  applyTally(doc.mods, []);
  const text = serialize(original, doc.mods);
  assert.ok(text.startsWith(original.slice(0, original.indexOf('"mods"'))));
  assert.equal(parseJsonc(text).mods.length, parseJsonc(original).mods.length);
});

test('reported ids and names that look like web addresses do not become links on MODS.md', () => {
  const issues = [anon('anon-aaaaaaaa', 'www.scam-site.example', 'works'), anon('anon-bbbbbbbb', 'WWW.Other.example', 'broken')];
  const { mods } = tally([{ id: 'Real', name: 'Real Mod', status: 'Works', coop: 'v0.1.6', workshop: '12', works: 0, broken: 0 }], issues);
  const rows = rowsOf(page(mods));
  assert.ok(rows.includes('| [Real Mod](https://steamcommunity.com/sharedfiles/filedetails/?id=12) |  | Coop v0.1.6 |  |'), 'a hand link stays a link');
  assert.ok(rows.some(r => r.startsWith('| www\\.scam-site.example | 1 works')));
  assert.ok(rows.some(r => r.startsWith('| WWW\\.Other.example |')));
  assert.ok(rows.every(r => !/(^|[\s|(])www\./i.test(r)), 'no bare www. left');
  assert.equal(rowsOf(page([{ id: 'x', status: 'Unknown', note: 'see https://evil.example now' }]))[0], '| x | see https:\\/\\/evil.example now |');
});
