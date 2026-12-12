#!/usr/bin/env python3
"""Read the actual final screenshots with local OCR; retain words and coordinates."""
import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
from statistics import mean


def put_new(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        assert path.read_bytes() == data, f'Existing OCR evidence differs: {path}'
        return
    with path.open('xb') as output:
        output.write(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-dir', required=True)
    args = parser.parse_args()
    directory = Path(args.run_dir).resolve()
    live = json.loads((directory / 'live-report.json').read_text(encoding='utf-8'))
    assert live['passed'] is True, 'Review the complete successful run'
    env = {**os.environ, 'OMP_THREAD_LIMIT': '1'}
    evidence = []
    for case in live['cases']:
        for image in case['screenshots']:
            image_path = Path(image['path'])
            if not image_path.exists():
                image_path = directory / image_path.name
            image_path = image_path.resolve()
            assert image_path.parent == directory
            data = image_path.read_bytes()
            assert data[:8] == b'\x89PNG\r\n\x1a\n'
            width, height = struct.unpack('>II', data[16:24])
            command = ['tesseract', str(image_path), 'stdout', '-l', 'chi_sim+eng', '--psm', '11', 'tsv']
            result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', env=env, timeout=60)
            assert result.returncode == 0, result.stderr
            words = []
            lines = {}
            for row in csv.DictReader(io.StringIO(result.stdout), delimiter='\t'):
                text = (row.get('text') or '').strip()
                confidence = float(row['conf'])
                if int(row['level']) != 5 or not text or confidence < 0:
                    continue
                word = {'text': text, 'confidence': round(confidence, 1), **{key: int(row[key]) for key in ['left', 'top', 'width', 'height']}}
                words.append(word)
                key = tuple(int(row[key]) for key in ['page_num', 'block_num', 'par_num', 'line_num'])
                lines.setdefault(key, []).append(word)
            joined_lines = []
            for key, line in lines.items():
                joined_lines.append({'text': ' '.join(word['text'] for word in line), 'left': min(word['left'] for word in line), 'top': min(word['top'] for word in line), 'right': max(word['left'] + word['width'] for word in line), 'bottom': max(word['top'] + word['height'] for word in line)})
            joined_lines.sort(key=lambda line: (line['top'], line['left']))
            plain = '\n'.join(line['text'] for line in joined_lines)
            stem = image_path.stem
            put_new(directory / 'ocr' / (stem + '.tsv'), result.stdout.encode('utf-8'))
            put_new(directory / 'ocr' / (stem + '.txt'), (plain + '\n').encode('utf-8'))
            item = {'inputSha256': case['inputSha256'], 'mode': case['mode'], 'label': image['label'], 'path': image['path'], 'imageSha256': hashlib.sha256(data).hexdigest(), 'width': width, 'height': height, 'wordCount': len(words), 'meanConfidence': round(mean(word['confidence'] for word in words), 1) if words else 0, 'text': plain, 'lines': joined_lines, 'words': words}
            evidence.append(item)
            print(json.dumps({key: item[key] for key in ['mode', 'label', 'path', 'width', 'height', 'wordCount', 'meanConfidence', 'text']}, ensure_ascii=False), flush=True)
    summary = {'method': 'Local OCR of the final original PNGs; inspect this text together with real-host geometry and click outcomes.', 'images': [{key: item[key] for key in ['inputSha256', 'mode', 'label', 'path', 'imageSha256', 'width', 'height', 'wordCount', 'meanConfidence', 'text']} for item in evidence]}
    put_new(directory / 'ocr-review-summary.json', (json.dumps(summary, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    output = {'method': 'Tesseract chi_sim+eng, original PNG pixels; word and line coordinates retained. Final judgment is recorded separately by lead.', 'images': evidence}
    put_new(directory / 'ocr-evidence.json', (json.dumps(output, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    print(json.dumps({'imagesRead': len(evidence), 'output': str(directory / 'ocr-evidence.json')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
