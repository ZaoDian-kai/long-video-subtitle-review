'use strict';

const $ = id => document.getElementById(id);
const report = JSON.parse($('review-data').textContent);
const rules = report.rules;
const han = new RegExp(rules.han, 'u');
const eachHan = new RegExp(rules.han, 'gu');
const hanSpace = new RegExp('(?<=' + rules.han + ')[^\\S\\r\\n]+|[^\\S\\r\\n]+(?=' + rules.han + ')', 'gu');
const stutter = new RegExp(rules.stutter, 'u');
const englishWord = /\b[A-Za-z]+(?:['-][A-Za-z]+)*\b/g;
const glossOrParen = new RegExp(rules.glossOrParen, 'gu');
const editor = $('editor');
const groups = [];
let editing = null;
let matches = [];
let matchIndex = -1;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, action) {
  const element = node('button', label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function stamp(ms) {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor(ms / 60000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return [hours, minutes, seconds].map(part => String(part).padStart(2, '0')).join(':')
    + ',' + String(ms % 1000).padStart(3, '0');
}

function span(cue) {
  return stamp(cue.start) + ' – ' + stamp(cue.end);
}

function normalize(text) {
  // Apply the same display cleanup as deliver.py, including technical punctuation.
  const punctuation = { '．': '.', '，': ',', '：': ':', '、': ' ' };
  const source = text.replace(/\r\n?/g, '\n').replace(/(?<=[A-Za-z])’(?=[A-Za-z])/g, "'")
    .replace(glossOrParen, (match, meaning) => {
      if (meaning === undefined) return '';
      return han.test(meaning) ? '（' + meaning.trim() + '）' : match.replace(/[()（）]/g, '');
    })
    .replace(/[．，：、]/g, mark => punctuation[mark]);
  const characters = source.split('').filter(char => !rules.sentencePunctuation.includes(char)).join('');
  const keep = new Set();
  for (const match of characters.matchAll(new RegExp(rules.variantOrDecimal, 'gu'))) {
    for (let i = match.index; i < match.index + match[0].length; i++) keep.add(i);
  }
  for (const pattern of [new RegExp(rules.internalComma, 'giu'), /(?<=\d):(?=\d)/g]) {
    for (const match of characters.matchAll(pattern)) keep.add(match.index);
  }
  const clean = characters.split('').map((char, i) => {
    if (!'.,:'.includes(char) || keep.has(i)) return char;
    return /^[A-Za-z0-9%]{2}$/.test((characters[i - 1] || '') + (characters[i + 1] || '')) ? ' ' : '';
  }).join('');
  return clean.split('\n').map(line => line.trim().replace(/[ \t]+/g, ' ').replace(hanSpace, ''))
    .filter(Boolean).join('\n');
}

function textIssue(text) {
  if (!text.trim()) return '请输入要保留的字幕。';
  const lines = text.split('\n');
  if (lines.length > 1 && !(lines.length === 2 && !han.test(lines[0])
    && (lines[0].match(englishWord) || []).length >= 2 && han.test(lines[1]))) {
    return '普通字幕须单行。英文长句可用英文在上、中文在下的双行。';
  }
  for (const line of lines) {
    const count = (line.match(eachHan) || []).length;
    if (count > rules.maxHan) return '当前一行有 ' + count + ' 个汉字，最多 ' + rules.maxHan + ' 个。';
    if (stutter.test(line)) return '请检查字幕中的明显口吃重字。';
  }
  return '';
}

function stateKey(video) {return video.storageKey + ':review-2';}

function unpackState(video, source = {}) {
  const raw = source && typeof source === 'object' ? source : {};
  const edits = new Map();
  const confirmed = new Set();
  const deferred = new Set();
  const validIndex = (index,total) => Number.isInteger(index) && index >= 0 && index < total;
  for (const [index,text] of Object.entries(raw.edits || {})) {
    const cue = Number(index);
    if (validIndex(cue,video.cues.length) && typeof text === 'string' && !textIssue(text)) edits.set(cue,text);
  }
  if (Array.isArray(raw.confirmed)) for (const i of raw.confirmed) {
    if (validIndex(i,video.pending.length)) confirmed.add(i);
  }
  if (Array.isArray(raw.deferred)) for (const i of raw.deferred) {
    if (validIndex(i,video.cues.length)) deferred.add(i);
  }
  return {edits,confirmed,deferred,available:true};
}

function loadState(video) {
  const initial = report.initialStates?.[video.storageKey];
  try {
    const stored = localStorage.getItem(stateKey(video)) ?? localStorage.getItem(video.storageKey);
    return unpackState(video, stored ? JSON.parse(stored) : initial);
  } catch {
    return {...unpackState(video,initial),available:false};
  }
}

function serializeState(state) {
  return {edits:Object.fromEntries(state.edits),confirmed:[...state.confirmed],deferred:[...state.deferred]};
}

function persistState(group, announce = true) {
  try {
    localStorage.setItem(stateKey(group.video), JSON.stringify(serializeState(group.state)));
    group.state.available = true;
    if (announce) showStorage(group,'字幕修改已保存。');
    return true;
  } catch {
    group.state.available = false;
    if (announce) showStorage(group,'无法持久保存。关闭页面前请下载进度。',true);
    return false;
  }
}

function current(group, index) {
  return group.state.edits.get(index) ?? group.video.cues[index].text;
}

function showStorage(group, text, error = false) {
  group.storage.textContent = text;
  group.storage.classList.toggle('error', error);
}

function saveState(group, cue, text, item) {
  // Use the latest saved progress so another open copy's confirmed items are retained.
  const latest = loadState(group.video);
  if (latest.available && group.state.available) group.state = latest;
  const state = group.state;
  if (cue !== null) {
    if (text === group.video.cues[cue].text) state.edits.delete(cue);
    else state.edits.set(cue, text);
  }
  if (item !== null) state.confirmed.add(item);
  persistState(group);
  refresh(group);
}

function defer(group,index) {
  trackCue(group,index);
  const latest = loadState(group.video);
  if (latest.available && group.state.available) group.state = latest;
  const deferred = group.state.deferred;
  if (deferred.has(index)) deferred.delete(index);
  else deferred.add(index);
  persistState(group);
  refresh(group);
}

function edit(group, cue, item = null) {
  editing = { group, cue, item };
  trackCue(group,cue);
  $('edit-audio-status').textContent = '';
  const subtitle = group.video.cues[cue];
  $('edit-time').textContent = '第 ' + (cue + 1) + ' 条 · ' + span(subtitle);
  $('edit-context').textContent = item === null ? '' : group.video.pending[item].reason;
  $('edit-text').value = current(group, cue);
  $('edit-save').textContent = item === null ? '保存编辑' : '保存并确认';
  $('edit-error').textContent = '';
  editor.showModal();
  $('edit-text').focus();
}

$('edit-form').addEventListener('submit', event => {
  event.preventDefault();
  const { group, cue, item } = editing;
  const text = normalize($('edit-text').value);
  const issue = textIssue(text);
  if (issue) {
    $('edit-error').textContent = issue;
    $('edit-text').focus();
    return;
  }
  saveState(group, cue, text, item);
  editor.close();
});
$('edit-cancel').addEventListener('click', () => editor.close());

function priorityCard(group, item, index) {
  const card = node('article', undefined, 'review-card');
  const cueIndex = item.cue === null ? null : item.cue - 1;
  const label = node('strong', undefined, 'issue');
  const time = node('span', ' · ' + group.video.id + ' · ' + item.time
    + (cueIndex === null ? '' : ' · 第 ' + item.cue + ' 条'), 'time');
  const head = node('p');
  head.append(label, time);
  const original = node('div');
  original.append(node('small', '原字幕或疑点'), node('p', item.original, 'caption'));
  const candidate = node('div');
  const value = node('p', undefined, 'caption');
  candidate.append(node('small', '当前字幕'), value);
  const pair = node('div', undefined, 'pair');
  pair.append(original, candidate);
  const actions = node('div', undefined, 'actions');
  if (cueIndex !== null) actions.append(button('输入正确字幕', () => edit(group, cueIndex, index)), button('听原声', () => listen(group,cueIndex)));
  const confirm = button(cueIndex === null ? '确认已核对' : '确认当前字幕',
    () => saveState(group, null, null, index));
  actions.append(confirm);
  card.append(head, pair, node('p', item.reason, 'reason'));
  if (item.evidence) card.append(node('small', item.evidence, 'reason'));
  card.append(actions);
  return { card, label, value, confirm, cueIndex };
}

function originalCell(records, sourceLines, fallback) {
  const cell = node('td');
  if (sourceLines) cell.append(node('small', '原 TXT 第 ' + sourceLines + ' 行'));
  for (const record of records) {
    const text = node('div', undefined, 'caption');
    if (record.number !== null) text.append(node('small', '原第 ' + record.number + ' 条'));
    text.append(document.createTextNode(record.text));
    cell.append(text);
  }
  if (!records.length) cell.append(node('span', fallback, 'muted'));
  return cell;
}

function subtitleRow(group, cue, index) {
  const row = node('tr');
  row.dataset.video = group.video.id;
  row.dataset.cue = String(index);
  const time = node('td', undefined, 'time');
  time.append(node('small', '第 ' + (index + 1) + ' 条'), node('div', stamp(cue.start)), node('div', stamp(cue.end)));
  const revision = group.video.revisions[cue.revision];
  const original = originalCell(revision?.before || [{ number: null, text: cue.text }],
    revision?.sourceLines || '', '原稿无此条');
  const value = node('td', undefined, 'caption');
  const explanation = node('td', undefined, 'reason');
  explanation.append(node('div', revision?.reason || ''));
  if (revision?.evidence) explanation.append(node('small', revision.evidence));
  const manual = node('small');
  const status = node('small', undefined, 'status');
  explanation.append(manual, status);
  const actions = node('td');
  const actionList = node('div',undefined,'row-actions');
  const editButton = button('编辑', () => edit(group, index));
  editButton.setAttribute('aria-label', '编辑第 ' + (index + 1) + ' 条');
  const pendingButton = button('待定',() => defer(group,index));
  const listenButton = button('听原声',() => listen(group,index));
  listenButton.setAttribute('aria-label','听第 ' + (index + 1) + ' 条原声');
  actionList.append(editButton,pendingButton,listenButton);
  actions.append(actionList);
  row.append(time, original, value, explanation, actions);
  return { row, value, manual, status, pendingButton, baseRevised: Boolean(revision), index };
}

function removedRow(group, removed) {
  const revision = group.video.revisions[removed.revision];
  const row = node('tr', undefined, 'revised');
  const time = node('td', undefined, 'time');
  const [start, end] = removed.time.split(' – ');
  time.append(node('small', '原条目'), node('div', start), node('div', end));
  const explanation = node('td', revision.reason, 'reason');
  if (revision.evidence) explanation.append(node('small', revision.evidence));
  row.append(time, originalCell(revision.before, revision.sourceLines, '—'),
    node('td', '已删除', 'muted'), explanation, node('td'));
  return { row, index: null };
}

function createGroup(video) {
  const section = node('article', undefined, 'video');
  const title = node('h3', video.id + '　' + video.title);
  const head = node('div', undefined, 'video-head');
  const actions = node('div', undefined, 'actions');
  const storage = node('p', undefined, 'message muted');
  const message = node('p', undefined, 'message');
  storage.setAttribute('role', 'status');
  message.setAttribute('role', 'status');
  const state = loadState(video);
  const group = { video, section, storage, message, state };
  const exportButton = button('导出完整 SRT', () => exportSrt(group));
  exportButton.classList.add('primary');
  const gate = node('small');
  actions.append(exportButton, gate);
  head.append(title, actions);
  const first = video.cues[0];
  const last = video.cues[video.cues.length - 1];
  const duration = video.duration === null ? '待核' : stamp(video.duration);
  const meta = node('p', video.version + '　时长 ' + duration + '　共 ' + video.cues.length + ' 条', 'muted');
  const limits = node('p', '字幕范围 ' + stamp(first.start) + ' – ' + stamp(last.end), 'muted');
  section.append(head, meta, limits, node('p', video.coverage, 'muted'));
  if (video.offset) section.append(node('small', '底稿整体时轴调整 ' + video.offset / 1000 + ' 秒'));
  section.append(storage, message);
  const body = node('tbody');
  const table = node('table');
  const headings = node('tr');
  for (const label of ['条目和时间码', '原字幕', '当前字幕', '修订依据', '操作']) {
    const heading = node('th', label);
    heading.scope = 'col';
    headings.append(heading);
  }
  const tableHead = node('thead');
  tableHead.append(headings);
  table.append(tableHead, body);
  const tableContainer = node('div', undefined, 'table');
  tableContainer.setAttribute('aria-label', video.title + '完整字幕');
  tableContainer.tabIndex = 0;
  tableContainer.append(table);
  section.append(tableContainer);

  group.cueRows = video.cues.map((cue, index) => subtitleRow(group, cue, index));
  const rows = group.cueRows.map((record, index) => ({ ...record, start: video.cues[index].start }));
  rows.push(...video.removed.map(record => ({ ...removedRow(group, record), start: record.start })));
  rows.sort((a, b) => a.start - b.start);
  body.append(...rows.map(record => record.row));

  group.rows = rows;
  group.cards = video.pending.map((item, index) => priorityCard(group, item, index));
  group.confirmations = video.pending.reduce((links, item, index) => {
    if (item.cue !== null) {
      const linked = links.get(item.cue - 1) || [];
      linked.push(index);
      links.set(item.cue - 1, linked);
    }
    return links;
  }, new Map());
  group.exportButton = exportButton;
  group.gate = gate;
  if (state.available && (state.edits.size || state.confirmed.size)) {
    showStorage(group, '已恢复当前浏览器保存的进度。');
  }
  return group;
}

function refresh(group, filter = true) {
  const { state, video } = group;
  const remaining = video.pending.length - state.confirmed.size;
  group.exportButton.disabled = remaining > 0;
  group.gate.textContent = remaining ? '还有 ' + remaining + ' 项待确认' : state.deferred.size ? state.deferred.size + ' 条待定 · 可导出候选稿' : '';
  for (const record of group.cueRows) {
    const index = record.index;
    const linked = group.confirmations.get(index) || [];
    const needsReview = linked.some(item => !state.confirmed.has(item));
    const manual = state.edits.has(index);
    record.value.textContent = current(group, index);
    record.manual.textContent = manual ? '人工修订 · 网页保存' : '';
    const deferred = state.deferred.has(index);
    record.status.textContent = deferred ? '待定' : needsReview ? '待确认' : linked.length ? '已确认' : '';
    record.status.classList.toggle('issue', needsReview || deferred);
    record.row.classList.toggle('deferred', deferred);
    record.pendingButton.textContent = deferred ? '取消待定' : '待定';
    record.pendingButton.setAttribute('aria-pressed',String(deferred));
    record.row.classList.toggle('revised', record.baseRevised || manual);
  }
  group.cards.forEach((record, index) => {
    const done = state.confirmed.has(index);
    record.card.classList.toggle('confirmed', done);
    record.label.textContent = done ? '已确认' : '待确认';
    record.label.classList.toggle('issue', !done);
    record.confirm.hidden = done;
    record.value.textContent = record.cueIndex === null ? '请结合下方字幕和原声核对该时间点。'
      : current(group, record.cueIndex);
  });
  if (filter) updateFilters();
}

function updateFilters() {
  const selected = $('video-filter').value;
  const changed = $('changed-only').checked;
  const pendingOnly = $('pending-only').checked;
  let visible = 0, total = 0, remaining = 0, removed = 0, deferredTotal = 0;
  const orderedCards = [];
  for (const group of groups) {
    const shown = !selected || selected === group.video.id;
    group.section.hidden = !shown;
    if (!shown) continue;
    deferredTotal += group.state.deferred.size;
    for (const row of group.rows) {
      row.row.hidden = (changed && !row.row.classList.contains('revised')) || (pendingOnly && !group.state.deferred.has(row.index));
      if (!row.row.hidden) {
        if (row.index === null) removed++;
        else visible++;
      }
    }
    group.cards.forEach((record, index) => {
      orderedCards.push({ card: record.card, done: group.state.confirmed.has(index),
        time: group.video.pending[index].time });
    });
    total += group.video.pending.length;
    remaining += group.video.pending.length - group.state.confirmed.size;
  }
  // Leave priority items visible even while the complete subtitle table is filtered.
  orderedCards.sort((a, b) => Number(a.done) - Number(b.done) || a.time.localeCompare(b.time));
  const pending = $('pending');
  const cards = orderedCards.map(record => record.card);
  if (cards.length !== pending.children.length || cards.some((card, i) => card !== pending.children[i])) {
    pending.replaceChildren(...cards);
  }
  $('priority-count').textContent = total ? remaining + ' 项待确认 · ' + (total - remaining) + ' 项已确认' : '没有待确认项';
  $('result').textContent = '显示 ' + visible + ' 条字幕' + (removed ? ' · ' + removed + ' 条删除记录' : '') + (deferredTotal ? ' · 待定 ' + deferredTotal + ' 条' : '');
  findMatches();
}

function findMatches(reset = false, jump = false) {
  const previous = matches[matchIndex];
  previous?.classList.remove('current-match');
  const query = $('query').value.trim().toLocaleLowerCase();
  const cueNumber = /^第\s*(\d+)\s*条$/.exec(query);
  matches = [];
  if (query) {
    for (const group of groups) {
      if (group.section.hidden) continue;
      for (const { row, index } of group.rows) {
        if (row.hidden) continue;
        const found = cueNumber ? index !== null && index + 1 === Number(cueNumber[1])
          : Array.from(row.cells).slice(0, 4).some(cell => cell.textContent.toLocaleLowerCase().includes(query));
        if (found) matches.push(row);
      }
    }
  }
  matchIndex = matches.length ? (reset ? 0 : Math.max(0, matches.indexOf(previous))) : -1;
  showMatch(jump);
}

function showMatch(jump) {
  const row = matches[matchIndex];
  $('match-count').textContent = row ? (matchIndex + 1) + ' / ' + matches.length + ' 处'
    : $('query').value.trim() ? '未找到匹配字幕' : '';
  $('prev-match').disabled = $('next-match').disabled = matches.length < 2;
  if (row) {
    row.classList.add('current-match');
    if (jump) {
      lastCue = cueForRow(row) || lastCue;
      row.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }
}

function moveMatch(step) {
  if (!matches.length) return;
  matches[matchIndex].classList.remove('current-match');
  matchIndex = (matchIndex + step + matches.length) % matches.length;
  showMatch(true);
}

function exportSrt(group) {
  if (group.state.confirmed.size !== group.video.pending.length) return;
  const entries = [];
  let priorEnd = 0;
  for (const [index, cue] of group.video.cues.entries()) {
    const text = current(group, index);
    const issue = textIssue(text);
    if (issue || !Number.isInteger(cue.start) || !Number.isInteger(cue.end)
      || cue.start < priorEnd || cue.end <= cue.start
      || (group.video.duration !== null && cue.end > group.video.duration)) {
      group.message.textContent = '第 ' + (index + 1) + ' 条 · ' + span(cue) + ' · ' + (issue || '时码需要核对。');
      group.message.classList.add('error');
      return;
    }
    entries.push([index + 1, stamp(cue.start) + ' --> ' + stamp(cue.end), text.replace(/\n/g, '\r\n')].join('\r\n'));
    priorEnd = cue.end;
  }
  const srt = new Blob(['\uFEFF', entries.join('\r\n\r\n'), '\r\n'], { type: 'application/x-subrip;charset=utf-8' });
  const url = URL.createObjectURL(srt);
  const link = node('a');
  link.href = url;
  link.download = group.state.deferred.size ? group.video.file.replace(/_网页审定\.srt$/,'_审核中.srt') : group.video.file;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  group.message.classList.remove('error');
  group.message.textContent = '已发起下载 · ' + entries.length + ' 条字幕';
}


const cursorKey = 'subtitle-review:cursor:' + report.videos.map(video => video.storageKey).join('|');
let lastCue = null;
let markRow = null;

function checkedCursor(value) {
  const group = groups.find(item => item.video.id === value?.video);
  if (!group || !Number.isInteger(value.cue) || !group.cueRows[value.cue]) return null;
  return { video: group.video.id, cue: value.cue };
}

function getCursor() {
  try {
    return checkedCursor(JSON.parse(localStorage.getItem(cursorKey) || 'null')) || checkedCursor(report.initialCursor);
  } catch {
    return checkedCursor(report.initialCursor);
  }
}

function labelCursor() {
  $('restore-position').disabled = !savedCursor;
  $('progress-position').textContent = savedCursor ? '续审位置 · 第 ' + (savedCursor.cue + 1) + ' 条' : '';
}

function trackCue(group, index) {
  if (index !== null) lastCue = { video: group.video.id, cue: index };
}

function cueForRow(row) {
  if (!row?.dataset.video) return null;
  return checkedCursor({ video: row.dataset.video, cue: Number(row.dataset.cue) });
}

function visibleCue() {
  const toolbar = $('review-toolbar').getBoundingClientRect();
  const x = Math.floor(window.innerWidth * 0.50);
  for (let y = Math.max(12, Math.ceil(toolbar.bottom) + 12); y < window.innerHeight - 12; y += 36) {
    const value = cueForRow(document.elementFromPoint(x, y)?.closest('tbody tr'));
    if (value) return value;
  }
  return lastCue || savedCursor;
}

function savePosition() {
  const cue = visibleCue();
  if (!cue) {
    $('progress-status').textContent = '先定位到一条字幕，再保存位置。';
    return;
  }
  savedCursor = cue;
  labelCursor();
  const statesSaved = groups.map(group => persistState(group, false)).every(Boolean);
  try {
    localStorage.setItem(cursorKey, JSON.stringify(cue));
    $('progress-status').textContent = statesSaved ? '已保存字幕修改和续审位置。' : '位置已保存，部分修改请下载进度备份。';
  } catch {
    $('progress-status').textContent = '当前浏览器无法持久保存。请下载进度备份。';
  }
}

function goToCursor() {
  if (!savedCursor) return;
  const group = groups.find(item => item.video.id === savedCursor.video);
  const row = group?.cueRows[savedCursor.cue]?.row;
  if (!row) return;
  if (group.section.hidden || row.hidden) {
    $('video-filter').value = group.video.id;
    $('changed-only').checked = $('pending-only').checked = false;
    updateFilters();
  }
  markRow?.classList.remove('resume-row');
  markRow = row;
  row.classList.add('resume-row');
  if (audioVideo !== group.video.id) selectAudio(group);
  row.scrollIntoView({block:'center', inline:'nearest'});
  trackCue(group, savedCursor.cue);
}

function clickDownload(data, name, mime) {
  const url = URL.createObjectURL(new Blob([data], {type:mime}));
  const link = node('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function backupProgress() {
  const snapshot = {schema: 'subtitle-review-progress-2', cursor: savedCursor || visibleCue(), videos:{}};
  for (const group of groups) snapshot.videos[group.video.storageKey] = serializeState(group.state);
  clickDownload(JSON.stringify(snapshot, null, 2), '字幕审核进度.json', 'application/json;charset=utf-8');
  $('progress-status').textContent = '已下载字幕审核进度。';
}

async function restoreBackup(file) {
  if (!file) return;
  try {
    const snapshot = JSON.parse(await file.text());
    if (snapshot.schema !== 'subtitle-review-progress-2' || !snapshot.videos
        || groups.some(group => !Object.hasOwn(snapshot.videos, group.video.storageKey))) {
      throw new Error('这份备份与当前字幕页面不匹配。');
    }
    for (const group of groups) {
      const restored = unpackState(group.video, snapshot.videos[group.video.storageKey]);
      const existing = group.state;
      for (const [index,text] of restored.edits) existing.edits.set(index,text);
      for (const index of restored.confirmed) existing.confirmed.add(index);
      for (const index of restored.deferred) existing.deferred.add(index);
      persistState(group, false);
      refresh(group, false);
    }
    savedCursor = checkedCursor(snapshot.cursor) || savedCursor;
    if (savedCursor) {
      try {localStorage.setItem(cursorKey, JSON.stringify(savedCursor));} catch {}
    }
    updateFilters();
    labelCursor();
    goToCursor();
    $('progress-status').textContent = '已合并进度备份。';
  } catch (error) {
    $('progress-status').textContent = error.message || '无法读取这份进度备份。';
  }
}

const player = $('source-player');
const chosenSources = new Map();
let audioVideo = null;
let clipEnd = null;
let playbackSerial = 0;
let playTimer = 0;
function stopClip() {
  clearInterval(playTimer);
  playTimer = 0;
  clipEnd = null;
  player.pause();
}
function finishClip() {
  if (clipEnd !== null && player.currentTime >= clipEnd) stopClip();
  if (player.ended) stopClip();
}
function audioStatus(value) { $('audio-status').textContent = value; }
function selectAudio(group) {
  const video = group?.video;
  const chosen = chosenSources.get(video?.id);
  const source = chosen?.url || video?.sourceAudio;
  ++playbackSerial;
  stopClip();
  audioVideo = video?.id ?? null;
  if (!source) {
    if (player.hasAttribute('src')) {
      player.removeAttribute('src');
      player.load();
    }
    audioStatus(video ? '选择这支视频的原片或音频后，可按条复听。' : '先选视频，再为它选择原片或音频。');
    return;
  }
  if (player.getAttribute('src') !== source) player.src = source;
  audioStatus(video.id + ' · ' + (chosen?.name || '使用同目录的原声音轨'));
}

async function listen(group, index) {
  trackCue(group,index);
  if (audioVideo !== group.video.id) selectAudio(group);
  if (!player.getAttribute('src')) {
    if (editor.open) $('edit-audio-status').textContent = '请先关闭编辑框，为这支视频选择原片或音频。';
    else $('source-picker').focus();
    return;
  }
  stopClip();
  const request = ++playbackSerial;
  const cue = group.video.cues[index];
  try {
    if (player.readyState === 0) {
      await new Promise((resolve,reject) => {
        const owner = new AbortController();
        const timeout = setTimeout(() => {owner.abort();reject(new Error('音轨读取超时'));}, 8000);
        const settle = fn => () => {clearTimeout(timeout);owner.abort();fn();};
        player.addEventListener('loadedmetadata',settle(resolve),{signal:owner.signal});
        player.addEventListener('error',settle(() => reject(new Error('找不到音轨'))),{signal:owner.signal});
        player.load();
      });
    }
    if (request !== playbackSerial) return;
    if (!Number.isFinite(player.duration) || cue.start / 1000 >= player.duration) throw new Error('音轨与字幕时轴不匹配');
    clipEnd = Math.min(cue.end / 1000, player.duration);
    player.currentTime = cue.start / 1000;
    await player.play();
    if (request !== playbackSerial) return;
    playTimer = setInterval(finishClip, 40);
    audioStatus('第 ' + (index + 1) + ' 条 · ' + span(cue));
    if (editor.open) $('edit-audio-status').textContent = '已播放第 ' + (index + 1) + ' 条原声';
  } catch (error) {
    if (request !== playbackSerial) return;
    audioStatus((error.message || '无法播放') + '。可以手动选择原片或音频。');
    if (editor.open) $('edit-audio-status').textContent = '播放失败。可先关闭编辑框，再选择原声文件。';
  }
}
player.addEventListener('timeupdate',finishClip);
player.addEventListener('ended',stopClip);
player.addEventListener('pause',() => {clearInterval(playTimer);playTimer=0;});
player.addEventListener('error',() => audioStatus('旁边的音轨无法读取。可以手动选择原片或音频。'));
$('source-picker').addEventListener('change',event=>{
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  const selected = $('video-filter').value || audioVideo;
  const group = groups.find(item => item.video.id === selected);
  if (!group) {
    audioStatus('先在视频菜单选中一支视频，再选择它的原片或音频。');
    $('video-filter').focus();
    return;
  }
  const previous = chosenSources.get(group.video.id);
  chosenSources.set(group.video.id, {url: URL.createObjectURL(file), name:file.name});
  selectAudio(group);
  if (previous) URL.revokeObjectURL(previous.url);
});
$('edit-listen').addEventListener('click',() => {
  if (editing) listen(editing.group,editing.cue);
});
$('edit-stop').addEventListener('click',() => {
  ++playbackSerial;
  stopClip();
});
editor.addEventListener('close',() => {++playbackSerial;stopClip();});

let savedCursor = null;
$('save-progress').addEventListener('click',savePosition);
$('restore-position').addEventListener('click',goToCursor);
$('backup-progress').addEventListener('click',backupProgress);
$('restore-file').addEventListener('change',event => {
  restoreBackup(event.target.files[0]);
  event.target.value = '';
});
document.addEventListener('keydown',event=>{
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !editor.open) {
    event.preventDefault();
    savePosition();
  }
});


for (const video of report.videos) {
  const group = createGroup(video);
  groups.push(group);
  $('video-filter').add(new Option(video.id + ' ' + video.title, video.id));
  $('videos').append(group.section);
  refresh(group, false);
}
$('video-filter').addEventListener('change', () => {
  selectAudio(groups.find(group => group.video.id === $('video-filter').value) || (groups.length === 1 ? groups[0] : null));
});
for (const id of ['video-filter', 'changed-only', 'pending-only']) $(id).addEventListener('change', () => {
  updateFilters();
  showMatch(true);
});
$('query').addEventListener('input', event => {
  if (!event.isComposing) findMatches(true, true);
});
$('query').addEventListener('compositionend', () => findMatches(true, true));
$('query').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  moveMatch(event.shiftKey ? -1 : 1);
});
$('prev-match').addEventListener('click', () => moveMatch(-1));
$('next-match').addEventListener('click', () => moveMatch(1));
window.addEventListener('storage', event => {
  const group = groups.find(item => stateKey(item.video) === event.key);
  if (group && group.state.available) {
    group.state = loadState(group.video);
    refresh(group);
  }
});
updateFilters();
savedCursor = getCursor();
selectAudio(groups.find(group => group.video.id === savedCursor?.video) || (groups.length === 1 ? groups[0] : null));
labelCursor();
if (savedCursor) requestAnimationFrame(() => requestAnimationFrame(goToCursor));
