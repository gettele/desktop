#!/usr/bin/env python3
"""python3 extract.py [launcher_mac.mm]

prints tele's restart helper: the block of launcher_mac.mm between START and END,
from the patch that adds it or from a tdesktop tree with the patches applied
"""
import glob
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
PATCH = 'patches/tdesktop/*-fix-restarting-on-macos-waits-for-the-old-tele*.patch'
FILE = 'Telegram/SourceFiles/platform/mac/launcher_mac.mm'
START = '#if defined TDESKTOP_DISABLE_AUTOUPDATE && !defined OS_MAC_STORE\n'
END = '#endif // TDESKTOP_DISABLE_AUTOUPDATE && !OS_MAC_STORE\n'


def fail(text):
    sys.exit(f'extract.py: {text}')


def read(path):
    with open(path, 'rb') as f:
        return f.read().decode('utf-8', 'replace').replace('\r\n', '\n')


def block(text, where):
    if text.count(START) != 1 or text.count(END) != 1 or text.index(START) > text.index(END):
        fail(f'the restart helper is not in {where}, or its first and last lines changed (START and END here)')
    return text[text.index(START):text.index(END) + len(END)]


def hunks(patch):
    """(old lines, new lines) of every hunk that changes FILE"""
    lines = read(patch).split('\n')
    result = []
    ours = False
    i = 0
    while i < len(lines):
        if lines[i].startswith('diff --git '):
            ours = lines[i].endswith(' b/' + FILE)
        counts = re.match(r'@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@', lines[i])
        i += 1
        if not ours or not counts:
            continue
        old, new = (int(count or 1) for count in counts.groups())
        before, after = [], []
        while len(before) < old or len(after) < new:
            kind, line = lines[i][:1], lines[i][1:]
            if kind != '+' and kind != '\\':
                before.append(line)
            if kind != '-' and kind != '\\':
                after.append(line)
            i += 1
        result.append((before, after))
    return result


def helper(source=None):
    if source:
        return block(read(source), source)
    found = sorted(glob.glob(os.path.join(ROOT, *PATCH.split('/'))))
    if len(found) != 1:
        fail(f'{len(found)} patches match {PATCH}, need one. '
             'was it renamed or folded? then change PATCH here and the paths in .github/workflows/mac-relaunch.yml')
    name = os.path.basename(found[0])
    code = block('\n'.join('\n'.join(after) + '\n' for _, after in hunks(found[0])), name)
    for later in sorted(glob.glob(os.path.join(os.path.dirname(found[0]), '*.patch'))):
        if os.path.basename(later) <= name:
            continue
        for before, _ in hunks(later):
            for i in range(len(before) - 2):
                if '\n' + '\n'.join(before[i:i + 3]) + '\n' in '\n' + code:
                    fail(f'{os.path.basename(later)} changes the helper too, fold it into {name} first')
    return code


if __name__ == '__main__':
    if '-h' in sys.argv or '--help' in sys.argv:
        sys.exit(print(__doc__))
    sys.stdout.buffer.write(helper(*sys.argv[1:2]).encode('utf-8'))
