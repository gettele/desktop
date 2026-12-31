#!/usr/bin/env python3
"""post a rich message about a new tele release to the telegram channel."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

CHANGELOG = 'https://raw.githubusercontent.com/telegramdesktop/tdesktop/{tag}/changelog.txt'
VERSION = re.compile(r'^(\d+(?:\.\d+)*)(?:\s+beta)?\s+\(')


def git(repo, *args):
    return subprocess.run(
        ['git', '-C', repo, *args],
        check=True,
        capture_output=True,
        encoding='utf-8',
    ).stdout


def subject(text):
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if not line.startswith('Subject: '):
            continue
        value = line[len('Subject: '):]
        for folded in lines[index + 1:]:
            if not folded.startswith((' ', '\t')):
                break
            value += folded
        value = re.sub(r'^\[PATCH[^\]]*\]\s*', '', value)
        return re.sub(r'^[a-z]+(\([^)]*\))?!?:\s*', '', value)
    return None


def patches(repo, rev):
    result = {}
    names = git(repo, 'ls-tree', '-r', '--name-only', rev, '--', 'patches').split()
    for name in names:
        if not name.endswith('.patch'):
            continue
        text = git(repo, 'show', f'{rev}:{name}')
        # only the changed lines count, so moved context or new blob ids after an upstream bump don't
        changes = '\n'.join(
            line for line in text.splitlines()
            if line.startswith(('+', '-')) and not line.startswith(('+++', '---')))
        result[subject(text) or name] = hashlib.sha256(changes.encode()).hexdigest()
    return result


def previous_patches(repo, rev, tag):
    # a folded queue compares against the previous release folded the same way, so merged patches don't show as dropped
    try:
        baselines = json.loads(git(repo, 'show', f'{rev}:ci/baselines.json'))
    except subprocess.CalledProcessError:
        baselines = {}
    return baselines.get(tag) or patches(repo, tag)


def upstream(repo, rev):
    return git(repo, 'show', f'{rev}:UPSTREAM').strip()


def version_key(text):
    return tuple(int(part) for part in text.lstrip('v').split('.'))


def upstream_changes(was, now):
    # telegram desktop's own changelog lines after `was` up to `now`, betas included because tele only follows stables
    if not was or not now or was == now:
        return []
    with open(os.path.join(os.path.dirname(__file__), 'upstream-notes.json'), encoding='utf-8') as file:
        replacements = json.load(file)
    try:
        with urllib.request.urlopen(CHANGELOG.format(tag=now), timeout=30) as response:
            text = response.read().decode('utf-8')
        low, high = version_key(was), version_key(now)
    except (OSError, ValueError):
        return []
    sections = []
    for line in text.splitlines():
        heading = VERSION.match(line)
        if heading:
            take = low < version_key(heading.group(1)) <= high
            sections.append((heading.group(1), [] if take else None))
            continue
        line = line.strip()
        if sections and sections[-1][1] is not None and line.startswith('- ') and 'build option' not in line:
            sections[-1][1].append(line[2:].strip())
    items = [item for version, section in reversed(sections) if section is not None
             for item in replacements.get(version, section)]
    return list(dict.fromkeys(items))


def upstream_move(repo, previous, now):
    was = upstream(repo, previous) if previous else ''
    return (was, upstream_changes(was, now)) if was and was != now else ('', [])


SIGNOFFS = {'33': 'for those who come after', '34': 'happy new year! 🎉'}


def escape(text):
    text = re.sub(r'([\\`*_\[\]()~=|$!#+\-])', r'\\\1', text)
    return text.replace('<', '&#60;')


def message(args):
    from notes import CATEGORIES, category, paths_by_subject, release_rows

    now = patches(args.repo, 'HEAD')
    before = previous_patches(args.repo, 'HEAD', args.previous) if args.previous else {}
    added = [name for name in now if name not in before]
    changed = [name for name in now if name in before and before[name] != now[name]]
    dropped = [name for name in before if name not in now]
    paths = paths_by_subject(args.repo, 'HEAD')
    rows = release_rows(args.repo, 'HEAD')
    wheres = {number: where for number, _, where in rows.values()}
    grouped = {}
    for name in added + changed:
        path = paths.get(name, '')
        group = category(rows[path][2], wheres) if path in rows else 'other'
        mark = ' (changed)' if name in changed else ''
        grouped.setdefault(group, []).append(f'- {escape(name)}{mark}')

    tdesktop = 'https://github.com/telegramdesktop/tdesktop/releases/tag/'
    number = args.tag.rsplit('-tele.', 1)[-1]
    lines = [
        f'## tele for desktop {escape(number)} · {escape(args.upstream.lstrip("v"))}',
        '',
        f'telegram desktop [{escape(args.upstream)}]({tdesktop}{args.upstream}) with {len(now)} patches.',
    ]
    was, moved = upstream_move(args.repo, args.previous, args.upstream)
    if moved:
        lines += [
            '',
            f'**telegram desktop {escape(args.upstream.lstrip("v"))}**',
            '',
            f'new in telegram desktop since {escape(was.lstrip("v"))}:',
            '',
            *[f'- {escape(item)}' for item in moved],
        ]
    elif was:
        lines += ['', f'moved from tdesktop {escape(was)} to {escape(args.upstream)}.']
    for title in CATEGORIES:
        if title in grouped:
            lines += ['', f'**{title}**', '', *grouped[title]]
    if dropped:
        lines += ['', '**dropped**', '']
        lines += [f'- {escape(name)}' for name in dropped]
    if args.previous and not (added or changed or dropped):
        lines += ['', 'same patches as before.']
    lines += [
        '',
        'builds for windows, linux and macos are in the release. a running tele updates itself within 3 hours.',
        '',
        '<tg-button-row>'
        f'<tg-button type="url" url="{args.url}/releases/tag/{args.tag}">download</tg-button>'
        f'<tg-button type="url" url="{args.url}/blob/main/docs/features.md">all patches</tg-button>'
        '</tg-button-row>',
    ]
    if number in SIGNOFFS:
        lines += ['', f'_{escape(SIGNOFFS[number])}_']
    lines += [
        '',
        '<footer>#desktop</footer>',
    ]
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='tele checkout with history and tags')
    parser.add_argument('--tag', required=True)
    parser.add_argument('--previous', default='', help='previous release tag, empty for the first one')
    parser.add_argument('--upstream', required=True)
    parser.add_argument('--url', required=True, help='github url of the tele repo')
    parser.add_argument('--dry-run', action='store_true', help='print the request instead of sending it')
    args = parser.parse_args()

    payload = {
        'chat_id': os.environ.get('CHANNEL', ''),
        'rich_message': {'markdown': message(args)},
    }
    if args.dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    request = urllib.request.Request(
        f'https://api.telegram.org/bot{os.environ["BOT_TOKEN"]}/sendRichMessage',
        data=json.dumps(payload).encode(),
        headers={'Content-Type': 'application/json'},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.load(response)
    except urllib.error.HTTPError as error:
        result = json.load(error)
    if not result.get('ok'):
        print(f'::warning::the announcement failed: {result.get("description")}')
        sys.exit(1)
    print(f'announced {args.tag} as message {result["result"]["message_id"]}')


if __name__ == '__main__':
    main()
