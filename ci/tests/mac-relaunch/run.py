#!/usr/bin/env python3
"""checks on a real mac that tele's restart helper reopens the app once, after the old
process is gone, with the same arguments. needs xcode's command line tools.

the helper comes from the patch in this repo (see extract.py) and runs inside a tiny
app, main.mm. observer.mm reports what macos knows about the running copies
"""
import argparse
import json
import os
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import time

sys.dont_write_bytecode = True
import extract

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.expanduser('~/mac-relaunch-test')
LSREGISTER = ('/System/Library/Frameworks/CoreServices.framework/Frameworks/'
              'LaunchServices.framework/Support/lsregister')
PAYLOAD = ['-noupdate', '-workdir', '/tmp/a b/"q" \'s\' $HOME `x` \\n*/', '-key=-dash',
           'й ё é 🦆', 'e\u0301', '--args', '-n', 'two\nlines', '-tosettings']
OPEN = '/usr/bin/open "$@"'
failures = []
notes = []


def check(name, good, detail=''):
    print(('  ok    ' if good else '  FAIL  ') + name + ('' if good or detail == '' else f': {detail}'), flush=True)
    if not good:
        failures.append(name)
    return good


def note(text):
    print('  note  ' + text, flush=True)
    notes.append(text)


def output(*command, timeout=30):
    done = subprocess.run(command, capture_output=True, text=True, errors='replace', timeout=timeout)
    return done.stdout


def until(condition, timeout, step=0.05):
    end = time.time() + timeout
    while time.time() < end:
        value = condition()
        if value:
            return value
        time.sleep(step)
    return condition()


def spied(app, code):
    script = os.path.join(WORK, 'open-' + app.variant)
    with open(script, 'w', encoding='utf-8') as f:
        f.write('#!/bin/sh\n'
                'case $1 in -n) kind=new;; *) kind=plain;; esac\n'
                f'echo "$kind" >> {shlex.quote(app.opened)}\n'
                f'exec {OPEN}\n')
    os.chmod(script, 0o755)
    if code.count(OPEN) != 1:
        sys.exit(f'run.py: the helper has no single {OPEN} any more, change OPEN here')
    return code.replace(OPEN, shlex.quote(script) + ' "$@"')


def replaced(old, new):
    def change(code):
        if old not in code:
            sys.exit(f'run.py: {old!r} is not in the helper any more')
        return code.replace(old, new)
    return change


class App:
    def __init__(self, variant, version='1.0', change=lambda code: code, spy=True, folder=None):
        self.variant = variant
        self.spy = spy
        self.opened = os.path.join(WORK, 'opened-' + variant)
        self.identifier = 'dev.starkow.tele.relaunchtest.' + variant
        self.name = "Relaunch Test's " + variant
        source = os.path.join(WORK, 'src', variant + version)
        os.makedirs(source, exist_ok=True)
        shutil.copy(os.path.join(HERE, 'main.mm'), source)
        changed = change(HELPER)
        if spy:
            changed = spied(self, changed)
        with open(os.path.join(source, 'relaunch_helper.mm'), 'w', encoding='utf-8') as f:
            f.write(changed)
        self.path = os.path.join(folder or os.path.join(WORK, 'apps'), self.name + '.app')
        self.binary = os.path.join(self.path, 'Contents/MacOS/relaunch-test')
        self.settings = self.path + '.settings'
        os.makedirs(os.path.dirname(self.binary), exist_ok=True)
        with open(os.path.join(self.path, 'Contents/Info.plist'), 'wb') as f:
            plistlib.dump({
                'CFBundleExecutable': 'relaunch-test',
                'CFBundleIdentifier': self.identifier,
                'CFBundleName': self.name,
                'CFBundlePackageType': 'APPL',
                'CFBundleShortVersionString': version,
                'CFBundleVersion': version,
                'NSHighResolutionCapable': True,
            }, f)
        subprocess.run([
            'clang++', '-std=c++20', '-fobjc-weak', '-Wall', '-Wextra', '-Werror',
            '-Wno-unused-parameter', '-DTDESKTOP_DISABLE_AUTOUPDATE',
            os.path.join(source, 'main.mm'), '-framework', 'Cocoa', '-o', self.binary,
        ], check=True)
        subprocess.run(['codesign', '--force', '--sign', '-', self.path], check=True, capture_output=True)

    def register(self):
        subprocess.run([LSREGISTER, '-f', self.path], check=False)

    def listed(self):
        return sorted(int(p) for p in output(OBSERVER, 'list', self.identifier).split())

    def processes(self):
        result = []
        for line in output('/bin/ps', '-axww', '-o', 'pid=', '-o', 'comm=').splitlines():
            pid, _, command = line.strip().partition(' ')
            if command.strip() == self.binary:
                result.append(int(pid))
        return sorted(result)

    def kill(self):
        for pid in set(self.processes()) | set(self.listed()):
            try:
                os.kill(pid, 9)
            except ProcessLookupError:
                pass
        until(lambda: not self.processes() and not self.listed(), 10)


class Run:
    count = 0
    current = None

    def __init__(self, app, title):
        Run.count += 1
        self.app = app
        self.base = os.path.join(WORK, 'logs', f'{Run.count:02}')
        os.makedirs(self.base)
        self.log = os.path.join(self.base, 'events.jsonl')
        self.go = os.path.join(self.base, 'go')
        print(f'\n{title}', flush=True)
        app.kill()
        for path in (app.opened, app.settings):
            if os.path.exists(path):
                os.unlink(path)
        self.seen = open(os.path.join(self.base, 'observer.txt'), 'w+')
        self.observer = subprocess.Popen([OBSERVER, 'watch', app.identifier], stdout=self.seen)
        Run.current = self
        until(lambda: 'ready' in self.observed(), 10)
        time.sleep(0.3)

    def observed(self):
        with open(os.path.join(self.base, 'observer.txt')) as f:
            return f.read()

    def events(self, name=None, **fields):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding='utf-8') as f:
            lines = [json.loads(line) for line in f.read().split('\n')[:-1]]
        return [e for e in lines if name in (None, e['event'])
                and all(e.get(k) == v for k, v in fields.items())]

    def open(self, tag, payload=(), flags=(), restarts=True):
        ours = [f'--t-log={self.log}', f'--t-tag={tag}', *flags]
        if restarts:
            ours.append(f'--t-go={self.go}')
        subprocess.run(['/usr/bin/open', '-n', self.app.path, '--args', *ours, *payload], check=True)
        first = until(lambda: self.events('start', tag=tag), 20)
        if not first:
            raise RuntimeError(f'the test app did not start ({tag})')
        until(lambda: first[0]['pid'] in self.app.listed(), 10)
        time.sleep(0.7)
        return first[0]

    def opens(self):
        if not os.path.exists(self.app.opened):
            return []
        with open(self.app.opened) as f:
            return f.read().split()

    def settings(self, *flags):
        with open(self.app.settings, 'w', encoding='utf-8') as f:
            f.write('\n'.join([f'--t-log={self.log}', *flags]) + '\n')

    def restart(self):
        with open(self.go, 'w'):
            pass

    def second(self, tag, timeout=20):
        found = until(lambda: len(self.events('start', tag=tag)) > 1 and self.events('start', tag=tag), timeout)
        return found[1] if found else None

    def dump(self):
        for e in self.events():
            print('        ', json.dumps(e, ensure_ascii=False))
        print('         opened:', self.opens())
        print('        ', self.observed().replace('\n', '\n         '))

    def close(self):
        self.app.kill()
        self.observer.kill()
        self.observer.wait()
        self.seen.close()
        Run.current = None


def decoded(event):
    return [bytes.fromhex(a).decode() for a in event['args']]


def helpers():
    return [l for l in output('/bin/ps', '-axww', '-o', 'pid=', '-o', 'args=').splitlines() if 'tele-relaunch' in l]


def check_new(run, old, tag, payload=PAYLOAD, mode='reuse', opens=('plain',),
              others=(), after=True, left=True, timeout=20, helper=True):
    before = len(failures)
    new = run.second(tag, timeout)
    if not check('a new instance started', bool(new)):
        run.dump()
        return None
    check('new pid', new['pid'] != old['pid'])
    check('arguments intact', decoded(new) == list(payload), decoded(new))
    if after:
        gone = run.events('exit', pid=old['pid'])
        moment = new['started' if run.app.spy else 'time']
        check('old process ran its last line first', bool(gone) and moment > gone[0]['time'])
        check('old process was gone', not new['oldAlive'])
        if left:
            check('old process had left LaunchServices', not new['oldListed'])
        check('debug variables not passed on', not new['alsoft'])
    if helper:
        lines = [e['text'] for e in run.events('log', pid=old['pid'])]
        check(f"helper started in mode '{mode}'", any(f"mode '{mode}'" in l for l in lines), lines)
        check('helper finished', until(lambda: not helpers(), 20), helpers())
    else:
        time.sleep(5)
    if run.app.spy:
        check(f"opened: {' '.join(opens) or 'never'}", run.opens() == list(opens), run.opens())
    want = sorted([new['pid'], *others])
    check('running instances', run.app.processes() == want and run.app.listed() == want,
          f'want {want}, processes {run.app.processes()}, listed {run.app.listed()}')
    check('nothing else started', len(run.events('start', tag=tag)) == 2)
    if after:
        seen = [l.split() for l in run.observed().splitlines() if l != 'ready']
        ended = [float(l[0]) for l in seen if 'DidTerminate' in l[1] and int(l[2]) == old['pid']]
        began = [float(l[0]) for l in seen if 'LaunchApplication' in l[1] and int(l[2]) == new['pid']]
        if ended and began:
            if left:
                check('workspace: old terminated before new launched', ended[0] < began[0], [ended, began])
            print(f'        launched {began[0] - ended[0]:.3f} s after the old one was reported as terminated')
        else:
            note(f'workspace notifications missing: ended {ended}, began {began}')
    if len(failures) > before:
        run.dump()
    return new


def query_codes():
    print('\nthe osascript query in the helper')
    js = re.search(r"-e '(.*?)' \"\$pid\"", HELPER, re.S).group(1)

    def ask(pid):
        started = time.time()
        done = subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-e', js, str(pid), MAIN.identifier],
                              capture_output=True, text=True, timeout=30)
        return done.returncode, done.stderr.strip(), round(time.time() - started, 2)

    MAIN.kill()
    dead = subprocess.Popen(['/usr/bin/true'])
    dead.wait()
    for name, count, pid, want in (
            ('nothing runs', 0, lambda p: dead.pid, 40),
            ('only the old one runs', 1, lambda p: p[0], 41),
            ('only another one runs', 1, lambda p: dead.pid, 42),
            ('both run', 2, lambda p: p[0], 43)):
        while len(MAIN.listed()) < count:
            known = len(MAIN.listed())
            subprocess.run(['/usr/bin/open', '-n', MAIN.path, '--args', '--t-log=/dev/null'], check=True)
            if not until(lambda: len(MAIN.listed()) > known, 20):
                break
        code, error, took = ask(pid(MAIN.listed()))
        check(f'{name}: {want}', code == want, f'got {code} {error}')
        print(f'        took {took} s')
    MAIN.kill()


def plain(app, title, **options):
    run = Run(app, title)
    old = run.open('A', PAYLOAD)
    run.restart()
    check_new(run, old, 'A', **options)
    run.close()


def scenarios():
    plain(App('exact', spy=False), 'restart, the helper exactly as in tele')
    plain(MAIN, 'restart, open calls recorded')

    run = Run(MAIN, 'restart without any arguments')
    old = run.open('A', [], ['--t-bare'])
    run.settings('--t-tag=A', f"--t-old={old['pid']}")
    run.restart()
    check_new(run, old, 'A', payload=[])
    run.close()

    run = Run(MAIN, 'restart, the old process needs 5 more seconds to exit')
    old = run.open('A', PAYLOAD, ['--t-exit-delay=5'])
    run.restart()
    check_new(run, old, 'A')
    run.close()

    run = Run(MAIN, 'restart after an update replaced Contents')
    old = run.open('A', PAYLOAD)
    fresh = App('main', version='2.0', folder=os.path.join(WORK, 'update'))
    os.rename(MAIN.path + '/Contents', fresh.path + '/Contents.old')
    os.rename(fresh.path + '/Contents', MAIN.path + '/Contents')
    MAIN.register()
    run.restart()
    new = check_new(run, old, 'A')
    check('the new version runs', bool(new) and new['version'] == '2.0', new and new['version'])
    run.close()

    run = Run(MAIN, 'restart while another instance runs with other arguments')
    other = run.open('other', ['-workdir', '/tmp/other/'], restarts=False)
    old = run.open('A', PAYLOAD)
    run.restart()
    check_new(run, old, 'A', mode='new', opens=['new'], others=[other['pid']])
    check('the other instance kept running', len(run.events('start', tag='other')) == 1)
    run.close()

    run = Run(MAIN, 'reopened by hand while the old process exits, restart with arguments')
    old = run.open('A', PAYLOAD, ['--t-exit-delay=4'])
    run.restart()
    until(lambda: run.events('relaunch'), 10)
    manual = run.open('manual', restarts=False)
    new = check_new(run, old, 'A', opens=['new'], others=[manual['pid']])
    if new:
        waited = new['started'] - run.events('exit', pid=old['pid'])[0]['time']
        check('the one opened by hand got 2 s to start first', waited > 2, waited)
    run.close()

    run = Run(MAIN, 'reopened by hand while the old process exits, restart with -noupdate only')
    old = run.open('A', ['-noupdate'], ['--t-exit-delay=4', '--t-bare'])
    run.settings('--t-tag=A', f"--t-old={old['pid']}")
    run.restart()
    until(lambda: run.events('relaunch'), 10)
    manual = run.open('manual', restarts=False)
    until(lambda: run.events('exit', pid=old['pid']), 10)
    time.sleep(1)
    check('helper finished', until(lambda: not helpers(), 20), helpers())
    check('only the one opened by hand runs', MAIN.processes() == [manual['pid']], MAIN.processes())
    check('opened: plain', run.opens() == ['plain'], run.opens())
    run.close()

    run = Run(MAIN, 'reopened by hand, and that one quits right after')
    old = run.open('A', ['-noupdate'], ['--t-exit-delay=4', '--t-bare'])
    run.settings('--t-tag=A', f"--t-old={old['pid']}")
    run.restart()
    until(lambda: run.events('relaunch'), 10)
    run.open('manual', flags=[f"--t-die-with={old['pid']}"], restarts=False)
    new = run.second('A', 20)
    check('the helper started another one', bool(new))
    check('arguments intact', bool(new) and decoded(new) == ['-noupdate'])
    check('helper finished', until(lambda: not helpers(), 20), helpers())
    check('one instance runs', bool(new) and MAIN.processes() == [new['pid']], MAIN.processes())
    print('        opened:', ' '.join(run.opens()))
    if not new:
        run.dump()
    run.close()

    run = Run(MAIN, 'an empty argument')
    old = run.open('A', ['-a', '', '-b'])
    run.restart()
    new = run.second('A')
    note(f'empty argument arrives as {new and decoded(new)}, sent as {old and decoded(old)}')
    run.close()

    plain(App('noosa', change=replaced('/usr/bin/osascript', '/nonexistent/osascript')),
          'osascript is missing', opens=['new'], left=False)
    plain(App('noopen', change=replaced(OPEN, '/nonexistent/open "$@"'), spy=False),
          'open is missing, the helper starts the binary itself')
    plain(App('nosh', change=replaced('R"sh(\n', 'R"sh(\nif (\n')),
          'the helper dies at once, tele launches directly', opens=[], after=False, helper=False)

    if not OPTIONS.no_hang:
        run = Run(MAIN, 'the old process hangs for 60 s')
        old = run.open('A', PAYLOAD, ['--t-exit-delay=60'])
        run.restart()
        new = run.second('A', 60)
        if check('a new instance started', bool(new)):
            asked = run.events('relaunch')[0]['time']
            waited = new['time'] - asked
            check('after about 30 s', 29 < waited < 59, waited)
            check('the old one still ran', new['oldAlive'])
            check('opened: new', run.opens() == ['new'], run.opens())
            check('arguments intact', decoded(new) == PAYLOAD, decoded(new))
            until(lambda: run.events('exit', pid=old['pid']), 40)
            time.sleep(5)
            check('one instance runs in the end', MAIN.processes() == [new['pid']], MAIN.processes())
        else:
            run.dump()
        run.close()


def dock_icons():
    script = 'JSON.stringify(Application("System Events").processes.byName("Dock").lists[0].uiElements.name())'
    try:
        done = subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-e', script], capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        raise RuntimeError('system events did not answer in 60 s, probably a permission dialog')
    if done.returncode:
        raise RuntimeError(done.stderr.strip())
    return json.loads(done.stdout).count(MAIN.name)


def pinned_icons():
    end = time.time() + 20
    while True:
        try:
            count = dock_icons()
            if count or time.time() > end:
                return count
        except RuntimeError:
            if time.time() > end:
                raise
        time.sleep(1)


def dock_counts(flags):
    counts = []
    for i in range(4):
        run = Run(MAIN, f"dock, {'tele 33 way' if flags else 'helper'}, restart {i + 1}")
        run.open('A', ['-noupdate'], ['--t-exit-delay=0.3', *flags])
        run.restart()
        if not run.second('A'):
            raise RuntimeError('the app did not come back')
        time.sleep(6)
        count = dock_icons()
        if count > 1:
            time.sleep(4)
            count = min(count, dock_icons())
        print(f'        icons: {count}, opened: {" ".join(run.opens()) or "directly"}')
        counts.append(count)
        run.close()
        time.sleep(2)
    return counts


def dock():
    print('\ndock icons with the app pinned')
    saved = os.path.join(WORK, 'dock.plist')
    MAIN.kill()
    try:
        subprocess.run(['defaults', 'export', 'com.apple.dock', saved], check=True)
        tile = ('<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key>'
                f'<string>{MAIN.path}</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>')
        subprocess.run(['defaults', 'write', 'com.apple.dock', 'show-recents', '-bool', 'false'], check=True)
        subprocess.run(['defaults', 'write', 'com.apple.dock', 'persistent-apps', '-array-add', tile], check=True)
        subprocess.run(['killall', 'Dock'], check=True)
        time.sleep(5)
        pinned = pinned_icons()
        if pinned != 1:
            raise RuntimeError(f'{pinned} icons after pinning the app')
        counts = dock_counts([])
        control = dock_counts(['--t-direct'])
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        return [f'dock: could not run ({" ".join(str(error).split())})']
    finally:
        if Run.current:
            Run.current.close()
        if os.path.exists(saved):
            subprocess.run(['defaults', 'import', 'com.apple.dock', saved], check=False)
            subprocess.run(['killall', 'Dock'], check=False)
    if max(counts) > 1:
        failures.append('dock: a second icon')
        return [f'dock: FAILED, a second icon with the helper (icons per restart {counts}, tele 33 way {control})']
    if min(counts + control) < 1:
        return [f'dock: could not run (the icon was missing, icons per restart {counts}, tele 33 way {control})']
    if max(control) > 1:
        return [f'dock: verified (one icon after every restart, tele 33 way {control})']
    return ['dock: control did not reproduce the old bug (one icon with and without the helper)']


def summary(lines):
    print()
    for line in lines:
        print(line)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f:
            f.write(''.join(f'- {line}\n' for line in lines))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--source', metavar='launcher_mac.mm', help='take the helper from this file instead of the patch')
    parser.add_argument('--dock', action='store_true', help='also pin the app to the dock and count its icons. restarts the '
                        'dock, puts its settings back afterwards, needs accessibility access for the terminal')
    parser.add_argument('--keep', action='store_true', help='leave the apps and logs in ~/mac-relaunch-test')
    parser.add_argument('--no-hang', action='store_true', help='skip the 30 s timeout check')
    OPTIONS = parser.parse_args()
    if sys.platform != 'darwin':
        sys.exit('run.py: macos only')
    HELPER = extract.helper(OPTIONS.source)
    shutil.rmtree(WORK, ignore_errors=True)
    os.makedirs(os.path.join(WORK, 'logs'))
    version = 'macos ' + output('sw_vers', '-productVersion').strip() + ' ' + output('uname', '-m').strip()
    print(version)
    OBSERVER = os.path.join(WORK, 'observer')
    subprocess.run(['clang++', '-std=c++20', '-Wall', '-Wextra', '-Wno-unused-parameter',
                    os.path.join(HERE, 'observer.mm'), '-framework', 'Cocoa', '-o', OBSERVER], check=True)
    MAIN = App('main')
    docked = ['dock: not checked (no --dock)']
    try:
        query_codes()
        scenarios()
        if OPTIONS.dock:
            docked = dock()
    except RuntimeError as error:
        failures.append(f'stopped early, {error}')
    finally:
        if Run.current:
            Run.current.close()
        if not OPTIONS.keep:
            for name in os.listdir(os.path.join(WORK, 'apps')):
                if name.endswith('.app'):
                    subprocess.run([LSREGISTER, '-u', os.path.join(WORK, 'apps', name)], check=False)
            shutil.rmtree(WORK, ignore_errors=True)
    summary([version, *('note: ' + line for line in notes), *docked,
             'failed: ' + ', '.join(failures) if failures else 'all checks passed'])
    sys.exit(1 if failures else 0)
