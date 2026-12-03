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

function loadState(video) {
  const edits = new Map();
  const confirmed = new Set();
  try {
    const state = JSON.parse(localStorage.getItem(video.storageKey) || '{}');
    for (const [index, text] of Object.entries(state.edits || {})) {
      const cue = Number(index);
      if (Number.isInteger(cue) && cue >= 0 && cue < video.cues.length
        && typeof text === 'string' && !textIssue(text)) edits.set(cue, text);
    }
    for (const index of Array.isArray(state.confirmed) ? state.confirmed : []) {
      if (Number.isInteger(index) && index >= 0 && index < video.pending.length) confirmed.add(index);
    }
    return { edits, confirmed, available: true };
  } catch {
    return { edits, confirmed, available: false };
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
  try {
    localStorage.setItem(group.video.storageKey, JSON.stringify({
      edits: Object.fromEntries(state.edits), confirmed: [...state.confirmed],
    }));
    state.available = true;
    showStorage(group, '进度已保存到当前浏览器。');
  } catch {
    state.available = false;
    showStorage(group, '浏览器暂时无法保存进度。当前编辑可用于导出，关闭页面前请先下载 SRT。', true);
  }
  refresh(group);
}

function edit(group, cue, item = null) {
  editing = { group, cue, item };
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
  if (cueIndex !== null) actions.append(button('输入正确字幕', () => edit(group, cueIndex, index)));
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
  const editButton = button('编辑', () => edit(group, index));
  editButton.setAttribute('aria-label', '编辑第 ' + (index + 1) + ' 条');
  actions.append(editButton);
  row.append(time, original, value, explanation, actions);
  return { row, value, manual, status, baseRevised: Boolean(revision), index };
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
  group.gate.textContent = remaining ? '还有 ' + remaining + ' 项待确认' : '';
  for (const record of group.cueRows) {
    const index = record.index;
    const linked = group.confirmations.get(index) || [];
    const needsReview = linked.some(item => !state.confirmed.has(item));
    const manual = state.edits.has(index);
    record.value.textContent = current(group, index);
    record.manual.textContent = manual ? '人工修订 · 网页保存' : '';
    record.status.textContent = needsReview ? '待确认' : linked.length ? '已确认' : '';
    record.status.classList.toggle('issue', needsReview);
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
  let visible = 0, total = 0, remaining = 0, removed = 0;
  const orderedCards = [];
  for (const group of groups) {
    const shown = !selected || selected === group.video.id;
    group.section.hidden = !shown;
    if (!shown) continue;
    for (const row of group.rows) {
      row.row.hidden = changed && !row.row.classList.contains('revised');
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
  $('result').textContent = '显示 ' + visible + ' 条字幕' + (removed ? ' · ' + removed + ' 条删除记录' : '');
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
    if (jump) row.scrollIntoView({ block: 'center', inline: 'nearest' });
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
  link.download = group.video.file;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  group.message.classList.remove('error');
  group.message.textContent = '已发起下载 · ' + entries.length + ' 条字幕';
}

for (const video of report.videos) {
  const group = createGroup(video);
  groups.push(group);
  $('video-filter').add(new Option(video.id + ' ' + video.title, video.id));
  $('videos').append(group.section);
  refresh(group, false);
}
for (const id of ['video-filter', 'changed-only']) $(id).addEventListener('change', () => {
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
  const group = groups.find(item => item.video.storageKey === event.key);
  if (group && group.state.available) {
    group.state = loadState(group.video);
    refresh(group);
  }
});
updateFilters();
