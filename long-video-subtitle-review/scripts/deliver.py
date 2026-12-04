"""Apply recorded revisions to a full SRT and build the offline audit page."""

import argparse
from dataclasses import dataclass
from difflib import SequenceMatcher
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory


STAMP = re.compile(r'(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})')
SPAN = re.compile(r'(\S+)\s+-->\s+(\S+)')
SENTENCE_PUNCTUATION = '。！？；…“”‘’《》【】「」『』〔〕—–?!;"[]'
GLOSS_OR_PAREN = re.compile(r'(?<=[A-Za-z0-9+#%])[ \t]*[（(]([^()（）\r\n]+)[）)]|[()（）]')
SENTENCE_MARKS = str.maketrans('', '', SENTENCE_PUNCTUATION)
VARIANT_OR_DECIMAL = re.compile(r'(?<![A-Za-z0-9])(?:c|g|m|n|p|r)\.(?=[A-Za-z0-9*_-])|(?<=\d)\.(?=\d)|(?<=[A-Z])\.(?=[A-Z]\.)')
INTERNAL_COMMA = re.compile(r'(?<=\d),(?=\d{3}(?!\d)|[XY]{1,3}(?![A-Za-z]))', re.I)
HAN = re.compile(r'[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f\U00030000-\U000323af]')
ENGLISH_WORD = re.compile(r"\b[A-Za-z]+(?:['-][A-Za-z]+)*\b")
HAN_ADJACENT_SPACE = re.compile(rf"(?<={HAN.pattern})[^\S\r\n]+|[^\S\r\n]+(?={HAN.pattern})")
CLEAR_STUTTER = re.compile(r'(^|(?<=[的位名请让由找问见为看和对跟同叫是些]))医医生|病病病|夸夸夸')
REPEATED_HAN = re.compile(rf'({HAN.pattern})\1+')
MAX_HAN_PER_LINE = 15


@dataclass(frozen=True)
class Cue:
    start: int
    end: int
    text: str
    number: int | None = None


def ms(value):
    match = STAMP.fullmatch(value)
    if not match:
        raise ValueError(f'时码格式有误 {value}')
    h, m, s, millisecond = map(int, match.groups())
    return ((h * 60 + m) * 60 + s) * 1000 + millisecond


def stamp(value):
    seconds, fraction = divmod(value, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f'{hours:02}:{minutes:02}:{seconds:02},{fraction:03}'


def read_srt(path):
    cues = []
    content = path.read_text(encoding='utf-8-sig').strip()
    for block in re.split(r'\n[ \t]*\n', content):
        lines = block.splitlines()
        if len(lines) < 3 or not lines[0].strip().isdigit():
            raise ValueError(f'底稿 SRT 条目无效 {path} 第 {len(cues) + 1} 条')
        interval = SPAN.fullmatch(lines[1].strip())
        if not interval:
            raise ValueError(f'底稿时码有误 {lines[1]}')
        cues.append(Cue(*map(ms, interval.groups()), '\n'.join(lines[2:]), int(lines[0])))
    return cues


def display_text(text):
    # Preserve punctuation when it is part of a technical or numeric token.
    def normalize_gloss(match):
        meaning = match[1]
        if meaning is None:
            return ''
        if HAN.search(meaning):
            return '（' + meaning.strip() + '）'
        return match[0].translate(str.maketrans('', '', '()（）'))

    text = GLOSS_OR_PAREN.sub(normalize_gloss, text)
    text = re.sub(r'(?<=[A-Za-z])’(?=[A-Za-z])', "'", text)
    content = text.translate(str.maketrans('．，：、', '.,: ')).translate(SENTENCE_MARKS)
    keep = {i for match in VARIANT_OR_DECIMAL.finditer(content) for i in range(*match.span())}
    keep.update(match.start() for match in INTERNAL_COMMA.finditer(content))
    keep.update(match.start() for match in re.finditer(r'(?<=\d):(?=\d)', content))
    characters = []
    for i, char in enumerate(content):
        if char not in '.,:' or i in keep:
            characters.append(char)
        elif 0 < i < len(content) - 1 and re.fullmatch(r'[A-Za-z0-9%]{2}', content[i - 1] + content[i + 1]):
            characters.append(' ')
    return '\n'.join(HAN_ADJACENT_SPACE.sub('', re.sub(r'[ \t]+', ' ', line.strip()))
                     for line in ''.join(characters).splitlines() if line.strip())


def integer(value, field):
    if type(value) is not int:
        raise ValueError(f'{field} 应使用整数毫秒或条目位置')
    return value


def span(cues):
    if not cues:
        return ''
    return f'{stamp(cues[0].start)} – {stamp(cues[-1].end)}'


def audit_row(before, after, reason, evidence='', lines=''):
    return (span(after or before), before, after, reason, evidence, lines)


def joined_text(cues):
    # Compare bilingual cues in reading order within each language.
    spoken, translations = [], []
    for cue in cues:
        lines = display_text(cue.text).splitlines()
        if lines:
            spoken.append(lines[0])
            translations.extend(lines[1:])

    def join_lines(lines):
        text = ' '.join(lines)
        return HAN_ADJACENT_SPACE.sub('', text)

    return '\n'.join(filter(None, (join_lines(spoken), join_lines(translations))))


def assemble(video, baseline):
    offset = integer(video.get('offset_ms', 0), 'offset_ms')
    shifted = [Cue(c.start + offset, c.end + offset, c.text, c.number) for c in baseline]
    result, audit = [], []
    cursor = 1

    def keep_through(last):
        for cue in shifted[cursor - 1:last]:
            new_text = display_text(cue.text)
            if not new_text:
                raise ValueError(f'底稿第 {cue.number} 条清理后为空，请记录删除依据')
            updated = Cue(cue.start, cue.end, new_text)
            result.append(updated)
            if new_text != cue.text:
                reason = '清理正文标点及格式'
                if re.sub(r'\s', '', new_text) == re.sub(r'\s', '', cue.text):
                    reason = '去除多余空格'
                audit.append(audit_row([cue], [updated], reason))

    for edit in video.get('edits', []):
        if 'insert_after' in edit:
            last = integer(edit['insert_after'], 'insert_after')
            first = last + 1
        else:
            first = integer(edit['first'], 'first')
            last = integer(edit.get('last', first), 'last')
            if last < first:
                raise ValueError('修改的条目范围无效')
        if cursor > first or last > len(shifted) or first > len(shifted) + 1:
            raise ValueError(f'修改范围超出底稿或与前一项重叠 {first}–{last}')
        keep_through(first - 1)
        before = shifted[first - 1:last]
        reason = edit['reason'].strip()
        if not reason:
            raise ValueError('修改需要填写原因')
        if 'cues' in edit:
            after = [Cue(integer(c['start_ms'], 'start_ms'), integer(c['end_ms'], 'end_ms'),
                         display_text(c['text'])) for c in edit['cues']]
            if not before and not after:
                raise ValueError('补写需要至少一条字幕')
        else:
            text = display_text(edit['text'])
            if not before:
                raise ValueError('补回内容需要明示目标时间码')
            after = [Cue(before[0].start, before[-1].end, text)] if text else []
        if edit.get('kind') == 'resegment' and joined_text(before) != joined_text(after):
            raise ValueError(f'原第 {first}–{last} 条标为纯断句，但连读字词有变动，请恢复原词或单独记录有依据的文字修订')
        audit.append(audit_row(before, after, reason, edit.get('evidence', ''), edit.get('source_lines', '')))
        result.extend(after)
        cursor = last + 1
    keep_through(len(shifted))
    return result, audit


def validate(video, cues):
    duration = video.get('duration_ms')
    if duration is not None and integer(duration, 'duration_ms') <= 0:
        raise ValueError('视频时长必须大于零')
    if not cues:
        raise ValueError('结果为空')
    end_prior = 0
    for i, c in enumerate(cues, 1):
        if not end_prior <= c.start < c.end or not c.text.strip():
            raise ValueError(f'第 {i} 条字幕逆序、重叠或为空 {c}')
        lines = c.text.splitlines()
        if len(lines) > 1 and not (
            len(lines) == 2 and not HAN.search(lines[0])
            and len(ENGLISH_WORD.findall(lines[0])) >= 2 and HAN.search(lines[1])
        ):
            raise ValueError(f'第 {i} 条字幕在 {stamp(c.start)} 须为普通单行或英上中下双行')
        for line_number, line in enumerate(lines, 1):
            stutter = CLEAR_STUTTER.search(line)
            if stutter:
                raise ValueError(f'第 {i} 条字幕在 {stamp(c.start)} 的第 {line_number} 行'
                                 f'有明显口吃重字「{stutter[0]}」，请退回审阅修订')
            if HAN_ADJACENT_SPACE.search(line):
                raise ValueError(f'第 {i} 条字幕在 {stamp(c.start)} 的第 {line_number} 行有多余空格')
            han_count = len(HAN.findall(line))
            if han_count > MAX_HAN_PER_LINE:
                raise ValueError(f'第 {i} 条字幕在 {stamp(c.start)} 的第 {line_number} 行有 {han_count} 个汉字，'
                                 f'超过 {MAX_HAN_PER_LINE} 个汉字的上限，请按语义拆条')
        if duration is not None and c.end > duration:
            raise ValueError(f'第 {i} 条字幕超过视频结束时间 {c}')
        end_prior = c.end
    if not video['coverage_note'].strip():
        raise ValueError('填写原声覆盖核查结果或具体未核原因')
    if not video['version'].strip():
        raise ValueError('填写目标时轴版本')


def review_items(video, cues):
    items = []
    for item in video.get('pending', []):
        number = item.get('cue')
        if number is not None:
            if not 1 <= integer(number, '待确认条号') <= len(cues):
                raise ValueError(f'待确认条号超出候选字幕范围 {number}')
        else:
            # Older manifests give only the time of the issue.
            match = STAMP.search(item['time'].replace('.', ','))
            if match:
                point = ms(match[0])
                number = next((i for i, cue in enumerate(cues, 1) if cue.start <= point < cue.end), None)
        items.append({
            'cue': number, 'time': item['time'], 'original': item['text'],
            'reason': item['reason'], 'evidence': item.get('evidence', ''),
        })
    return items


def review_setup(video, cue_count, item_count):
    review = video.get('review', {})

    def index(number, count, label):
        if not 1 <= integer(number, label) <= count:
            raise ValueError(f'{label}超出最终字幕或优先项范围 {number}')
        return number - 1

    cursor = review.get('resume_cue')
    if cursor is not None:
        cursor = {'video': video['id'], 'cue': index(cursor, cue_count, '续审条号')}
    state = {
        'confirmed': [index(n, item_count, '优先项编号') for n in review.get('confirmed_items', [])],
        'deferred': [index(n, cue_count, '待定条号') for n in review.get('deferred_cues', [])],
    }
    return cursor, state


def report_video(video, name, cues, audit):
    revisions = []
    revision_of = {}
    removed_rows = []
    for time, before, after, reason, evidence, source_lines in audit:
        revision = len(revisions)
        revisions.append({
            'before': [{'number': cue.number, 'text': cue.text} for cue in before],
            'reason': reason, 'evidence': evidence, 'sourceLines': str(source_lines),
        })
        for cue in after:
            revision_of[id(cue)] = revision
        if not after:
            removed_rows.append({'start': before[0].start, 'time': time, 'revision': revision})
    result = {
        'id': video['id'], 'title': video['title'], 'version': video['version'],
        'coverage': video['coverage_note'], 'offset': video.get('offset_ms', 0),
        'duration': video.get('duration_ms'), 'file': f'{Path(name).stem}_网页审定.srt',
        'cues': [
            {'start': cue.start, 'end': cue.end, 'text': cue.text, 'revision': revision_of.get(id(cue))}
            for cue in cues
        ],
        'revisions': revisions, 'removed': removed_rows, 'pending': review_items(video, cues),
    }
    result['storageKey'] = 'long-video-subtitle-review:v1:' + sha256(
        json.dumps(result, ensure_ascii=False, sort_keys=True).encode('utf-8')
    ).hexdigest()
    if 'delivery_audio' in video:
        result['sourceAudio'] = video['delivery_audio'][0]
    return result


def render_report(jobs):
    assets = Path(__file__).resolve().parents[1] / 'assets'
    template = (assets / 'revision-report.html').read_text(encoding='utf-8')
    script = (assets / 'revision-report.js').read_text(encoding='utf-8')
    han = re.sub(r'\\U([a-fA-F0-9]{8})', lambda match: r'\u{' + match[1] + '}', HAN.pattern)
    data = {
        'rules': {'han': han, 'maxHan': MAX_HAN_PER_LINE, 'stutter': CLEAR_STUTTER.pattern,
                  'sentencePunctuation': SENTENCE_PUNCTUATION,
                  'glossOrParen': GLOSS_OR_PAREN.pattern,
                  'variantOrDecimal': VARIANT_OR_DECIMAL.pattern, 'internalComma': INTERNAL_COMMA.pattern},
        'videos': [report_video(video, name, cues, audit) for video, name, cues, audit in jobs],
    }
    data['initialStates'] = {}
    for report, (video, _, cues, _) in zip(data['videos'], jobs):
        cursor, state = review_setup(video, len(cues), len(report['pending']))
        if cursor is not None:
            data['initialCursor'] = cursor
        if state['confirmed'] or state['deferred']:
            data['initialStates'][report['storageKey']] = state
    embedded = json.dumps(data, ensure_ascii=False).replace('<', r'\u003c')
    return template.replace('/* REVIEW_SCRIPT */', script).replace('<!-- REVIEW_DATA -->', embedded)


def write_srt(path, cues):
    content = '\r\n\r\n'.join(
        f'{i}\r\n{stamp(c.start)} --> {stamp(c.end)}\r\n' + c.text.replace('\n', '\r\n')
        for i, c in enumerate(cues, 1)
    ) + '\r\n'
    path.write_bytes(content.encode('utf-8-sig'))
    if [(c.start, c.end, c.text) for c in read_srt(path)] != [(c.start, c.end, c.text) for c in cues]:
        raise ValueError(f'写入后回读不一致 {path.name}')
    if shutil.which('ffprobe'):
        run = subprocess.run(
            ['ffprobe', '-v', 'error', '-count_packets', '-show_entries',
             'stream=codec_name,nb_read_packets', '-of', 'json', str(path)],
            check=True, capture_output=True,
        )
        stream, = json.loads(run.stdout)['streams']
        if stream['codec_name'] != 'subrip' or int(stream['nb_read_packets']) != len(cues):
            raise ValueError(f'SRT 解码条数不符 {path.name}')


def prepare_delivery(manifest):
    videos = json.loads(manifest.read_text(encoding='utf-8-sig'))['videos']
    if not videos:
        raise ValueError('需要至少一个视频')
    names, ids, jobs = set(), set(), []
    has_cursor = False
    for position, video in enumerate(videos, 1):
        video.pop('delivery_audio', None)
        name = video['output']
        if not name.lower().endswith('.srt') or re.search(r'[<>:"/\\|?*\x00-\x1f]', name):
            raise ValueError(f'输出必须是不含路径的有效 SRT 文件名 {name}')
        if name.casefold() in names or not video['id'].strip() or video['id'] in ids:
            raise ValueError(f'视频编号或输出名重复 {video["id"]} {name}')
        names.add(name.casefold())
        ids.add(video['id'])
        try:
            baseline = read_srt(manifest.parent / video['baseline'])
            cues, audit = assemble(video, baseline)
            validate(video, cues)
            items = review_items(video, cues)
            cursor, _ = review_setup(video, len(cues), len(items))
            if cursor is not None and has_cursor:
                raise ValueError('同一份报告只能指定一个起始续审位置')
            has_cursor = has_cursor or cursor is not None
            if video.get('source_audio'):
                audio = manifest.parent / video['source_audio']
                if audio.suffix.lower() not in {'.m4a', '.mp3', '.wav', '.ogg', '.opus', '.webm', '.mp4'}:
                    raise ValueError('原声附件须为浏览器可播放的 M4A、MP3、WAV、OGG、Opus、WebM 或 MP4 文件')
                if not audio.is_file() or audio.stat().st_size == 0:
                    raise ValueError(f'原声附件不存在或为空 {audio}')
                label = '原声音轨' if len(videos) == 1 else f'原声音轨_{position:02d}'
                video['delivery_audio'] = label + audio.suffix.lower(), audio
        except ValueError as issue:
            raise ValueError(f'视频 {video["id"]}：{issue}') from issue
        jobs.append((video, name, cues, audit))
    return jobs


def source_text_changes(audit):
    changes = []
    for time, before, after, reason, evidence, source_lines in audit:
        # Compare the text across cues so a new line break alone is ignored.
        original = joined_text(before)
        revised = joined_text(after)
        if original == revised:
            continue
        removed, added = [], []
        for tag, i, j, k, l in SequenceMatcher(None, original, revised, autojunk=False).get_opcodes():
            if tag in ('delete', 'replace'):
                removed.append(original[i:j])
            if tag in ('insert', 'replace'):
                added.append(revised[k:l])
        changes.append({
            'time': span(before) or time,
            'numbers': [cue.number for cue in before],
            'source_lines': source_lines,
            'before': [cue.text for cue in before],
            'after': [cue.text for cue in after],
            'removed': removed, 'added': added,
            'reason': reason, 'evidence': evidence,
        })
    return changes


def is_mixed_single_line(text):
    return '\n' not in text and HAN.search(text) is not None and re.search(r'[A-Za-z]', text) is not None


def preflight_summary(manifest):
    return [
        {
            'id': video['id'], 'title': video['title'],
            'cue_count': len(cues), 'first_last': span(cues),
            'bilingual_count': sum('\n' in cue.text for cue in cues),
            'mixed_language_count': sum(is_mixed_single_line(cue.text) for cue in cues),
            'repeated_han_count': sum(REPEATED_HAN.search(cue.text) is not None for cue in cues),
            'pending_count': len(video.get('pending', [])),
        }
        for video, _, cues, _ in prepare_delivery(manifest)
    ]


def preflight(manifest):
    return [
        {'id': video['id'], 'title': video['title'], 'cues': [
            {'number': number, 'start': stamp(cue.start), 'end': stamp(cue.end), 'text': cue.text,
             'repeated_han': [m[0] for m in REPEATED_HAN.finditer(cue.text)]}
            for number, cue in enumerate(cues, 1)
        ], 'mixed_language_cues': [
            number for number, cue in enumerate(cues, 1)
            if is_mixed_single_line(cue.text)
        ], 'source_text_changes': source_text_changes(audit)}
        for video, _, cues, audit in prepare_delivery(manifest)
    ]


def deliver(manifest, target):
    if target.exists():
        raise ValueError('需要新建的交付目录')
    jobs = prepare_delivery(manifest)
    report = render_report(jobs)
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='subtitle-delivery-', dir=target.parent) as scratch:
        stage = Path(scratch) / 'delivery'
        stage.mkdir()
        for video, name, cues, _ in jobs:
            write_srt(stage / name, cues)
            if 'delivery_audio' in video:
                audio_name, audio_path = video['delivery_audio']
                shutil.copy2(audio_path, stage / audio_name)
        (stage / '字幕修正记录.html').write_text(report, encoding='utf-8')
        stage.rename(target)
    return [{'file': str(target / name), 'cues': len(cues), 'first_last': span(cues)} for _, name, cues, _ in jobs]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('output_directory', type=Path, nargs='?')
    parser.add_argument('--check', action='store_true', help='预检并输出候选稿 JSON，不写交付文件')
    parser.add_argument('--summary', action='store_true', help='配合 --check 仅输出校验摘要')
    args = parser.parse_args()
    if args.summary and not args.check:
        parser.error('--summary 需要配合 --check')
    if args.check and args.output_directory is not None:
        parser.error('--check 无需指定交付目录')
    if not args.check and args.output_directory is None:
        parser.error('正式导出需要交付目录')
    try:
        manifest = args.manifest.resolve()
        if args.check:
            result = preflight_summary(manifest) if args.summary else preflight(manifest)
        else:
            result = deliver(manifest, args.output_directory.resolve())
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
