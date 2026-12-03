"""Inspect source media or make a local, timecoded transcription draft."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory


def probe(path):
    result = subprocess.run(
        ['ffprobe', '-v', 'error', '-show_entries',
         'format=duration:stream=index,codec_type,duration:stream_tags=language',
         '-of', 'json', str(path.resolve(strict=True))],
        check=True, capture_output=True,
    )
    data = json.loads(result.stdout)
    duration = round(float(data['format']['duration']) * 1000)
    audio = [track for track in data['streams'] if track['codec_type'] == 'audio']
    if duration <= 0 or not audio:
        raise ValueError(f'文件缺少可用时长或音轨 {path}')
    return {'path': str(path.resolve()), 'duration_ms': duration, 'audio': audio}


def stage_model(model, directory, name):
    source = model.resolve(strict=True)
    if not source.is_file() or not source.stat().st_size:
        raise ValueError(f'无效模型文件 {source}')
    dest = directory / name
    try:
        os.link(source, dest)
    except OSError:
        shutil.copyfile(source, dest)


def transcribe(args):
    info = probe(args.media)
    end_ms = info['duration_ms'] if args.end_ms is None else args.end_ms
    if not 0 <= args.start_ms < end_ms <= info['duration_ms']:
        raise ValueError('转写窗口超出媒体范围')
    if not 0 <= args.audio < len(info['audio']):
        raise ValueError('找不到指定音轨')
    output = args.output.resolve()
    if output.exists():
        raise FileExistsError(f'输出已存在 {output}')
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='subtitle-stt-', dir=output.parent) as directory:
        work = Path(directory)
        stage_model(args.model, work, 'speech.bin')
        config = f'whisper=model=speech.bin:language={args.language}:queue=26:destination=draft.srt:format=srt'
        if args.vad:
            stage_model(args.vad, work, 'vad.bin')
            config += ':vad_model=vad.bin:vad_min_speech_duration=0.18:vad_min_silence_duration=0.45'
        command = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error']
        if args.start_ms:
            command += ['-ss', f'{args.start_ms / 1000:.3f}']
        command += ['-i', info['path'], '-map', f'0:a:{args.audio}', '-vn']
        # Trim before the filter so a short verification run never submits the rest of the video.
        if args.end_ms is not None:
            length = (args.end_ms - args.start_ms) / 1000
            config = f'atrim=duration={length:.3f},{config}'
            command += ['-t', f'{length:.3f}']
        subprocess.run([*command, '-af', config, '-f', 'null', '-'], check=True, cwd=work)
        draft = work / 'draft.srt'
        if not draft.is_file() or not draft.stat().st_size:
            raise ValueError('窗口内未得到字幕，请核对静音、音轨及模型')
        with output.open('xb') as target:
            target.write(draft.read_bytes())
    return {**info, 'draft': str(output), 'draft_time_origin_ms': args.start_ms}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    inspect = commands.add_parser('probe')
    inspect.add_argument('media', type=Path, nargs='+')
    stt = commands.add_parser('transcribe')
    stt.add_argument('media', type=Path)
    stt.add_argument('--model', type=Path, required=True)
    stt.add_argument('--vad', type=Path)
    stt.add_argument('--output', type=Path, required=True)
    stt.add_argument('--language', choices=('auto', 'zh', 'en'), default='auto')
    stt.add_argument('--start-ms', type=int, default=0)
    stt.add_argument('--end-ms', type=int)
    stt.add_argument('--audio', type=int, default=0, help='zero-based audio track position')
    args = parser.parse_args()
    try:
        result = [probe(path) for path in args.media] if args.command == 'probe' else transcribe(args)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
