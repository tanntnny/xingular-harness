#!/usr/bin/env python3
"""Exercise the production Harness terminal and Pi SDK against a loopback SSE provider.

This is a transport fixture, not an AgentSession replacement. Every request goes through
Pi model selection, request streaming, real native tools, the Harness gate/socket, actual
terminal input, and the production run writer. No user credentials or private profiles load.
Run `npm run build` first, then `python3 scripts/verify-terminal.py`.
The report and raw PTY captures are retained in the printed disposable output directory.
"""
import argparse
import base64
import errno
import fcntl
import gzip
import hashlib
import http.server
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import signal
import struct
import subprocess
import tempfile
import termios
import threading
import time

REPOSITORY = Path(__file__).resolve().parent.parent
QUESTION_SELECTED_BG = '#193322'
QUESTION_ACTION_BG = '#35754a'
QUESTION_NOTE_LABEL = '#b3b9f4'
try:
    import pyte  # Optional: matches text on the rendered screen, not only in the raw byte stream.
except ImportError:
    pyte = None
ANSI = re.compile(r'\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>]')


def normalized(value):
    return ANSI.sub('', value.decode('utf-8', errors='replace') if isinstance(value, (bytes, bytearray)) else value)


def has_truecolor_background(raw, color):
    channels = bytes.fromhex(color.removeprefix('#'))
    pattern = rb'\x1b\[[0-9;]*48;2;' + b';'.join(str(channel).encode() for channel in channels) + rb'(?:;[0-9]+)*m'
    return re.search(pattern, raw) is not None


def has_truecolor_foreground(raw, color):
    channels = bytes.fromhex(color.removeprefix('#'))
    pattern = rb'\x1b\[[0-9;]*38;2;' + b';'.join(str(channel).encode() for channel in channels) + rb'(?:;[0-9]+)*m'
    return re.search(pattern, raw) is not None


def has_styled_text(raw, color, text):
    channels = bytes.fromhex(color.removeprefix('#'))
    pattern = (rb'\x1b\[[0-9;]*38;2;' + b';'.join(str(channel).encode() for channel in channels)
               + rb'(?:;[0-9]+)*m(?:\x1b\[[0-9;]*m)*' + re.escape(text))
    return re.search(pattern, raw) is not None


def list_text_column(rows, start, cont, label):
    """The column where a list item's text starts, after checking that its wrapped rows hang under it.

    `start` opens the item's text and `cont` closes it, so every row from after the first through the
    one holding `cont` is a wrapped row of that item.
    """
    first = next((index for index, row in enumerate(rows) if start in row), None)
    last = next((index for index, row in enumerate(rows) if cont in row), None)
    assert first is not None and last is not None, f'{label}: {start!r} and {cont!r} are not both on screen'
    assert last > first, f'{label}: the item did not wrap, so its indent cannot be checked'
    column = rows[first].index(start)
    for index in range(first + 1, last + 1):
        indent = len(rows[index]) - len(rows[index].lstrip(' '))
        assert indent == column, f'{label}: wrapped row {rows[index]!r} starts at column {indent}, but the item text starts at {column}'
    return column


def has_slim_scrollbar_at_right_edge(output, width):
    glyph = '▕'.encode()
    for marker in re.finditer(re.escape(glyph), output):
        cursor_positions = list(re.finditer(rb'\x1b\[(\d+);(\d+)H', output[:marker.start()]))
        if cursor_positions and int(cursor_positions[-1].group(2)) >= width - 2:
            return True
    return False


def assert_status_effort(terminal, effort):
    if terminal.screen is None:
        return
    rows = [line for line in terminal.screen.display if line.strip()][-4:]
    assert any(effort in line for line in rows), f'The status bar did not keep {effort} effort: {terminal.screen.display[-8:]!r}'


def assert_prompt_gutter(terminal, marker, first_line, second_line, wrapped_word, label):
    if terminal.screen is None:
        return
    rows = terminal.screen.display
    first_rows = [line for line in rows if first_line in line]
    assert first_rows, f'{label}: PTY screen did not show {first_line!r}: {rows!r}'
    assert all(0 <= line.find(marker) < line.find(first_line) for line in first_rows), f'{label}: {marker!r} was not in the first-row gutter'
    continuation_rows = [line for line in rows if second_line in line]
    assert continuation_rows, f'{label}: PTY screen did not show {second_line!r}: {rows!r}'
    assert all(line.find(marker) < 0 or line.find(marker) > line.find(second_line) for line in continuation_rows), f'{label}: {marker!r} repeated on an explicit continuation row'
    wrapped_rows = [line for line in rows if wrapped_word in line]
    assert len(wrapped_rows) >= 2, f'{label}: input did not soft-wrap across multiple rows: {rows!r}'
    assert all(line.find(marker) < 0 or line.find(marker) > line.find(wrapped_word) for line in wrapped_rows), f'{label}: {marker!r} repeated on a soft-wrapped row: {wrapped_rows!r}'


def assert_command_highlighting(terminal, command, argument, highlighted, label):
    if terminal.screen is None:
        return
    argument_x, row = terminal.locate(argument)
    visible = terminal.screen.display[row - 1]
    command_x = visible.rfind(command, 0, argument_x - 1)
    assert command_x >= 0, f'{label}: command token was not on the argument row: {visible!r}'
    command_color = terminal.screen.buffer[row - 1][command_x].fg
    argument_color = terminal.screen.buffer[row - 1][argument_x - 1].fg
    if highlighted:
        assert command_color != argument_color, f'{label}: command token and argument used the same color {command_color!r}'
    else:
        assert command_color == argument_color, f'{label}: unknown token was highlighted ({command_color!r} != {argument_color!r})'


def wireframe_fixture(mark):
    frame_width = 80
    inner_width = frame_width - 2

    def panel_row(text, edge='aligned'):
        row = '|' + text[:inner_width].ljust(inner_width) + '|'
        if edge == 'missing':
            return row[:-1].rstrip()
        if edge == 'shifted':
            return row[:-2] + '| '
        return row

    title = ' Empty welcome '
    rule_space = inner_width - len(title)
    top = '+' + '-' * (rule_space // 2) + title + '-' * (rule_space - rule_space // 2) + '+'
    lines = [top,
             panel_row(f'{mark}_FOCUS: Masthead' + ' ' * 36 + 'NEIGHBOR'),
             '-----',
             ' +----------------------+----------------------+',
             ' | Product name         | Session history      |',
             ' +----------------------+----------------------+',
             ' | /resume              | Recent conversation  |',
             ' | /model               | Neighboring panel    |',
             ' +----------------------+----------------------+',
             panel_row('[x orange]', 'missing'),
             panel_row('[AGENT blue display]', 'shifted'),
             panel_row('Welcome.'),
             panel_row('One run, done well.'),
             panel_row('Ask anything, or /help ...'),
             panel_row('model / thinking')]
    lines += [panel_row(f'Context row {number:02d}', 'missing' if number == 2 else 'shifted' if number == 3 else 'aligned') for number in range(7)]
    lines += [panel_row(f'{mark}_BOTTOM'), '+' + '-' * inner_width + '+']
    assert len(lines) <= 24, 'Question wireframe fixture exceeds 24 rows'
    assert all(len(line) <= 80 for line in lines), 'Question wireframe fixture exceeds 80 columns'
    return '\n'.join(lines)


def current_user_message(messages):
    """Skip Harness session-state updates without looking through an earlier user turn."""
    for index in range(len(messages) - 1, -1, -1):
        item = messages[index]
        if item.get('role') != 'user':
            continue
        content = item.get('content', '')
        text = ' '.join(part.get('text', '') for part in content if isinstance(part, dict) and part.get('type') == 'text') if isinstance(content, list) else str(content)
        if ('Todo for this run:' in text and
                ('This is the first turn in this native session.' in text or
                 'This run continues the conversation; the todo list resets for each run.' in text)):
            continue
        return index, text
    return -1, ''


UPDATE_FIXTURE_VERSION = '99.0.0-unstable'


class LocalProvider(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    requests = []
    update_checks = []
    root = None

    def log_message(self, *args):
        pass

    def do_GET(self):
        if '/-/package/' in self.path:
            # The npm dist-tags document for --update-only; the newer unstable version is far ahead on purpose.
            LocalProvider.update_checks.append(self.path)
            body = json.dumps({'latest': '1.2.0', 'unstable': UPDATE_FIXTURE_VERSION}).encode()
        else:
            body = json.dumps({'object': 'list', 'data': [{'id': 'terminal-verifier', 'object': 'model'}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        messages = request.get('messages', [])
        user_index, user = current_user_message(messages)
        probe = user.lower()
        results = [item for item in messages[user_index + 1:] if item.get('role') == 'tool']
        index = len(results)
        sequence = []
        if 'verify-todo' in probe:
            sequence = [('todo_write', {'items': [
                {'text': 'CHECK_DONE: Completed row ' + 'wrapping word ' * 13 + 'CHECK_WRAP_TAIL', 'status': 'completed'},
                {'text': 'CHECK_ACTIVE: Active row', 'status': 'in_progress'},
                {'text': 'CHECK_PENDING: Pending row', 'status': 'pending'}
            ]})]
        elif 'verify-flow' in probe:
            outside_write = LocalProvider.root.parent / f'approved-write-{LocalProvider.root.name}.txt'
            bash_command = f"printf 'LOCAL_BASH_EXECUTED\\n' | tee {shlex.quote(str(outside_write))}"
            sequence = [
                ('read', {'path': str(LocalProvider.root / 'fixture.txt')}),
                ('bash', {'command': bash_command, 'workspaceWriteScope': 'outside'})]
        elif 'verify-wireframe' in probe:
            sequence = [('ask_user', {'questions': [{
                'summary': 'UI layout', 'question': 'Compare contextual layouts', 'uiSketch': True,
                'options': [
                    {'label': 'Short', 'description': 'DESC_A contextual masthead choice.', 'recommended': True, 'sketch': wireframe_fixture('A')},
                    {'label': 'LongMastheadLabelWithoutSpaces', 'description': 'DESC_B retains neighboring panels.', 'sketch': wireframe_fixture('B')}
                ]
            }]})]
        elif 'verify-question-layout' in probe:
            sequence = [('ask_user', {'questions': [{
                'summary': 'Dock layout', 'question': 'LAYOUT_QUESTION_TITLE: Choose a configuration for this test.',
                'options': [
                    {'label': 'Tool gate', 'description': 'Check approvals, denials, or standing permissions for every tool call.', 'recommended': True},
                    {'label': 'Sessions and runs', 'description': 'Check run creation, state, event handling, or recovery behavior.'},
                    {'label': 'Terminal', 'description': 'Check the xagent user interface, commands, or interaction flow.'},
                    {'label': 'Other', 'description': 'Describe another Harness area or test scenario, including the surrounding workflow and relevant constraints; LAYOUT_DESC_4_END.'}
                ]
            }]})]
        elif 'verify-batch' in probe:
            sequence = [('ask_user', {'questions': [
                {'summary': 'Batch choice', 'question': 'LOCAL_BATCH_CHOICE', 'uiSketch': True, 'options': [{'label': 'Batch A', 'description': 'First batch answer', 'recommended': True, 'sketch': '+----------+\n|A_SKETCH  |\n+----------+'}, {'label': 'Batch B', 'description': 'Second batch answer', 'sketch': '+----------+\n|B_SKETCH  |\n|DETAIL 1  |\n|DETAIL 2  |\n|DETAIL 3  |\n|DETAIL 4  |\n|DETAIL 5  |\n+----------+'}], 'multiSelect': True},
                {'summary': 'Batch reason', 'question': 'LOCAL_BATCH_REASON', 'options': [
                    {'label': 'Reason A', 'description': 'Use reason A.', 'recommended': True},
                    {'label': 'Reason B', 'description': 'Use reason B.'}
                ]}]})]
        elif 'verify-plan' in probe and 'revise' not in probe:
            sequence = [('ask_user', {'questions': [
                {'summary': 'Plan choice', 'question': 'LOCAL_PLAN_QUESTION', 'options': [{'label': 'Research first', 'description': 'Use the safe research path.', 'recommended': True}]}]})]
        elif 'verify-deny' in probe or 'verify-approval-cancel' in probe:
            decision = 'denied' if 'verify-deny' in probe else 'cancelled'
            outside_write = LocalProvider.root.parent / f'{decision}-write-{LocalProvider.root.name}.txt'
            bash_command = f"printf 'blocked\\n' > {shlex.quote(str(outside_write))}"
            sequence = [('bash', {'command': bash_command, 'workspaceWriteScope': 'outside'})]
        elif 'verify-question-cancel' in probe:
            sequence = [('ask_user', {'questions': [{'summary': 'Cancel check', 'question': 'LOCAL_CANCEL_QUESTION', 'options': [{'label': 'Continue', 'description': 'Continue with the test.', 'recommended': True}]}]})]
        offered = [tool.get('function', {}).get('name') for tool in request.get('tools', [])]
        parts = messages[user_index].get('content') if user_index >= 0 else None
        images = sum(1 for part in parts if isinstance(part, dict) and part.get('type') == 'image_url') if isinstance(parts, list) else 0
        LocalProvider.requests.append({'at': time.time(), 'path': self.path, 'user': user, 'toolResults': index, 'tools': offered, 'images': images})
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'close')
        self.end_headers()

        def chunk(delta=None, finish=None, usage=None):
            value = {'id': 'local-verifier', 'object': 'chat.completion.chunk', 'created': int(time.time()),
                     'model': 'terminal-verifier', 'choices': [{'index': 0, 'delta': delta or {}, 'finish_reason': finish}]}
            if usage:
                value['usage'] = usage
            self.wfile.write(('data: ' + json.dumps(value) + '\n\n').encode())
            self.wfile.flush()

        try:
            chunk({'role': 'assistant'})
            chunk({'reasoning_content': 'LOCAL_THINKING: inspect the real isolated fixture. '})
            time.sleep(0.08)
            if 'verify-cancel' in probe or 'verify-stop' in probe:
                for number in range(200):
                    chunk({'content': f'CANCEL_STREAM_{number:03d} '})
                    time.sleep(0.08)
            elif index < len(sequence):
                name, arguments = sequence[index]
                chunk({'content': f'LOCAL_STAGE_{index}: running {name}.\n'})
                chunk({'tool_calls': [{'index': 0, 'id': f'local_tool_{index}', 'type': 'function', 'function': {'name': name, 'arguments': ''}}]})
                encoded = json.dumps(arguments)
                for part in [encoded[:len(encoded)//2], encoded[len(encoded)//2:]]:
                    chunk({'tool_calls': [{'index': 0, 'function': {'arguments': part}}]})
                    time.sleep(0.05)
                chunk(finish='tool_calls', usage={'prompt_tokens': 40 + index, 'completion_tokens': 15, 'total_tokens': 55 + index})
                self.wfile.write(b'data: [DONE]\n\n')
                self.wfile.flush()
                return
            else:
                if 'implement the reviewed plan' in probe:
                    texts = ['LOCAL_IMPLEMENTED: ', 'the plan was carried out.\n']
                elif 'verify-markdown' in probe:
                    numbered_items = []
                    # Three short lists, starting at 1, 10 and 100: a hundred items scroll the first markers off the screen.
                    for number in (1, 2, 10, 11, 100, 101):
                        marker = {1: ('ONE_DIGIT_START', 'ONE_DIGIT_CONT'),
                                  10: ('TWO_DIGIT_START', 'TWO_DIGIT_CONT'),
                                  100: ('THREE_DIGIT_START', 'THREE_DIGIT_CONT')}.get(number)
                        if number == 1:
                            body = 'ONE_DIGIT_START The first numbered item, written at length so that it wraps, because ordered\nONE_DIGIT_CONT lists sometimes render their markers differently from unordered ones and the continuation indent needs the same check as above.'
                        else:
                            body = f'Numbered item {number}.' if marker is None else f'{marker[0]} ' + 'word ' * 25 + f'{marker[1]} ordered continuation'
                        numbered_items.append(('\nA new ordered list.\n\n' if number in (10, 100) else '') + f'{number}. {body}\n')
                    texts = [
                        'LOCAL_MARKDOWN_START\n',
                        '# Primary heading\n\n',
                        '## Secondary heading\n\n',
                        '[Harness docs](https://example.test/docs)\n\n',
                        '[Missing note](missing-note.md)\n\n',
                        '**bold**, *italic*, ~~deleted~~, and `inline code`.\n\n',
                        '```py\nprint("hello")\n```\n\n',
                        '```bash\necho "ready"\n```\n\n',
                        '```ts\nconst answer = 42\n```\n\n',
                        '> Quoted guidance.\n\n',
                        '- unordered item\n1. ordered item\n- [x] complete\n- [ ] pending\n\n',
                        *numbered_items,
                        '\n\n',
                        '- BULLET_START ' + 'word ' * 25 + 'BULLET_CONT unordered continuation\n\n',
                        '- NESTED_BULLET_START ' + 'word ' * 20 + 'NESTED_PARENT_CONT parent continuation\n  - NESTED_CHILD_START ' + 'word ' * 20 + 'NESTED_CHILD_CONT nested continuation\n\n',
                        '| Name | Value |\n| --- | --- |\n| Markdown | styled |\n\n',
                        '---\n\n![Alt text](https://example.test/image.png)\n',
                        'LOCAL_MARKDOWN_DONE'
                    ]
                elif 'verify-plan' in probe:
                    texts = ['LOCAL_PLAN: here is the plan. ', '<proposed_plan>', '# Verified plan\n\n', '1. Read `fixture.txt`.\n', '2. Confirm the result.\n', '</proposed_plan>']
                elif 'verify-scroll-latest' in probe:
                    rows = '\n\n'.join(f'LOCAL_SCROLL_ROW_{number:02d}' for number in range(40))
                    texts = [f'LOCAL_SCROLL_START\n\n{rows}\n\nLOCAL_SCROLL_TAIL']
                else:
                    texts = ['LOCAL_FINAL: ', 'real SDK ', 'and terminal ', 'completed. ', 'Unicode 知識 🧠.\n']
                for text in texts:
                    chunk({'content': text})
                    time.sleep(0.07)
            chunk(finish='stop', usage={'prompt_tokens': 43, 'completion_tokens': 20, 'total_tokens': 63})
            self.wfile.write(b'data: [DONE]\n\n')
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self.close_connection = True


class Terminal:
    # Extra variables for every terminal this run starts (--update-only points the update check here).
    extra_env = {}

    def __init__(self, command, cwd, width, height, output):
        self.master, self.slave = pty.openpty()
        self.before = termios.tcgetattr(self.slave)
        self.output = output
        self.data = bytearray()
        self.width, self.height = width, height
        # A renderer that rewrites only changed cells may never emit a phrase contiguously.
        self.screen = pyte.Screen(width, height) if pyte else None
        self.screen_stream = pyte.ByteStream(self.screen) if pyte else None
        self.resize(width, height, initial=True)
        environment = {key: value for key, value in os.environ.items()
                       if not key.upper().endswith(('_API_KEY', '_AUTH_TOKEN', '_OAUTH_TOKEN', '_ACCESS_TOKEN'))
                       and key not in ['PI_CODING_AGENT_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']}
        environment.update({'TERM': 'xterm-256color', 'COLORTERM': 'truecolor'})
        environment.update(Terminal.extra_env)
        # These checks drive the window's own harness: its fatal-error exit codes and the account-switch text
        # are that harness's. The daemon has its own run (VERIFY_TERMINAL_DAEMON=1).
        if os.environ.get('VERIFY_TERMINAL_DAEMON') != '1':
            environment['XINGULAR_DAEMON'] = '0'

        def control_terminal():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        supervisor = ('import json, subprocess, sys, termios; '
                      'before=termios.tcgetattr(0); '
                      'result=subprocess.run(json.loads(sys.argv[1])); '
                      'after=termios.tcgetattr(0); '
                      'print(\"VERIFY_TTY_RESTORED=\"+str(before==after), flush=True); '
                      'sys.exit(result.returncode)')
        self.process = subprocess.Popen(['python3', '-c', supervisor, json.dumps(command)], cwd=cwd, env=environment, stdin=self.slave, stdout=self.slave,
                                        stderr=self.slave, preexec_fn=control_terminal, close_fds=True)
        self.snapshots = []

    def resize(self, width, height, initial=False):
        fcntl.ioctl(self.slave, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))
        self.width, self.height = width, height
        if getattr(self, 'screen', None) is not None:
            self.screen.resize(height, width)
        if not initial:
            os.killpg(self.process.pid, signal.SIGWINCH)

    def read(self, duration=0.1):
        deadline = time.monotonic() + duration
        while time.monotonic() < deadline:
            ready, _, _ = select.select([self.master], [], [], max(0.0, min(0.05, deadline - time.monotonic())))
            if ready:
                try:
                    part = os.read(self.master, 1024 * 128)
                except OSError as error:
                    if error.errno == errno.EIO:
                        return
                    raise
                if not part:
                    return
                self.data.extend(part)
                if self.screen_stream is not None:
                    try:
                        self.screen_stream.feed(part)
                    except Exception:
                        pass
                # Startup can fail after emitting a query but before the emulator replies.
                # Darwin returns EIO once the controlling tty has already gone away.
                replies = []
                if b'\x1b[6n' in part:
                    replies.append(b'\x1b[1;1R')
                if b'\x1b[c' in part:
                    replies.append(b'\x1b[?1;2c')
                for reply in replies:
                    try:
                        os.write(self.master, reply)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise

    def send(self, text):
        os.write(self.master, text.encode() if isinstance(text, str) else text)
        self.read(0.12)

    def type_text(self, text):
        for character in text:
            self.send(character)

    def click(self, x, y):
        self.send(f'\x1b[<0;{x};{y}M')
        self.send(f'\x1b[<0;{x};{y}m')

    def ctrl_click(self, x, y):
        self.send(f'\x1b[<16;{x};{y}M')
        self.send(f'\x1b[<16;{x};{y}m')

    def move(self, x, y):
        self.send(f'\x1b[<35;{x};{y}M')

    def scroll(self, x, y, direction='up'):
        button = 64 if direction == 'up' else 65
        self.send(f'\x1b[<{button};{x};{y}M')

    def locate(self, needle):
        if self.screen is None:
            raise AssertionError('Install pyte to locate terminal controls for mouse verification')
        for y, line in enumerate(self.screen.display):
            x = line.find(needle)
            if x >= 0:
                return x + 1, y + 1
        raise AssertionError(f'Could not locate {needle!r} on the PTY screen: {self.screen.display!r}')

    def click_text(self, needle):
        x, y = self.locate(needle)
        self.click(x, y)

    def blank_rows_before(self, needle):
        _, y = self.locate(needle)
        count = 0
        for line in reversed(self.screen.display[:y - 1]):
            if line.strip(' │█▕'):
                break
            count += 1
        return count

    def assert_blank_rows_before(self, needle, expected, label):
        actual = self.blank_rows_before(needle)
        if actual != expected:
            raise AssertionError(f'{label}: expected {expected} blank row(s) above {needle!r}, found {actual}')

    def assert_blank_line_before(self, needle, label):
        if self.blank_rows_before(needle) < 1:
            raise AssertionError(f'{label}: expected a blank row above {needle!r}')

    def assert_blank_line_after(self, needle, label):
        _, y = self.locate(needle)
        if y >= self.height or self.screen.display[y].strip(' │█▕'):
            raise AssertionError(f'{label}: expected a blank row below {needle!r}; rows {self.screen.display[max(0, y - 2):y + 2]!r}')

    def wait(self, needle, start=0, timeout=35):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.read(0.08)
            if needle in normalized(self.data[start:]):
                return
            if self.screen is not None and any(needle in line for line in self.screen.display):
                return
            if self.process.poll() is not None:
                break
        raise AssertionError(f'PTY did not show {needle!r}; exit={self.process.poll()}; tail={normalized(self.data[-5000:])!r}')

    def wait_any(self, needles, start=0, timeout=35):
        """Waits for the first of several texts, for a label the terminal may show by id or by display name."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.read(0.08)
            shown = normalized(self.data[start:])
            screen = '\n'.join(self.screen.display) if self.screen is not None else ''
            for needle in needles:
                if needle in shown or needle in screen:
                    return needle
            if self.process.poll() is not None:
                break
        raise AssertionError(f'PTY did not show any of {needles!r}; exit={self.process.poll()}; tail={normalized(self.data[-5000:])!r}')

    def wait_regex(self, pattern, start=0, timeout=35):
        deadline = time.monotonic() + timeout
        compiled = re.compile(pattern)
        while time.monotonic() < deadline:
            self.read(0.08)
            screen = '\n'.join(self.screen.display) if self.screen is not None else ''
            if compiled.search(normalized(self.data[start:])) or compiled.search(screen):
                return
            if self.process.poll() is not None:
                break
        raise AssertionError(f'PTY did not show /{pattern}/; exit={self.process.poll()}; tail={normalized(self.data[-5000:])!r}')

    def allow_question(self, start, timeout=35, question_marker=None):
        """An ask_user question, whichever way the runtime brings it: the in-process terminal first asks
        to approve the call (titled by the tool's id or its display name); a harness run, as the client
        terminal and a host have it (ADR-0083), shows the question at once."""
        deadline = time.monotonic() + timeout
        approvals = ('Approve ask_user?', 'Approve AskUser?')
        while time.monotonic() < deadline:
            self.read(0.08)
            shown = normalized(self.data[start:])
            screen = '\n'.join(self.screen.display) if self.screen is not None else ''
            if any(title in shown or title in screen for title in approvals):
                self.send('\r')
                return 'approval'
            if 'Something else…' in shown or 'Something else…' in screen or (question_marker and (question_marker in shown or question_marker in screen)):
                return 'question'
            if self.process.poll() is not None:
                break
        raise AssertionError(f'PTY showed neither an ask_user approval nor its question; exit={self.process.poll()}; tail={normalized(self.data[-5000:])!r}')

    def snapshot(self, name):
        self.read(0.2)
        path = self.output / f'{name}.ansi'
        path.write_bytes(self.data)
        self.snapshots.append({'name': name, 'columns': self.width, 'rows': self.height, 'raw': str(path), 'bytes': len(self.data)})

    def close(self):
        def wait_exit(timeout):
            deadline = time.monotonic() + timeout
            while self.process.poll() is None and time.monotonic() < deadline:
                self.read(0.1)
            return self.process.poll() is not None
        if self.process.poll() is None:
            try:
                self.send('\x1b')
                self.read(0.25)
                if self.process.poll() is None:
                    self.send('\x15/quit\r')
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
            if not wait_exit(12):
                os.killpg(self.process.pid, signal.SIGTERM)
                if not wait_exit(8):
                    os.killpg(self.process.pid, signal.SIGKILL)
                    self.process.wait(timeout=5)
        self.read(0.15)
        # Darwin revokes tcgetattr on a slave once its controlling session exits. The
        # supervisor checks the actual same tty before exiting, while it is still live.
        try:
            restored = self.before == termios.tcgetattr(self.slave)
        except termios.error:
            restored = b'VERIFY_TTY_RESTORED=True' in self.data
        (self.output / 'complete.ansi').write_bytes(self.data)
        os.close(self.master)
        os.close(self.slave)
        return {'exitCode': self.process.returncode, 'termiosRestored': restored,
                'bracketedPasteDisabled': self.data.rfind(b'\x1b[?2004l') > self.data.rfind(b'\x1b[?2004h'),
                'cursorShown': self.data.rfind(b'\x1b[?25h') > self.data.rfind(b'\x1b[?25l'), 'snapshots': self.snapshots}


def rpc_accounts(cli, root):
    child = subprocess.Popen(['node', str(cli), 'serve', '--state', str(root / 'state'), '--data', str(root / 'data')],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    serial = 0

    def call(method, params=None):
        nonlocal serial
        serial += 1
        child.stdin.write(json.dumps({'v': 1, 'id': str(serial), 'method': method, 'params': params or {}}) + '\n')
        child.stdin.flush()
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            line = child.stdout.readline()
            if not line:
                raise AssertionError('Account setup server exited: ' + child.stderr.read())
            value = json.loads(line)
            if value.get('id') == str(serial):
                if value.get('error'):
                    raise AssertionError(value['error'])
                return value.get('result')
        raise AssertionError('Account setup RPC timed out')
    try:
        first = call('accounts.create', {'label': 'Verifier First', 'authKind': 'apiKey'})
        second = call('accounts.create', {'label': 'Verifier Second', 'authKind': 'apiKey'})
        call('harness.shutdown')
        return first, second
    finally:
        child.stdin.close()
        child.wait(timeout=12)


def records(root):
    result = []
    for path in (root / 'data' / 'runs').glob('*/run.json'):
        record = json.loads(path.read_text())
        events = path.with_name('events.jsonl')
        record['_events'] = [json.loads(line) for line in events.read_text().splitlines()] if events.exists() else []
        result.append(record)
    return result


# The terminal runtime under test. The client terminal (ADR-0083) is the default; the in-process one
# runs with XINGULAR_TERMINAL_RUNTIME=inprocess.
CLIENT_TERMINAL = os.environ.get('XINGULAR_TERMINAL_RUNTIME', 'harness') != 'inprocess'


def native_history(root, native):
    """A run's native history file. An in-process terminal run records the file; a harness run (the
    client terminal, ADR-0083) records Pi's session id, which the file's header carries."""
    if not native:
        return None
    if Path(native).is_file():
        return Path(native)
    for path in (root / 'data' / 'sessions').rglob('*.jsonl'):
        try:
            header = json.loads(path.read_text().split('\n', 1)[0])
        except (OSError, ValueError):
            continue
        if header.get('type') == 'session' and header.get('id') == native:
            return path
    return None


def wait_for_goal(terminal, root, goal, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        matching = [record for record in records(root) if record.get('goal') == goal]
        if matching and matching[-1].get('status') in {'completed', 'failed', 'interrupted'}:
            return matching[-1]
        terminal.read(0.1)
    raise AssertionError(f'Run for {goal!r} did not settle')


def verify_compaction_settings(terminal, root, profile, *, open_settings, tabs_to_context, return_text='Reply…'):
    start = len(terminal.data)
    if open_settings:
        terminal.send('/settings')
        terminal.send('\r')
        terminal.wait('Appearance', start)
        if terminal.screen is not None:
            assert 'Appearance' in terminal.screen.display[1], f'/settings did not fill the screen: {terminal.screen.display!r}'
            assert 'Esc close' in terminal.screen.display[-1], f'/settings full-screen footer was not visible: {terminal.screen.display!r}'
    terminal.send('\t' * tabs_to_context)
    settings_start = len(terminal.data)
    terminal.wait('Compactions per reply', settings_start)
    terminal.snapshot('settings-compaction-default')
    if terminal.screen is not None:
        compact_setting = next((line for line in terminal.screen.display if 'Compactions per reply' in line), '')
        assert compact_setting.rstrip().endswith('4'), f'The shared compaction guard did not show its default of four: {terminal.screen.display!r}'
    terminal.send('Compactions per reply')
    terminal.send('\r')
    terminal.read(0.2)
    terminal.snapshot('settings-compaction-input')
    terminal.send('\x7f0\r')
    terminal.wait('Unlimited', settings_start)
    saved_work_slice = json.loads((root / 'state' / 'work-slice-settings.json').read_text())
    assert saved_work_slice.get('maxCompactions') == 0, f'The Settings input did not persist zero: {saved_work_slice!r}'
    profile['checks'].append('Context Settings shows the default compaction limit, accepts zero, and persists it')
    clear_search = len(terminal.data)
    terminal.send('\x1b')
    terminal.wait('Compactions per reply', clear_search)
    terminal.send('\x1b')
    terminal.wait(return_text, start)


def save_evidence(report, source, destination):
    """Keep bounded replayable evidence, without copying disposable runtime/account data."""
    destination.mkdir(parents=True, exist_ok=True)
    wanted = {'40x20': ['welcome', 'settings-interaction', 'settings-keyboard', 'settings-compaction-default', 'settings-compaction-input', 'question-aligned-columns', 'question-connected-frame', 'question-panned-sketch'],
              '60x24': ['question-aligned-columns', 'question-connected-frame', 'question-panned-sketch'],
              '80x24': ['approval-0', 'question', 'plugin-light', 'question-batch', 'question-aligned-columns', 'question-connected-frame', 'question-panned-sketch'],
              '120x40': ['completed-transcript', 'settings-compaction-default', 'settings-compaction-input', 'question-aligned-columns', 'question-connected-frame', 'question-panned-sketch']}
    browser_captures = {'harness-browser', 'skills-browser', 'skill-inspector', 'browser-preserved-draft', 'skills-discover', 'community-filter', 'connections-browser', 'browser-resized'}
    captures = []
    for profile in report['profiles']:
        for snapshot in profile.get('snapshots', []):
            if snapshot['name'] not in wanted.get(profile['size'], []) and snapshot['name'] not in browser_captures:
                continue
            original = Path(snapshot['raw'])
            raw = original.read_bytes()
            archive = f"{profile['size']}-{snapshot['name']}.ansi.gz"
            compressed = gzip.compress(raw, compresslevel=9, mtime=0)
            (destination / archive).write_bytes(compressed)
            captures.append({'file': archive, 'kind': 'actual PTY cumulative raw ANSI stream',
                             'columns': snapshot['columns'], 'rows': snapshot['rows'],
                             'rawBytes': len(raw), 'rawSha256': hashlib.sha256(raw).hexdigest(),
                             'archiveBytes': len(compressed), 'archiveSha256': hashlib.sha256(compressed).hexdigest()})
    concise = {'passed': report.get('passed', False), 'implementation': report['implementation'],
               'cli': report['cli'], 'cliSha256': report['cliSha256'],
               'terminalBundleSha256': report.get('terminalBundleSha256'), 'verifierSha256': report['verifierSha256'],
               'provider': 'controlled loopback OpenAI-compatible streaming transport; no external model requests or user credentials',
               'requestCount': len(report.get('requests', [])),
               'profiles': [{key: value for key, value in profile.items() if key != 'snapshots'} for profile in report['profiles']],
               'captures': captures,
               'limits': ['The AgentSession, frontend, native tools, authorization and run writer are production code.',
                          'The controlled local transport supplies deterministic model responses and usage fixtures.',
                          'These functional checks do not establish external provider OAuth/service availability or visual equivalence to OMP.',
                          'Each compressed capture is a cumulative actual ANSI stream from PTY startup through the named interaction. Replay at its recorded dimensions.']}
    (destination / 'verification.json').write_text(json.dumps(concise, indent=2, ensure_ascii=False) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--sizes', help='Comma-separated terminal sizes to verify')
    parser.add_argument('--update-only', action='store_true', help='Verify update detection against a local fake npm registry: the welcome notice and declining /update (never installs)')
    parser.add_argument('--welcome-only', action='store_true', help='Verify the welcome identity, accent colors and /help transition in an isolated PTY')
    parser.add_argument('--click-focus-only', action='store_true', help='Verify chat-click composer focus without running the full interaction suite')
    parser.add_argument('--settings-only', action='store_true', help='Verify the shared compaction limit through Settings at compact and wide sizes without model requests')
    parser.add_argument('--composer-only', action='store_true', help='Verify slash-command and skill colors, composer modes, and multiline gutters in an isolated PTY')
    parser.add_argument('--file-completion-only', action='store_true', help='Verify file and folder completion in an isolated PTY')
    parser.add_argument('--history-only', action='store_true', help='Verify active-session prompt history in an isolated PTY')
    parser.add_argument('--resume-only', action='store_true', help='Verify the full-screen, searchable two-line saved-session picker in an isolated PTY')
    parser.add_argument('--todo-only', action='store_true', help='Verify the todo list and /todo in an isolated PTY')
    parser.add_argument('--artifacts-only', action='store_true', help='Verify artifact creation and the artifacts page in an isolated PTY')
    parser.add_argument('--questions-only', action='store_true', help='Verify question choices, bounded sketch previews and focus changes in an isolated PTY')
    parser.add_argument('--jump-latest-only', action='store_true', help='Verify the transcript jump-to-latest badge and click behavior in an isolated PTY (screen assertions use optional pyte)')
    parser.add_argument('--help-only', action='store_true', help='Verify grouped, wrapping /help output in an isolated PTY')
    parser.add_argument('--browser-only', action='store_true', help='Verify the unified resource browser, skills and discovery without model requests')
    parser.add_argument('--accounts-only', action='store_true', help='Verify responsive account details, actions and navigation without model requests')
    parser.add_argument('--trajectory-only', action='store_true', help='Verify the full-screen searchable trajectory page in an isolated PTY')
    parser.add_argument('--palette-only', action='store_true', help='Verify two-column slash-command wrapping and selection in an isolated PTY')
    parser.add_argument('--command-completion-only', action='store_true', help='Verify Tab inserts a slash command and places the cursor at its end')
    parser.add_argument('--markdown-only', action='store_true', help='Verify streamed Markdown rendering in an isolated PTY')
    parser.add_argument('--attachments-only', action='store_true', help='Verify pasted images, collapsed large pastes, whole-label deletion and image delivery in an isolated PTY')
    parser.add_argument('--dialog-paste-only', action='store_true', help='Verify bracketed paste into a centered dialog input in an isolated PTY')
    parser.add_argument('--thinking-only', action='store_true', help='Verify /thinking show, hide, and toggle in an isolated PTY')
    parser.add_argument('--queue-only', action='store_true', help='Verify the pending steering and follow-up labels in an isolated PTY')
    parser.add_argument('--draft-only', action='store_true', help='Verify a composer draft survives a question dock closing and the run ending')
    parser.add_argument('--compaction-only', action='store_true', help='Verify the persisted compaction history: earlier chat, rules, shown summary, click to hide and Ctrl+O to show')
    parser.add_argument('--cli', type=Path, default=REPOSITORY / 'dist' / 'cli.js', help='Actual bundled Harness CLI to exercise (including an embedding sidecar CLI)')
    parser.add_argument('--save-evidence', type=Path, help='Save concise durable verification evidence and compressed representative PTY captures')
    args = parser.parse_args()
    output = args.output.resolve() if args.output else Path(tempfile.mkdtemp(prefix='harness-terminal-verify-')).resolve()
    output.mkdir(parents=True, exist_ok=True)
    cli = args.cli.resolve()
    if not cli.exists():
        raise SystemExit('Run npm run build before PTY verification.')
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), LocalProvider)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    report = {'output': str(output), 'provider': f'http://127.0.0.1:{server.server_port}',
              'implementation': 'production standalone CLI + real Pi SDK + loopback OpenAI SSE transport',
              'cli': str(cli), 'cliSha256': hashlib.sha256(cli.read_bytes()).hexdigest(),
              'terminalBundleSha256': hashlib.sha256((cli.parent / 'terminal-opentui.js').read_bytes()).hexdigest() if (cli.parent / 'terminal-opentui.js').exists() else None,
              'verifierSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'profiles': []}
    print(f'Isolated terminal evidence: {output}', flush=True)
    if args.update_only:
        Terminal.extra_env = {'XINGULAR_HARNESS_UPDATE_REGISTRY': report['provider']}
    try:
        sizes = args.sizes.split(',') if args.sizes else ['40x20', '80x24', '120x40']
        if not args.sizes and args.settings_only:
            sizes = ['40x20', '120x40']
        elif not args.sizes and args.palette_only:
            sizes = ['40x20', '80x24']
        elif not args.sizes and args.command_completion_only:
            sizes = ['80x24']
        elif not args.sizes and (args.help_only or args.trajectory_only):
            sizes = ['40x20', '80x24', '120x40']
        elif not args.sizes and args.accounts_only:
            sizes = ['80x24', '120x40']
        elif not args.sizes and (args.attachments_only or args.dialog_paste_only or args.composer_only or args.file_completion_only or args.history_only or args.todo_only or args.questions_only or args.jump_latest_only or args.thinking_only or args.queue_only or args.draft_only or args.compaction_only):
            sizes = ['80x24']
        elif not args.sizes and args.update_only:
            sizes = ['80x24']
        elif not args.sizes and args.markdown_only:
            # The fixture reply (headings, three fenced panels, lists, a table) is about 60 rows and the checks read it from the screen.
            sizes = ['120x72']
        for dimensions in sizes:
            width, height = map(int, dimensions.split('x'))
            root = output / dimensions
            root.mkdir()
            (root / 'fixture.txt').write_text('LOCAL_FILE_CONTENT: real read tool executed. 知識 🧠\n')
            completion_fixture = root / 'completion-fixture'
            completion_fixture.mkdir()
            (completion_fixture / 'alpha.ts').write_text('')
            (completion_fixture / 'alpine.ts').write_text('')
            (completion_fixture / 'assets').mkdir()
            component = root / 'data' / 'registry' / 'skills' / 'verifier' / 'SKILL.md'
            component.parent.mkdir(parents=True)
            component.write_text('---\nname: Verifier skill\ndescription: Verify the terminal UI.\n---\nRead the current page.\n')
            LocalProvider.root = root
            shared = root / 'state' / 'accounts' / '_shared' / 'pi'
            shared.mkdir(parents=True)
            (shared / 'models.json').write_text(json.dumps({'providers': {'terminal-local': {
                'baseUrl': report['provider'] + '/v1', 'api': 'openai-completions', 'apiKey': 'isolated-loopback-fixture',
                'compat': {'supportsDeveloperRole': False, 'supportsReasoningEffort': False, 'supportsStore': False},
                'models': [{'id': 'terminal-verifier', 'name': 'Local terminal verifier', 'reasoning': True,
                            'input': ['text', 'image'] if args.attachments_only else ['text'], 'contextWindow': 32768, 'maxTokens': 2048,
                            'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}}]}}}))
            (shared / 'settings.json').write_text(json.dumps({'defaultProvider': 'terminal-local', 'defaultModel': 'terminal-verifier',
                                                              'defaultThinkingLevel': 'medium', 'enableAnalytics': False}))
            if args.browser_only or args.composer_only:
                active_skill = shared / 'skills' / 'browser-active' / 'SKILL.md'
                active_skill.parent.mkdir(parents=True)
                active_skill.write_text('---\nname: browser-active\ndescription: Inspect a browser fixture.\n---\nRead the fixture.\n')
            extensions = shared / 'extensions'
            extensions.mkdir()
            (extensions / 'terminal-verifier.js').write_text('''export default function(pi) {
              pi.registerCommand('verify-plugin', { description: 'Disposable custom UI fixture', handler: async (_args, ctx) => {
                if (!ctx.ui.setTheme('light').success) throw new Error('Built-in light theme is unavailable');
                ctx.ui.setStatus('verifier', 'PLUGIN_STATUS');
                ctx.ui.setWidget('verifier', ['PLUGIN_WIDGET']);
                const result = await ctx.ui.custom((_tui, _theme, _keys, done) => ({
                  render: () => ['PLUGIN_CUSTOM_UI: Enter to accept'], invalidate() {},
                  handleInput(data) { if (data === '\\r') done('accepted') },
                  dispose() { ctx.ui.setStatus('verifier', undefined) }
                }));
                ctx.ui.setWidget('verifier', undefined);
                ctx.ui.setTheme('harness-titanium');
                ctx.ui.notify('PLUGIN_CUSTOM_DONE: ' + result);
              }});
              pi.registerCommand('verify-dialog-input', { description: 'Centered dialog paste fixture', handler: async (_args, ctx) => {
                const value = await ctx.ui.input('Dialog paste test', 'Paste the test value');
                ctx.ui.notify('PASTE_RESULT: ' + (value ?? '<cancelled>'));
              }});
              pi.registerCommand('verify-plugin-fatal', { description: 'Disposable fatal cleanup fixture', handler: async () => {
                setTimeout(() => { throw new Error('PLUGIN_FATAL_FIXTURE') }, 50);
                setTimeout(() => { throw new Error('PLUGIN_SECOND_FATAL_FIXTURE') }, 80);
              }});
              pi.registerCommand('verify-palette-short', { description: 'SHORT_DESC_START Wrap this description into several lines. SHORT_DESC_END', handler: async (_args, ctx) => {
                ctx.ui.notify('PALETTE_SHORT_EXECUTED');
              }});
              pi.registerCommand('verify-palette-with-a-deliberately-long-command-name-that-wraps', { description: 'LONG_DESC_START Wrap this description into several lines. LONG_DESC_END', handler: async (_args, ctx) => {
                ctx.ui.notify('PALETTE_LONG_EXECUTED');
              }});
            }''')
            first_account, _ = rpc_accounts(cli, root)
            account_id = first_account['accounts'][0]['id']
            account_choices = root / 'state' / 'accounts' / account_id / 'choices.json'
            account_choices.write_text(json.dumps({
                'model': 'terminal-local/terminal-verifier',
                'effort': 'medium',
                'updatedAt': 'seeded'
            }))
            compaction_session = None
            if args.compaction_only:
                cwd = str(root.resolve())
                history_dir = root / 'data' / 'sessions' / 'terminal' / hashlib.sha256(cwd.encode()).hexdigest() / 'pi'
                history_dir.mkdir(parents=True, exist_ok=True)
                fixture = """
                  import { SessionManager } from '@earendil-works/pi-coding-agent'
                  const [cwd, sessionDir] = process.argv.slice(1)
                  const session = SessionManager.create(cwd, sessionDir, { id: 'compaction-verifier' })
                  session.appendMessage({ role: 'user', content: 'An earlier discussion is now represented by the compacted summary.' })
                  session.appendCompaction('COMPACTION_FIXTURE_BODY: Keep the implementation decision and restore the remaining state.', null, 12345)
                  session.appendMessage({ role: 'user', content: 'Please inspect the persisted compaction summary card.' })
                  console.log(session.getSessionFile())
                """
                compaction_session = os.path.realpath(subprocess.check_output(
                    ['node', '--input-type=module', '-e', fixture, cwd, str(history_dir)],
                    cwd=REPOSITORY, text=True
                ).strip())
            resume_session = None
            if args.resume_only:
                cwd = str(root.resolve())
                history_dir = root / 'data' / 'sessions' / 'terminal' / hashlib.sha256(cwd.encode()).hexdigest() / 'pi'
                history_dir.mkdir(parents=True, exist_ok=True)
                subprocess.run(['git', 'init', '-q'], cwd=root, check=True)
                subprocess.run(['git', 'symbolic-ref', 'HEAD', 'refs/heads/resume-fixture'], cwd=root, check=True)
                fixture = """
                  import { SessionManager } from '@earendil-works/pi-coding-agent'
                  const [cwd, sessionDir] = process.argv.slice(1)
                  const recent = SessionManager.create(cwd, sessionDir, { id: 'resume-picker-recent' })
                  recent.appendMessage({ role: 'user', content: 'RESUME_PICKER_MESSAGE', timestamp: Date.now() - 180_000 })
                  recent.appendSessionInfo('RESUME_PICKER_TITLE')
                  const older = SessionManager.create(cwd, sessionDir, { id: 'resume-picker-older' })
                  older.appendMessage({ role: 'user', content: 'OTHER_SESSION_MESSAGE', timestamp: Date.now() - 300_000 })
                  older.appendSessionInfo('OTHER_SESSION_TITLE')
                  console.log(recent.getSessionFile())
                """
                resume_session = os.path.realpath(subprocess.check_output(
                    ['node', '--input-type=module', '-e', fixture, cwd, str(history_dir)],
                    cwd=REPOSITORY, text=True
                ).strip())
            slash_session = None
            if args.composer_only:
                cwd = str(root.resolve())
                history_dir = root / 'data' / 'sessions' / 'terminal' / hashlib.sha256(cwd.encode()).hexdigest() / 'pi'
                history_dir.mkdir(parents=True, exist_ok=True)
                fixture = """
                  import { SessionManager } from '@earendil-works/pi-coding-agent'
                  const [cwd, sessionDir] = process.argv.slice(1)
                  const session = SessionManager.create(cwd, sessionDir, { id: 'slash-highlight-verifier' })
                  session.appendMessage({ role: 'user', content: '/plan BUBBLE_ARGUMENT' })
                  console.log(session.getSessionFile())
                """
                slash_session = os.path.realpath(subprocess.check_output(
                    ['node', '--input-type=module', '-e', fixture, cwd, str(history_dir)],
                    cwd=REPOSITORY, text=True
                ).strip())
            if args.artifacts_only:
                editor = root / 'artifact-editor.py'
                editor.write_text('#!/usr/bin/env python3\nimport json, sys\np=sys.argv[1]\nd=json.load(open(p))\nd["slides"][0]["title"]="Edited in terminal"\nopen(p,"w").write(json.dumps(d))\n')
                editor.chmod(0o700)
                Terminal.extra_env['EDITOR'] = str(editor)
                Terminal.extra_env['VISUAL'] = str(editor)
            terminal = Terminal(['node', str(cli), '--state', str(root / 'state'), '--data', str(root / 'data')], root, width, height, root)
            profile = {'size': dimensions, 'checks': []}
            report['profiles'].append(profile)
            try:
                terminal.wait('Verifier First', timeout=50)
                terminal.read(2.0)
                terminal.snapshot('welcome')
                if args.markdown_only or args.jump_latest_only:
                    profile['checks'].append('welcome and isolated local session startup')
                else:
                    profile['checks'].append('welcome and real configured model')
                if args.artifacts_only:
                    start = len(terminal.data)
                    terminal.send('/artifacts:new slides Terminal verification\r')
                    terminal.wait('Terminal verification', start=start, timeout=30)
                    terminal.read(0.5)
                    start = len(terminal.data)
                    terminal.send('/artifacts:\r')
                    terminal.wait('Search', start=start, timeout=30)
                    terminal.wait('Terminal verification', start=start, timeout=30)
                    terminal.snapshot('artifacts')
                    start = len(terminal.data)
                    terminal.send('\r')
                    terminal.wait('Read', start=start, timeout=30)
                    terminal.send('\r')
                    terminal.wait('Slide 1', start=start, timeout=30)
                    terminal.snapshot('artifact-read')
                    terminal.send('\x1b')
                    start = len(terminal.data)
                    terminal.send('\r')
                    terminal.wait('Edit a file', start=start, timeout=30)
                    terminal.send('\x1b[B\r')
                    deadline = time.monotonic() + 30
                    artifact_records = []
                    while time.monotonic() < deadline:
                        terminal.read(0.1)
                        artifact_records = list((root / 'data' / 'artifact-store').glob('*/artifact.json'))
                        if any('Edited in terminal' in path.read_text() for path in artifact_records):
                            break
                    else:
                        raise AssertionError('The editor change was not saved to the artifact store')
                    terminal.snapshot('artifact-edited')
                    start = len(terminal.data)
                    exported = {}
                    for choice, extension in ((0, 'html'), (1, 'zip'), (2, 'pdf'), (3, 'pptx')):
                        start = len(terminal.data)
                        terminal.send('\r')
                        terminal.wait('Export', start=start, timeout=30)
                        terminal.send('\x1b[B' * 6 + '\r')
                        terminal.wait('Export as', start=start, timeout=30)
                        terminal.send('\x1b[B' * choice + '\r')
                        terminal.wait('Folder or file path', start=start, timeout=30)
                        terminal.send('\r')
                        target = root / f'Terminal verification.{extension}'
                        deadline = time.monotonic() + 60
                        while time.monotonic() < deadline and not target.exists():
                            terminal.read(0.1)
                        assert target.exists(), f'{extension} export was not written'
                        exported[extension] = target.read_bytes()
                    assert b'%PDF' in exported['pdf'], 'PDF export is not a PDF file'
                    assert exported['zip'][:2] == b'PK', 'ZIP export is not an archive'
                    assert exported['pptx'][:2] == b'PK', 'PowerPoint export is not an archive'
                    assert 'Edited in terminal' in exported['html'].decode(), 'Export missed the saved edit'
                    terminal.snapshot('artifact-exported')
                    terminal.send('\x1b')
                    artifact_records = list((root / 'data' / 'artifact-store').glob('*/artifact.json'))
                    assert any(json.loads(path.read_text()).get('type') == 'slides' for path in artifact_records), 'Creating a slide did not persist an artifact record'
                    profile['checks'].append('created, read, edited and exported HTML, ZIP, PDF and PowerPoint slides in a real terminal')
                    continue
                if args.update_only:
                    terminal.wait(UPDATE_FIXTURE_VERSION, timeout=15)
                    terminal.read(0.5)
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(bytes(terminal.data))
                    assert f'→ {UPDATE_FIXTURE_VERSION}' in visible, f'The welcome header did not name the newer version: {visible!r}'
                    assert '/update' in visible, f'The welcome header did not point to /update: {visible!r}'
                    assert LocalProvider.update_checks and all('/-/package/@xingular%2fharness/dist-tags' in path for path in LocalProvider.update_checks), f'Unexpected registry requests: {LocalProvider.update_checks!r}'
                    requests_before_update = len(LocalProvider.requests)
                    start = len(terminal.data)
                    terminal.send('/update\r')
                    terminal.wait(f'Install Xingular Harness {UPDATE_FIXTURE_VERSION}', start, timeout=15)
                    terminal.send('\x1b')
                    terminal.wait('Nothing was installed.', start, timeout=10)
                    assert len(LocalProvider.requests) == requests_before_update, '/update sent a model request'
                    profile['checks'].append(f'update notice in the welcome header and declined /update at {dimensions}')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: update notice and declined /update', flush=True)
                    continue
                if args.welcome_only:
                    welcome = bytes(terminal.data)
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(welcome)
                    markers = ['Welcome back!', 'Ask anything']
                    if terminal.screen is not None:
                        markers += ['Xingular Agent v', '▗████▖']
                    for marker in markers:
                        assert marker in visible, f'Welcome did not render {marker!r} at {dimensions}: {visible!r}'
                    assert '/help' in visible, f'Welcome did not show the /help hint at {dimensions}: {visible!r}'
                    assert has_truecolor_foreground(welcome, '#ca7c5e'), 'The orange mascot was not rendered'
                    assert has_truecolor_foreground(welcome, '#b3b9f4'), 'The blue welcome accent was not rendered'
                    requests_before_help = len(LocalProvider.requests)
                    start = len(terminal.data)
                    terminal.send('/help\r')
                    terminal.wait('LONG_DESC_END', start, timeout=15)
                    terminal.read(0.3)
                    if terminal.screen is not None:
                        terminal.send('\x1b[5~' * 20)
                        terminal.read(0.2)
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Welcome back!' not in visible and '▗████▖' not in visible, f'/help left the welcome visible: {terminal.screen.display!r}'
                    assert len(LocalProvider.requests) == requests_before_help, '/help sent a model request'
                    profile['checks'].append(f'Xingular Agent welcome identity, orange/blue accents, and /help transition at {dimensions}')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: welcome identity and /help transition', flush=True)
                    continue
                if args.settings_only:
                    requests_before_settings = len(LocalProvider.requests)
                    verify_compaction_settings(terminal, root, profile, open_settings=True, tabs_to_context=3, return_text='Ask anything…')
                    assert len(LocalProvider.requests) == requests_before_settings, 'Changing the compaction setting sent a model request'
                    terminal.send('/quit')
                    terminal.send('\r')
                    print(f'PASS {dimensions}: shared compaction Settings', flush=True)
                    continue
                if args.queue_only:
                    start = len(terminal.data)
                    terminal.send('verify-cancel\r')
                    terminal.wait('CANCEL_STREAM_000', start, timeout=30)
                    terminal.type_text('STEER_QUEUED_TEXT')
                    terminal.send('\x1b[13;5u')
                    terminal.type_text('FOLLOW_QUEUED_TEXT')
                    terminal.send('\r')
                    terminal.wait('Follow-up: FOLLOW_QUEUED_TEXT', start, timeout=15)
                    terminal.wait('Steer: STEER_QUEUED_TEXT', start, timeout=15)
                    terminal.read(0.4)
                    terminal.snapshot('queue-labels')
                    if terminal.screen is None:
                        raw = bytes(terminal.data[start:])
                        text = normalized(raw)
                        for label, body in [('Steer: ', 'STEER_QUEUED_TEXT'), ('Follow-up: ', 'FOLLOW_QUEUED_TEXT')]:
                            assert has_styled_text(raw, '#b3b9f4', label.encode()), f'{label.strip()} label was not emitted in the accent blue'
                            assert has_styled_text(raw, '#999999', body.encode()), f'{label.strip()} body was not emitted in the muted tone'
                        assert text.find('Steer: STEER_QUEUED_TEXT') < text.find('Follow-up: FOLLOW_QUEUED_TEXT'), 'Steering should be listed before the follow-up'
                        assert 'Steering ·' not in text and 'Follow-up ·' not in text, 'The retired dot separator was still emitted'
                        profile['checks'].append('queued steering and follow-up are labelled with a colon and the accent colour')
                    else:
                        lines = terminal.screen.display
                        def queue_row(text):
                            matches = [index for index, line in enumerate(lines) if text in line]
                            assert len(matches) == 1, f'Expected {text!r} once on the pending queue: {lines!r}'
                            return matches[0]
                        steer_row = queue_row('Steer: STEER_QUEUED_TEXT')
                        follow_row = queue_row('Follow-up: FOLLOW_QUEUED_TEXT')
                        assert steer_row < follow_row, f'Steering should be listed before the follow-up: {steer_row}, {follow_row}'
                        for row, label in [(steer_row, 'Steer:'), (follow_row, 'Follow-up:')]:
                            label_x = lines[row].index(label)
                            label_color = terminal.screen.buffer[row][label_x].fg
                            assert label_color == 'b3b9f4', f'{label} label should be Harness blue, got {label_color!r}'
                            body_color = terminal.screen.buffer[row][label_x + len(label) + 1].fg
                            assert body_color == '999999', f'{label} body should stay muted, got {body_color!r}'
                        visible = '\n'.join(lines)
                        assert 'Steering ·' not in visible and 'Follow-up ·' not in visible, f'The retired dot separator is still rendered: {lines!r}'
                        profile['checks'].append('queued steering and follow-up render as blue Steer:/Follow-up: labels with muted bodies above the composer')
                    terminal.send('\x1b')
                    terminal.read(0.5)
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: pending steering and follow-up labels', flush=True)
                    continue
                if args.draft_only:
                    # Plan mode is where the question tool and its dock are available. The dock hides the
                    # composer, and the run settles with the plan choice, so the remounted composer must
                    # still hold what the person typed before the question arrived.
                    start = len(terminal.data)
                    terminal.send('\x1b[Z')
                    terminal.read(0.3)
                    terminal.send('verify-plan\r')
                    terminal.send('COMPOSER_DRAFT_KEPT')
                    terminal.allow_question(start, question_marker='LOCAL_PLAN_QUESTION')
                    terminal.wait('LOCAL_PLAN_QUESTION', start, timeout=20)
                    terminal.send('\r')
                    terminal.send('\r')
                    terminal.wait('2. Confirm the result.', start, timeout=30)
                    terminal.read(1.0)
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(terminal.data[start:])
                    assert 'COMPOSER_DRAFT_KEPT' in visible, f'The composer draft was lost after the question dock closed: {terminal.screen.display[-8:]!r}'
                    terminal.snapshot('draft-preserved')
                    profile['checks'].append('a composer draft typed before a question dock still fills the composer after the dock closes and the run ends')
                    terminal.send('\x15')
                    terminal.read(0.3)
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: composer draft survives a question dock and the run end', flush=True)
                    continue
                if args.dialog_paste_only:
                    requests_before = len(LocalProvider.requests)
                    start = len(terminal.data)
                    terminal.send('/verify-dialog-input\r')
                    terminal.wait('Dialog paste test', start, timeout=15)
                    terminal.snapshot('centered-dialog-input-before-paste')
                    terminal.send('\x1b[200~PASTE_OK\x1b[201~')
                    terminal.wait('PASTE_OK', start, timeout=10)
                    terminal.snapshot('centered-dialog-input-after-paste')
                    terminal.send('\r')
                    terminal.wait('PASTE_RESULT: PASTE_OK', start, timeout=10)
                    assert len(LocalProvider.requests) == requests_before, 'The dialog paste fixture sent a model request'
                    profile['checks'].append('bracketed paste reaches the active centered dialog input and returns its exact value')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: centered dialog paste', flush=True)
                    continue
                if args.resume_only:
                    start = len(terminal.data)
                    terminal.send('/session\r')
                    terminal.wait('RESUME_PICKER_TITLE', start, timeout=20)
                    terminal.snapshot('resume-picker-fullscreen')
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Resume session' in terminal.screen.display[1], f'Resume picker did not use the full-screen page header: {terminal.screen.display!r}'
                        title_x, title_y = terminal.locate('RESUME_PICKER_TITLE')
                        title_line = terminal.screen.display[title_y - 1]
                        assert title_line.index('❯') < title_x - 1, f'Resume title did not use the selection marker: {title_line!r}'
                        assert not title_line.lstrip().startswith('1.'), f'Resume title retained a numeric list prefix: {title_line!r}'
                        metadata = terminal.screen.display[title_y]
                        assert '3 minutes ago' in metadata, f'Relative activity time was not on the second row: {terminal.screen.display!r}'
                        title_color = terminal.screen.buffer[title_y - 1][title_x - 1].fg
                        time_x = metadata.index('3 minutes ago')
                        metadata_color = terminal.screen.buffer[title_y][time_x].fg
                        assert title_color != metadata_color, f'Title and metadata did not use distinct text colors: {terminal.screen.display!r}'
                        if width >= 80:
                            # The size is the file's own: an in-process runtime adds its start entries to a resumed file, a client terminal does not.
                            assert 'resume-fixture' in metadata and re.search(r'\d+(\.\d+)?\s?(B|KB|MB)\b', metadata), f'Project branch and file size were not shown in the metadata row: {metadata!r}'
                        assert 'OTHER_SESSION_TITLE' in visible, f'The unfiltered list did not show both sessions: {terminal.screen.display!r}'
                        _, other_title_y = terminal.locate('OTHER_SESSION_TITLE')
                        assert other_title_y == title_y + 3, f'Sessions were not separated by exactly one blank row: {terminal.screen.display!r}'
                        assert not terminal.screen.display[title_y + 1].strip(), f'The session separator row was not blank: {terminal.screen.display!r}'
                    search_start = len(terminal.data)
                    terminal.send('RESUME_PICKER_TITLE')
                    terminal.wait('1 of 2', search_start, timeout=10)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'RESUME_PICKER_TITLE' in visible and 'OTHER_SESSION_TITLE' not in visible, f'Search did not filter saved sessions: {terminal.screen.display!r}'
                    terminal.send('\r')
                    terminal.wait('RESUME_PICKER_MESSAGE', start, timeout=20)
                    profile['checks'].append(f'full-screen resume page, unnumbered two-line rows with one blank separator, semantic time, project branch, size, search and selection at {dimensions}')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: full-screen saved-session picker', flush=True)
                    continue
                if args.todo_only:
                    start = len(terminal.data)
                    terminal.send('verify-todo\r')
                    terminal.wait('CHECK_DONE:', start, timeout=50)
                    terminal.wait('LOCAL_FINAL:', start, timeout=50)
                    record = wait_for_goal(terminal, root, 'verify-todo')
                    assert record.get('status') == 'completed', 'The todo fixture run did not complete'
                    terminal.read(0.3)
                    if terminal.screen is None:
                        raise AssertionError('Todo alignment verification requires pyte')
                    positions = {
                        'CHECK_DONE:': ('✓', terminal.locate('CHECK_DONE:')),
                        'CHECK_ACTIVE:': ('●', terminal.locate('CHECK_ACTIVE:')),
                        'CHECK_PENDING:': ('○', terminal.locate('CHECK_PENDING:'))
                    }
                    text_columns = set()
                    for label, (glyph, (text_column, row)) in positions.items():
                        line = terminal.screen.display[row - 1]
                        glyph_column = line.index(glyph) + 1
                        assert text_column == glyph_column + 2, f'{label} did not keep one cell after its status glyph: {terminal.screen.display!r}'
                        text_columns.add(text_column)
                    assert len(text_columns) == 1, f'Todo item text columns did not align: {terminal.screen.display!r}'
                    done_column, done_row = positions['CHECK_DONE:'][1]
                    tail_column, tail_row = terminal.locate('CHECK_WRAP_TAIL')
                    tail_line = terminal.screen.display[tail_row - 1]
                    tail_indent = len(tail_line) - len(tail_line.lstrip(' '))
                    assert tail_row > done_row and tail_indent + 1 == done_column, f'Wrapped todo text did not align under its item text: {terminal.screen.display!r}'
                    terminal.snapshot('todo-aligned-rows')
                    profile['checks'].append('todo status glyphs have a fixed one-cell gap before aligned text; wrapped item text stays in the same column')
                    before = len(records(root))
                    start = len(terminal.data)
                    terminal.send('/todo\r')
                    terminal.wait('Todo ·', start, timeout=10)
                    terminal.read(0.3)
                    assert len(records(root)) == before, '/todo started a model run'
                    if terminal.screen is None:
                        raise AssertionError('Todo card verification requires pyte')
                    visible = '\n'.join(terminal.screen.display)
                    assert 'CHECK_DONE:' in visible and 'CHECK_PENDING:' in visible, f'/todo did not show the current list: {terminal.screen.display!r}'
                    profile['checks'].append('/todo shows the current list without a model request')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: todo row alignment and /todo', flush=True)
                    continue
                if args.command_completion_only:
                    start = len(terminal.data)
                    terminal.send('/setti')
                    terminal.wait('/settings', start, timeout=10)
                    terminal.send('\t')
                    terminal.read(0.3)
                    if terminal.screen is None:
                        raise AssertionError('Command completion verification requires pyte')
                    command_x, command_y = terminal.locate('/settings')
                    cursor = terminal.screen.cursor
                    expected_cursor_x = command_x - 1 + len('/settings ')
                    assert cursor.y + 1 == command_y and cursor.x == expected_cursor_x, f'Tab completion did not leave the cursor after the command: cursor={cursor!r}; screen={terminal.screen.display!r}'
                    terminal.snapshot('command-completion-cursor')
                    profile['checks'].append('Tab inserts the selected slash command and leaves the composer cursor after it')
                    terminal.send('/quit\r')
                    print(f'PASS {dimensions}: slash command completion cursor', flush=True)
                    continue
                if args.accounts_only:
                    start = len(terminal.data)
                    terminal.send('/accounts\r')
                    terminal.wait('Search…', start, timeout=15)
                    terminal.send('Second')
                    terminal.wait('Verifier Second', start, timeout=10)
                    terminal.send('\r')
                    terminal.wait('Use for this session', start, timeout=10)
                    terminal.snapshot('accounts-detail')
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Verifier Second' in visible and 'Use for this session' in visible, f'Account details or actions were not visible: {terminal.screen.display!r}'
                        # The list stays beside the detail only on a wide screen (compact below 88 columns); its search holds "Second" by now.
                        assert ('⌕ Second' in visible) == (width >= 88), f'Account detail layout did not match {dimensions}: {terminal.screen.display!r}'
                        assert 'Esc back/close' in terminal.screen.display[-1], f'Account detail footer was not visible: {terminal.screen.display!r}'
                    terminal.send('\x1b')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Second' in visible and 'Verifier Second' in visible, f'Return did not preserve the account search and selection: {terminal.screen.display!r}'
                    terminal.send('\x1b')
                    terminal.send('\t')
                    terminal.send('\x1b[C')
                    terminal.wait('New pool', start, timeout=10)
                    terminal.snapshot('accounts-pools')
                    terminal.send('\x1b')
                    terminal.wait('Ask anything…', start, timeout=10)
                    profile['checks'].append(f'responsive account detail and grouped actions at {dimensions}; Escape preserves search/selection; keyboard tab navigation reaches Pools')
                    terminal.send('/quit')
                    terminal.send('\r')
                    print(f'PASS {dimensions}: responsive Accounts page', flush=True)
                    continue
                if args.trajectory_only:
                    start = len(terminal.data)
                    terminal.send('verify-trajectory')
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL:', start, timeout=50)
                    record = wait_for_goal(terminal, root, 'verify-trajectory')
                    assert record.get('status') == 'completed', 'The trajectory fixture run did not complete'
                    terminal.send('/trajectory')
                    terminal.send('\r')
                    terminal.wait('Search…', start, timeout=15)
                    terminal.snapshot('trajectory-runs-fullscreen')
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Runs' in terminal.screen.display[1], f'Trajectory Runs did not fill the screen: {terminal.screen.display!r}'
                        assert 'Esc close' in terminal.screen.display[-1], f'Trajectory full-screen footer was not visible: {terminal.screen.display!r}'
                    terminal.send('\t')
                    terminal.wait('Event JSON', start, timeout=15)
                    search_start = len(terminal.data)
                    terminal.send('usage.updated')
                    # A harness run records a usage event per request and one for the run, so the count varies.
                    terminal.wait_regex(r'\b\d+ of \d+', search_start, timeout=10)
                    terminal.snapshot('trajectory-events-search')
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Events' in terminal.screen.display[1], f'Trajectory Events tab was not active: {terminal.screen.display!r}'
                        assert 'usage.updated' in visible and re.search(r'\b\d+ of \d+', visible), f'Event search did not filter the ledger: {terminal.screen.display!r}'
                        assert 'Event JSON · usage.updated' in visible, f'Selected-event JSON was not shown: {terminal.screen.display!r}'
                        if width >= 80:
                            # A wide list shows each event's summary rather than its type, so find the selected row by its marker.
                            event_line = next((line for line in terminal.screen.display if '❯' in line and '⌕' not in line), None)
                            detail_line = next((line for line in terminal.screen.display if 'Event JSON · usage.updated' in line), None)
                            assert event_line is not None and detail_line is not None, f'Could not find the selected event row and its JSON title: {terminal.screen.display!r}'
                            assert detail_line.index('Event JSON') >= len(event_line.split('│')[0].rstrip()), f'The JSON details did not appear beside the event list: {terminal.screen.display!r}'
                    profile['checks'].append('full-screen Runs/Events tabs, event search, selected-event JSON, and responsive layout')
                    terminal.send('\x1b')
                    terminal.send('\x1b')
                    terminal.send('/quit')
                    terminal.send('\r')
                    print(f'PASS {dimensions}: full-screen searchable trajectory page', flush=True)
                    continue
                if args.browser_only:
                    requests_before = len(LocalProvider.requests)
                    for command, marker in [('/harness', 'Foundation'), ('/skills', 'Available now')]:
                        start = len(terminal.data)
                        terminal.send(command)
                        terminal.send('\r')
                        terminal.wait(marker, start, timeout=15)
                        terminal.snapshot(command[1:] + '-browser')
                        if terminal.screen is not None:
                            top = terminal.screen.display[1]
                            assert ('Overview' if command == '/harness' else 'Skills') in top, f'Browser is not full-screen: {top!r}'
                        if command == '/harness':
                            terminal.send('\t\x1b[C')
                            terminal.wait('Fixed runtime', timeout=15)
                            terminal.send('\x1b[D')
                            terminal.send('\x1b[Z')
                            terminal.read(0.2)
                            if terminal.screen is not None and width >= 120:
                                top = terminal.screen.display[1]
                                terminal.click(top.index('Plugins') + 1, 2)
                                terminal.wait('Add plugin', timeout=15)
                                top = terminal.screen.display[1]
                                terminal.click(top.index('Overview') + 1, 2)
                                terminal.read(0.2)
                        terminal.send('\x1b')
                    start = len(terminal.data)
                    terminal.send('$browser-a')
                    # The description wraps inside a narrow completion column ("Inspect a" / "browser fixture.").
                    terminal.wait_regex(r'Inspect a\s+browser', start)
                    terminal.snapshot('skill-completion')
                    terminal.send('\r')
                    terminal.read(0.2)
                    assert len(LocalProvider.requests) == requests_before, 'Skill completion submitted a model request'
                    terminal.send('\x03')
                    start = len(terminal.data)
                    terminal.send('/skills')
                    terminal.send('\r')
                    terminal.wait('Available now', start)
                    terminal.send('browser-active')
                    terminal.send('\r')
                    terminal.wait('Use $browser-active', start)
                    terminal.snapshot('skill-inspector')
                    terminal.send('\r')
                    terminal.wait('$browser-active', start)
                    terminal.send('\x03')
                    terminal.send('Keep my draft')
                    terminal.send('\x0b')
                    terminal.send('skills')
                    terminal.send('\r')
                    terminal.wait('Available now')
                    terminal.send('browser-active')
                    terminal.send('\r')
                    terminal.wait('Use $browser-active')
                    terminal.send('\r')
                    terminal.read(0.3)
                    terminal.snapshot('browser-preserved-draft')
                    if terminal.screen is not None:
                        shown = '\n'.join(terminal.screen.display)
                        assert '$browser-active' in shown and 'Keep my draft' in shown, f'Browser lost the existing draft: {shown!r}'
                    terminal.send('\x03')
                    start = len(terminal.data)
                    terminal.send('/skills')
                    terminal.send('\r')
                    terminal.wait('Available now', start)
                    terminal.send('\x1b[Z' * 3)
                    terminal.send('\x1b[C')
                    terminal.read(0.3)
                    terminal.snapshot('skills-discover')
                    terminal.send('\t')
                    terminal.send('\x1b[C')
                    terminal.read(0.2)
                    terminal.snapshot('community-filter')
                    terminal.wait('Filter: community')
                    if terminal.screen is not None:
                        position = terminal.locate('Filter: community')
                        terminal.click(*position)
                        terminal.wait('Choose view')
                        terminal.send('\x1b')
                        terminal.read(0.2)
                        if width >= 80:
                            terminal.resize(40, 20)
                            terminal.read(0.4)
                            terminal.snapshot('browser-resized')
                            assert 'Filter: community' in '\n'.join(terminal.screen.display), 'Resize lost source/filter state'
                            terminal.resize(width, height)
                            terminal.read(0.3)
                    profile['checks'].append('Ctrl+K preserves existing draft; mouse opens filters; responsive resize preserves filter state')
                    terminal.send('\x1b')
                    terminal.send('\x1b')
                    start = len(terminal.data)
                    terminal.send('/mcp')
                    terminal.send('\r')
                    terminal.wait('Add MCP server', start)
                    terminal.wait('Reverse engineer', start)
                    terminal.snapshot('connections-browser')
                    terminal.send('\x1b')
                    subprocess.run(['node', str(cli), 'plugins', 'attach', 'rea', '--data', str(root / 'data'), '--state', str(root / 'state')],
                                   check=True, capture_output=True, text=True)
                    start = len(terminal.data)
                    terminal.send('/mcp')
                    terminal.send('\r')
                    terminal.wait('Reverse engineer', start)
                    if width >= 80:
                        terminal.wait('Enabled for this scope', start)
                    terminal.send('\x1b')
                    assert len(LocalProvider.requests) == requests_before, 'Browser actions sent a model request'
                    profile['checks'].append('full-screen persistent tabs, keyboard and mouse section selection, unified overview/skills/MCP, loaded skill completion and insertion, Discover and Community filter without model requests')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.palette_only:
                    start = len(terminal.data)
                    terminal.send('/verify-palette')
                    terminal.read(0.4)
                    terminal.snapshot('palette-wrapped-columns')
                    if terminal.screen is not None:
                        rows = terminal.screen.display

                        def locate_row(fragment):
                            for row, line in enumerate(rows):
                                if fragment in line:
                                    return row, line.index(fragment)
                            raise AssertionError(f'Could not locate {fragment!r} in the palette: {rows!r}')

                        # A narrow palette wraps inside a word and shows three lines per row, so match a marker's prefix.
                        short_description = locate_row('SHORT_DESC_')
                        long_description = locate_row('LONG_DESC_')
                        assert short_description[1] == long_description[1], f'Description columns were not aligned: {rows!r}'
                        # Command names carry their owner (ADR-0061) and wrap inside their column; read the column down the rows.
                        column = long_description[1]
                        name_rows = []
                        for following in rows[long_description[0]:long_description[0] + 6]:
                            part = following[:column].strip()
                            if not part:
                                break
                            name_rows.append(part)
                        long_name = ''.join(name_rows)
                        assert len(name_rows) > 1, f'The long command name did not wrap: {rows!r}'
                        # The first row is selected: the accent blue field (the welcome /help colour) with the selection text.
                        selected_cells = terminal.screen.buffer[short_description[0]]
                        assert selected_cells[column].bg == 'b3b9f4', f'The selected palette row was not the accent blue field: {selected_cells[column].bg!r}'
                        assert selected_cells[column].fg == '3b4072', f'The selected palette description was not the muted selection text: {selected_cells[column].fg!r}'
                        label_x = next(index for index, char in enumerate(rows[short_description[0]][:column]) if char.strip())
                        assert selected_cells[label_x].fg == '1d2252', f'The selected palette command was not the selection text: {selected_cells[label_x].fg!r}'
                        if width >= 80:
                            assert 'verify-palette-with-a-deliberately-long-command-name-that-wraps' in long_name, f'The wrapped name lost text: {rows!r}'
                            assert locate_row('SHORT_DESC_END')[0] != short_description[0] and locate_row('LONG_DESC_END')[0] != long_description[0], f'Descriptions did not wrap: {rows!r}'
                        else:
                            assert 'verify-palette-with' in long_name, f'The wrapped name lost text: {rows!r}'
                            assert rows[long_description[0] + 1][column:].strip() and rows[short_description[0] + 1][column:].strip(), f'Descriptions did not wrap: {rows!r}'
                        profile['checks'].append('command and description columns align; long names and both descriptions wrap in the rendered PTY')
                    else:
                        rendered = normalized(bytes(terminal.data[start:]))
                        for marker in ['SHORT_DESC_START', 'SHORT_DESC_END', 'LONG_DESC_START', 'LONG_DESC_END', 'name-that-wraps']:
                            assert marker in rendered, f'The wrapped palette did not render {marker!r}'
                        profile['checks'].append('long command and descriptions render; column geometry skipped because optional pyte is unavailable')
                    terminal.send('\x1b[B')
                    terminal.send('\r')
                    terminal.wait('PALETTE_LONG_EXECUTED', start, timeout=10)
                    profile['checks'].append('Down and Enter activate the second wrapped palette row')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.help_only:
                    start = len(terminal.data)
                    requests_before_help = len(LocalProvider.requests)
                    terminal.send('/help')
                    terminal.send('\r')
                    terminal.wait('LONG_DESC_END', start, timeout=10)
                    terminal.read(0.3)
                    terminal.snapshot('help-transcript')
                    if terminal.screen is not None:
                        # Page up in small bursts until the Core group is at the top: a long /help output needs more
                        # than twenty pages, and each burst is read before the next one is sent.
                        for _ in range(120):
                            if any(row.strip() == 'Core' for row in terminal.screen.display):
                                break
                            terminal.send('\x1b[5~' * 5)
                            terminal.read(0.15)
                        top_rows = terminal.screen.display
                        top = '\n'.join(top_rows)
                        assert 'Welcome back!' not in top, f'/help left the welcome message visible: {top_rows!r}'
                        assert all(group in top for group in ['Core', '/help', '/hotkeys', '/quit']), f'/help Core group is not visible: {top_rows!r}'

                        def locate_help(fragment, rows):
                            for row, line in enumerate(rows):
                                if fragment in line:
                                    return row, line.index(fragment)
                            raise AssertionError(f'Could not locate {fragment!r} in /help: {rows!r}')

                        help_row = locate_help('/help', top_rows)[0]
                        hotkeys_row = locate_help('/hotkeys', top_rows)[0]
                        quit_row = locate_help('/quit', top_rows)[0]
                        assert all(line.strip() for line in top_rows[help_row:quit_row + 1]), f'/help inserted blank rows between Core choices: {top_rows!r}'
                        if width >= 80:
                            assert hotkeys_row == help_row + 1 and quit_row == hotkeys_row + 1, f'Core choices were not contiguous: {top_rows!r}'
                            help_description = locate_help('List the commands', top_rows)[1]
                            hotkeys_description = locate_help('Keyboard controls', top_rows)[1]
                            assert help_description == hotkeys_description, f'Help descriptions did not align: {top_rows!r}'

                        # The documented groups are Core, Run, Model, Session, Inspect, Harness, Plugins and Prompts (terminal-tui.md).
                        wrapped_name = 'that-wraps' if width >= 80 else 'that-wr'
                        long_name = 'verify-palette-with-a-deliberately-long-command-name-that-wraps'

                        def name_column(page_text):
                            """The long command's name as its wrapped name column reads, joined across rows."""
                            rows = page_text.splitlines()
                            for index, row in enumerate(rows):
                                if 'LONG_DESC_START' in row:
                                    column = row.index('LONG_DESC_START')
                                    parts = []
                                    for following in rows[index:index + 6]:
                                        part = following[:column].strip()
                                        if not part:
                                            break
                                        parts.append(part)
                                    return ''.join(parts)
                            return ''
                        first_class_commands = ['/doctor', '/worktree', '/trajectory', '/subagents', '/agents', '/mcp']
                        wanted = ['Run', 'Model', 'Session', 'Inspect', 'Harness', 'Plugins', *first_class_commands, 'SHORT_DESC_START', 'SHORT_DESC_END', 'LONG_DESC_START', 'LONG_DESC_END']
                        # Where a long name wraps depends on its owner prefix (ADR-0061); its whole name is in its column.
                        wrapped = lambda: any(long_name in name_column(page) for page in pages) if width >= 80 else wrapped_name in '\n'.join(pages)
                        pages = [top]
                        for _ in range(120):
                            if all(item in '\n'.join(pages) for item in wanted) and wrapped():
                                break
                            terminal.send('\x1b[6~')
                            terminal.read(0.15)
                            pages.append('\n'.join(terminal.screen.display))
                        rendered = '\n'.join(pages)
                        for group in ['Run', 'Model', 'Session', 'Inspect', 'Harness', 'Plugins']:
                            assert group in rendered, f'/help did not render the {group} group while scrolling: {pages!r}'
                        for marker in ['SHORT_DESC_START', 'SHORT_DESC_END', 'LONG_DESC_START', 'LONG_DESC_END', *first_class_commands]:
                            assert marker in rendered, f'/help did not render expected command content {marker!r}'
                        assert wrapped(), f'/help did not wrap the long command name within its column: {pages!r}'
                        if width >= 80:
                            aligned_page = next((page.splitlines() for page in pages if 'SHORT_DESC_START' in page and 'LONG_DESC_START' in page), None)
                            assert aligned_page is not None, f'Could not inspect both extension descriptions in one view: {pages!r}'
                            short_column = locate_help('SHORT_DESC_START', aligned_page)[1]
                            long_column = locate_help('LONG_DESC_START', aligned_page)[1]
                            assert short_column == long_column, f'Extension descriptions did not align: {aligned_page!r}'
                        profile['checks'].append('/help groups commands, wraps both columns, and keeps choices contiguous at ' + dimensions)
                    else:
                        rendered = normalized(bytes(terminal.data[start:]))
                        for marker in ['LONG_DESC_START', 'LONG_DESC_END']:
                            assert marker in rendered, f'/help did not render wrapped content {marker!r}'
                        profile['checks'].append('/help command and description wrapping render; screen layout assertions skipped because optional pyte is unavailable')
                    assert len(LocalProvider.requests) == requests_before_help, '/help sent a model request'
                    terminal.send('/quit\r')
                    continue
                if args.jump_latest_only:
                    start = len(terminal.data)
                    terminal.send('verify-scroll-latest\r')
                    terminal.wait('LOCAL_SCROLL_TAIL', start, timeout=50)
                    record = wait_for_goal(terminal, root, 'verify-scroll-latest')
                    assert record.get('status') == 'completed', 'The long transcript fixture did not complete'
                    terminal.read(0.3)
                    assert has_slim_scrollbar_at_right_edge(bytes(terminal.data[start:]), width), 'The slim transcript scrollbar thumb was not emitted at the right edge'
                    if terminal.screen is not None:
                        assert 'Jump to latest' not in '\n'.join(terminal.screen.display), 'The jump badge appeared while pinned to the latest message'
                        assert any('▕' in line[-4:] for line in terminal.screen.display), 'The slim transcript scrollbar thumb was not rendered at the right edge'
                    terminal.scroll(max(1, width // 2), max(1, height // 2))
                    terminal.wait('Jump to latest', start, timeout=10)
                    assert has_slim_scrollbar_at_right_edge(bytes(terminal.data[start:]), width), 'The slim transcript scrollbar thumb disappeared from the right edge after scrolling away'
                    if terminal.screen is not None:
                        assert 'Jump to latest' in '\n'.join(terminal.screen.display), 'Mouse-wheel scrolling away did not show the jump badge'
                        assert any('▕' in line[-4:] for line in terminal.screen.display), 'The slim scrollbar thumb disappeared after scrolling away'
                        terminal.click_text('Jump to latest')
                        terminal.read(0.3)
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Jump to latest' not in visible, 'Clicking the badge did not hide it at the latest message'
                        assert 'LOCAL_SCROLL_TAIL' in visible, 'Clicking the badge did not return to the latest transcript content'
                        terminal.send('\x1b[5~')
                        terminal.wait('Jump to latest', start, timeout=10)
                        terminal.click_text('Jump to latest')
                        terminal.read(0.3)
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Jump to latest' not in visible and 'LOCAL_SCROLL_TAIL' in visible, 'Clicking the badge after PgUp did not return to the latest message'
                        profile['checks'].append('slim right-edge scrollbar thumb; badge hidden while pinned, shown after wheel and PageUp scrolling, and clicked to return to latest content')
                    else:
                        terminal.click(max(1, width - 10), max(1, height - 7))
                        terminal.read(0.3)
                        terminal.send('\x1b[5~')
                        terminal.wait('Jump to latest', start, timeout=10)
                        terminal.click(max(1, width - 10), max(1, height - 7))
                        terminal.read(0.3)
                        profile['checks'].append('slim right-edge glyph emitted; badge appears after wheel and PageUp scrolling; screen rendering assertions skipped because optional pyte is unavailable')
                    terminal.send('/quit\r')
                    continue
                if args.compaction_only:
                    start = len(terminal.data)
                    terminal.send(f'/resume {compaction_session}\r')
                    rule = 'Context compacted · 12,345 tokens · click to hide'
                    terminal.wait(rule, start, timeout=20)
                    terminal.wait('COMPACTION_FIXTURE_BODY', start, timeout=15)
                    terminal.read(0.5)
                    if terminal.screen is not None:
                        lines = terminal.screen.display
                        def row(text):
                            matches = [index for index, line in enumerate(lines) if text in line]
                            assert len(matches) == 1, f'Expected {text!r} once on screen: {lines!r}'
                            return matches[0]
                        order = [row('An earlier discussion'), row(rule), row('COMPACTION_FIXTURE_BODY'), row('End of summary'), row('Please inspect the persisted')]
                        assert order == sorted(order), f'Compaction history is out of order {order}: {lines!r}'
                    terminal.snapshot('compaction-expanded-after-resume')
                    if terminal.screen is not None:
                        start = len(terminal.data)
                        terminal.click_text('Context compacted')
                        terminal.wait('click to show', start, timeout=15)
                        terminal.read(0.3)
                        visible = '\n'.join(terminal.screen.display)
                        assert 'COMPACTION_FIXTURE_BODY' not in visible and 'End of summary' not in visible, 'Clicking the rule did not hide the summary'
                        terminal.snapshot('compaction-collapsed-by-click')
                        start = len(terminal.data)
                        terminal.send('\x0f')
                        terminal.wait('COMPACTION_FIXTURE_BODY', start, timeout=15)
                    profile['checks'].append('persisted compaction reloads with the earlier chat, a labelled rule, the summary shown as a reply, an end rule, then later chat; a click hides the summary and Ctrl+O shows it again')
                    continue
                if args.thinking_only:
                    start = len(terminal.data)
                    terminal.send('verify-thinking')
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL:', start, timeout=50)
                    record = wait_for_goal(terminal, root, 'verify-thinking')
                    assert record.get('status') == 'completed', 'The thinking-visibility fixture did not complete'
                    terminal.read(0.3)
                    request_count = len(LocalProvider.requests)
                    thinking = 'LOCAL_THINKING: inspect the real isolated fixture.'
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert thinking in visible, f'Thinking should initially be visible: {terminal.screen.display!r}'
                    terminal.snapshot('thinking-visible')

                    start = len(terminal.data)
                    terminal.send('/thinking hide')
                    terminal.send('\r')
                    terminal.wait('Thinking blocks hidden.', start)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert thinking not in visible, f'/thinking hide left thinking visible: {terminal.screen.display!r}'
                        assert 'LOCAL_FINAL:' in visible, 'Hiding thinking also hid the assistant response'
                    terminal.snapshot('thinking-hidden')

                    start = len(terminal.data)
                    terminal.send('/thinking show')
                    terminal.send('\r')
                    terminal.wait('Thinking blocks shown.', start)
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert thinking in visible, f'/thinking show did not restore thinking: {terminal.screen.display!r}'
                    terminal.snapshot('thinking-shown')

                    start = len(terminal.data)
                    terminal.send('/thinking')
                    terminal.send('\r')
                    terminal.wait('Thinking blocks hidden.', start)
                    if terminal.screen is not None:
                        assert thinking not in '\n'.join(terminal.screen.display), '/thinking did not toggle thinking off'
                    terminal.send('/thinking')
                    terminal.send('\r')
                    terminal.wait('Thinking blocks shown.', start)
                    if terminal.screen is not None:
                        assert thinking in '\n'.join(terminal.screen.display), '/thinking did not toggle thinking on'
                    assert len(LocalProvider.requests) == request_count, '/thinking sent a model request instead of changing display settings'
                    if terminal.screen is None:
                        profile['checks'].append('/thinking show, hide, and bare toggle are handled without sending model requests')
                        profile['checks'].append('rendered visibility assertions skipped because pyte is unavailable')
                    else:
                        profile['checks'].append('/thinking show, hide, and bare toggle update rendered transcript visibility without sending model requests')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.markdown_only:
                    start = len(terminal.data)
                    terminal.send('verify-markdown\r')
                    terminal.wait('LOCAL_MARKDOWN_START', start, timeout=50)
                    if terminal.screen is not None:
                        terminal.assert_blank_line_before('verify-markdown', 'user bubble top padding')
                        terminal.assert_blank_line_after('verify-markdown', 'user bubble bottom padding')
                        terminal.assert_blank_rows_before(
                            'LOCAL_THINKING: inspect the real isolated fixture.', 2,
                            'one user bubble bottom-padding row and one inter-entry row before thinking'
                        )
                        terminal.assert_blank_rows_before(
                            'LOCAL_MARKDOWN_START', 1, 'one row between thinking and assistant'
                        )
                    terminal.wait('LOCAL_MARKDOWN_DONE', start, timeout=50)
                    terminal.read(0.4)
                    raw = bytes(terminal.data[start:])
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(raw)
                    captured = normalized(raw)
                    for phrase in ['Primary heading', 'Secondary heading', 'Harness docs', 'bold', 'italic', 'deleted',
                                   'inline code', 'PYTHON', 'print("hello")', 'BASH', 'echo "ready"',
                                   'TYPESCRIPT', 'const answer = 42', 'Quoted guidance', 'unordered item',
                                   'ordered item', 'complete', 'pending', 'ONE_DIGIT_START', 'ONE_DIGIT_CONT',
                                   'TWO_DIGIT_START', 'TWO_DIGIT_CONT', 'THREE_DIGIT_START', 'THREE_DIGIT_CONT',
                                   'BULLET_START', 'BULLET_CONT', 'NESTED_BULLET_START', 'NESTED_PARENT_CONT', 'NESTED_CHILD_START',
                                   'NESTED_CHILD_CONT', 'Name', 'Value', 'Markdown', 'Alt text',
                                   'R0%', 'LOCAL_MARKDOWN_DONE']:
                        assert phrase in visible or phrase in captured, f'Markdown PTY output did not include {phrase!r}'
                    assert has_truecolor_foreground(raw, '#3a3a44'), 'Fenced code panel border color was not emitted'
                    assert has_styled_text(raw, '#b3b9f4', b'print'), 'Python function highlighting was not emitted'
                    assert has_styled_text(raw, '#a6da95', b'"hello"'), 'Python string highlighting was not emitted'
                    assert has_styled_text(raw, '#b3b9f4', b'echo'), 'Bash command highlighting was not emitted'
                    assert has_styled_text(raw, '#a6da95', b'"ready"'), 'Bash string highlighting was not emitted'
                    assert has_styled_text(raw, '#c6a0f6', b'const'), 'TypeScript keyword highlighting was not emitted'
                    assert 'https://example.test/docs' not in visible and 'https://example.test/docs' not in captured, 'Markdown displayed the link destination instead of only its label'
                    assert 'https://example.test/image.png' not in visible and 'https://example.test/image.png' not in captured, 'Markdown displayed an image destination instead of only its alt text'
                    assert re.search(rb'\x1b\[[0-9;]*38;2;179;185;244(?:;[0-9]+)*m', raw), 'Markdown link color was not emitted as Harness blue'
                    terminal.snapshot('markdown-transcript')
                    if terminal.screen is not None:
                        rows = list(terminal.screen.display)
                        bullet = list_text_column(rows, 'BULLET_START', 'BULLET_CONT', 'bulleted list')
                        one = list_text_column(rows, 'ONE_DIGIT_START', 'ONE_DIGIT_CONT', 'numbered list from 1')
                        two = list_text_column(rows, 'TWO_DIGIT_START', 'TWO_DIGIT_CONT', 'numbered list from 10')
                        three = list_text_column(rows, 'THREE_DIGIT_START', 'THREE_DIGIT_CONT', 'numbered list from 100')
                        parent = list_text_column(rows, 'NESTED_BULLET_START', 'NESTED_PARENT_CONT', 'parent of a nested list')
                        child = list_text_column(rows, 'NESTED_CHILD_START', 'NESTED_CHILD_CONT', 'nested list')
                        assert bullet == one, f'a bullet list starts its text at column {bullet}, a numbered list at {one}'
                        assert (two, three) == (one + 1, one + 2), f'a list widens one column per digit: columns {one}, {two}, {three}'
                        assert parent == one and child > parent, f'a nested list sits under its parent text: columns {parent} and {child}'
                        profile['checks'].append('list items hang under their text: bullets and numbers share a column, it widens per digit, and nested lists indent')
                        profile['checks'].append('one row of user-bubble top/bottom padding, one row between entries, and Markdown H1 spacing')
                    else:
                        profile['checks'].append('transcript spacing assertions skipped because pyte is unavailable')
                    if terminal.screen is not None:
                        link_x, link_y = terminal.locate('Harness docs')
                        resting = terminal.screen.buffer[link_y - 1][link_x - 1].fg
                        assert resting == 'b3b9f4', f'Markdown link should rest in Harness blue, got {resting!r}'
                        before_move = list(terminal.screen.display)
                        terminal.move(link_x, link_y)
                        terminal.read(0.3)
                        after_move = terminal.screen.buffer[link_y - 1][link_x - 1].fg
                        assert after_move == resting, f'pointer movement changed the Markdown link color: {resting!r} -> {after_move!r}'
                        assert list(terminal.screen.display) == before_move, 'pointer movement changed the rendered Markdown screen'
                        assert 'Click to open' not in '\n'.join(terminal.screen.display), 'the status line should not advertise link hover'
                        terminal.snapshot('markdown-link-no-hover')
                        terminal.move(1, 1)
                        terminal.read(0.2)
                        assert terminal.screen.buffer[link_y - 1][link_x - 1].fg == resting, 'Markdown link color changed after the pointer left'
                        profile['checks'].append('label-only Markdown links stay unchanged under pointer movement and keep their click gesture')
                        terminal.click(1, 1)
                        terminal.read(0.2)
                        terminal.ctrl_click(*terminal.locate('Missing note'))
                        terminal.wait('That link points at a file that is not there.', start, timeout=10)
                        profile['checks'].append('Ctrl+click opens the link under the pointer, after a plain click left a selection behind, and a refused target reports instead of running')
                    else:
                        profile['checks'].append('label-only Markdown links; no-hover screen assertion skipped because optional pyte is unavailable')
                    profile['checks'].append('streamed Markdown, status-bar cache rate, code, quotes, lists, tables, dividers and image alt text')
                    continue
                if args.file_completion_only:
                    start = len(terminal.data)
                    terminal.send('inspect completion-fixture/al')
                    terminal.send('\t')
                    terminal.wait('completion-fixture/alpha.ts', start)
                    terminal.snapshot('file-completion-list')
                    if terminal.screen is not None:
                        before_move = list(terminal.screen.display)
                        terminal.move(*terminal.locate('completion-fixture/alpine.ts'))
                        terminal.read(0.3)
                        assert list(terminal.screen.display) == before_move, 'Pointer movement changed the selected file completion'
                        profile['checks'].append('pointer movement leaves file-completion selection unchanged')
                    accepted = len(terminal.data)
                    terminal.send('\r')
                    terminal.read(0.2)
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(terminal.data[accepted:])
                    assert ('inspect completion-fixture/alpha.ts' in visible if terminal.screen is not None else 'pha.ts' in visible), 'Enter did not insert the selected file path into the prompt'

                    terminal.send('\x03')
                    start = len(terminal.data)
                    terminal.send('inspect completion-fixture/ass')
                    terminal.send('\t')
                    terminal.wait('completion-fixture/assets/', start)
                    terminal.snapshot('folder-completion-list')
                    accepted = len(terminal.data)
                    terminal.send('\t')
                    terminal.read(0.2)
                    visible = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(terminal.data[accepted:])
                    assert ('inspect completion-fixture/assets/' in visible if terminal.screen is not None else 'ets/' in visible), 'Tab did not insert the selected folder with a trailing slash'
                    profile['checks'].append('Tab opens matching file/folder suggestions; Enter and Tab insert the selected path')
                    terminal.send('\x03')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.questions_only:
                    terminal.send('\x1b[Z')
                    terminal.read(0.2)
                    start = len(terminal.data)
                    terminal.send('verify-batch\r')
                    terminal.allow_question(start)
                    terminal.wait('Batch choice', start)
                    terminal.read(0.2)
                    def question_body_span(title):
                        terminal.send('\x1b[1;5H')
                        terminal.read(0.2)
                        _, title_row = terminal.locate(title)
                        _, hint_row = terminal.locate('↑↓')
                        return hint_row - title_row
                    first_tab_body_span = None
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Batch reason' in visible and 'LOCAL_BATCH_CHOICE' in visible, f'Question labels or title were not rendered: {terminal.screen.display!r}'
                        batch_a_x, batch_a_y = terminal.locate('Batch A')
                        batch_a_line = terminal.screen.display[batch_a_y - 1]
                        assert '○' in batch_a_line[:batch_a_x - 1], f'An unselected multi-select choice did not use the empty-circle marker: {terminal.screen.display!r}'
                        assert 'Sketch ·' not in visible, 'The sketch caption returned'
                        assert 'Reply…' not in visible and 'Or reply directly to this question…' not in visible, 'The chat composer remained visible during a question'
                        assert 'Verifier First' not in visible and 'terminal-verifier' not in visible, 'The lower context status bar remained visible during a question'
                        assert 'Tab reopen' not in visible and '1 of 2' not in visible and '×' not in visible, 'The question pager or collapse controls remained visible'
                        terminal.assert_blank_line_after('Batch choice', 'Question tabs')
                        terminal.assert_blank_line_after('LOCAL_BATCH_CHOICE', 'Question title')
                        first_tab_body_span = question_body_span('LOCAL_BATCH_CHOICE')
                        def question_body_rows():
                            _, title_row = terminal.locate('LOCAL_BATCH_CHOICE')
                            _, hint_row = terminal.locate('↑↓')
                            return list(terminal.screen.display[title_row - 1:hint_row - 1])
                        before_move = question_body_rows()
                        terminal.move(*terminal.locate('Batch B'))
                        terminal.read(0.3)
                        assert question_body_rows() == before_move, 'Pointer movement changed question focus or its sketch preview'
                        profile['checks'].append('pointer movement leaves question focus and preview unchanged')
                    terminal.send('\x1b[6~')  # Scroll the compact question body to its focused sketch preview.
                    terminal.wait('A_SKETCH', start)
                    if terminal.screen is not None:
                        assert 'Sketch ·' not in '\n'.join(terminal.screen.display) and 'A_SKETCH' in '\n'.join(terminal.screen.display), f'The focused choice sketch was not rendered literally: {terminal.screen.display!r}'
                    terminal.send('\x1b[B')
                    terminal.send('\x1b[6~')  # Keep the preview in view after changing choice focus.
                    terminal.wait('B_SKETCH', start)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'Sketch ·' not in visible and 'B_SKETCH' in visible, f'Choice focus did not update the shared sketch preview: {terminal.screen.display!r}'
                        assert question_body_span('LOCAL_BATCH_CHOICE') == first_tab_body_span, 'Changing focus to a taller sketch resized the active question tab'
                    terminal.send('\r')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        assert question_body_span('LOCAL_BATCH_CHOICE') == first_tab_body_span, 'Selecting a choice resized the active question tab'
                    terminal.send('\r')
                    terminal.read(0.2)
                    terminal.send('\x1b[A')
                    terminal.wait('A_SKETCH', start)
                    terminal.read(0.2)
                    terminal.send('\x1b[C')  # Switch from the sketch-heavy tab to a compact question.
                    terminal.read(0.3)
                    if terminal.screen is not None:
                        visible = '\n'.join(terminal.screen.display)
                        assert 'LOCAL_BATCH_REASON' in visible, f'Right did not select the compact question tab: {terminal.screen.display!r}'
                        reason_a_row = terminal.locate('Reason A')[1]
                        reason_b_row = terminal.locate('Reason B')[1]
                        assert reason_b_row > reason_a_row, f'The compact tab did not show both choices: {terminal.screen.display!r}'
                        terminal.assert_blank_rows_before('Something else…', 1, 'compact tab has one intentional row before Something else')
                        compact_tab_body_span = question_body_span('LOCAL_BATCH_REASON')
                        assert compact_tab_body_span < first_tab_body_span, f'Tab switching did not load its question-specific height ({first_tab_body_span} vs {compact_tab_body_span}): {terminal.screen.display!r}'
                    terminal.send('\x1b[D')  # Return to the sketch tab and make sure it can expand again.
                    terminal.read(0.2)
                    terminal.send('\x1b[6~')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        assert 'A_SKETCH' in '\n'.join(terminal.screen.display), f'Returning to the sketch tab did not restore its preview: {terminal.screen.display!r}'
                        assert question_body_span('LOCAL_BATCH_CHOICE') == first_tab_body_span, 'Returning to a question did not restore its fixed tab height'
                    terminal.send('\x1b[1;5H')
                    terminal.read(0.2)
                    color_start = len(terminal.data)
                    terminal.send('\r')
                    terminal.read(0.2)
                    color_output = bytes(terminal.data[color_start:])
                    assert has_truecolor_background(color_output, QUESTION_SELECTED_BG), 'Selected question choice did not emit the dark-green row background'
                    assert has_truecolor_background(color_output, QUESTION_ACTION_BG), 'Continue action did not emit its green button background'
                    if terminal.screen is not None:
                        batch_a_x, batch_a_y = terminal.locate('Batch A')
                        batch_a_line = terminal.screen.display[batch_a_y - 1]
                        assert '✓' in batch_a_line[:batch_a_x - 1], f'A selected multi-select choice did not use the checklist checkmark: {terminal.screen.display!r}'
                    terminal.snapshot('question-selected')
                    if terminal.screen is not None:
                        original_tab_body_span = question_body_span('LOCAL_BATCH_CHOICE')
                        resized_height = max(18, min(height - 8, 24))
                        terminal.resize(width, resized_height)
                        terminal.read(0.5)
                        smaller_tab_body_span = question_body_span('LOCAL_BATCH_CHOICE')
                        assert smaller_tab_body_span < original_tab_body_span, f'Terminal resize did not recalculate the question tab height: {terminal.screen.display!r}'
                        batch_a_x, batch_a_y = terminal.locate('Batch A')
                        assert '✓' in terminal.screen.display[batch_a_y - 1][:batch_a_x - 1], 'Terminal resize discarded the staged choice'
                        terminal.resize(width, height)
                        terminal.read(0.5)
                        assert question_body_span('LOCAL_BATCH_CHOICE') == original_tab_body_span, 'Restoring terminal dimensions did not recalculate the original tab height'
                        terminal.send('\x1b[B')
                        terminal.read(0.2)
                        batch_b_x, batch_b_y = terminal.locate('Batch B')
                        batch_b_line = terminal.screen.display[batch_b_y - 1]
                        assert '○' in batch_b_line[:batch_b_x - 1], f'An unselected choice next to a selected choice did not use the empty-circle marker: {terminal.screen.display!r}'
                        terminal.send('\x1b[A')
                        terminal.read(0.2)
                    profile['checks'].append('multi-select choices use checklist glyphs: checkmark when selected and empty circle when unselected')
                    long_note = 'A choice note wraps across several terminal rows while keeping every word fully editable.'
                    long_text = 'A free-text answer wraps across terminal rows while keeping the original response intact.'
                    note_text = long_note if width >= 80 else 'why'
                    note_color_start = len(terminal.data)
                    terminal.send('n')
                    terminal.wait('Note:', start)
                    note_output = bytes(terminal.data[note_color_start:])
                    assert has_truecolor_foreground(note_output, QUESTION_NOTE_LABEL), 'The Note: label did not use its accent color'
                    if terminal.screen is not None:
                        note_x, note_y = terminal.locate('Note:')
                        description_x, description_y = terminal.locate('First batch answer')
                        assert note_x == description_x and note_y > description_y, f'Choice note did not align under its description column: {terminal.screen.display!r}'
                    terminal.send(note_text)
                    if width >= 80:
                        terminal.send('\t')
                        terminal.wait('Tab action · Enter', start)
                        terminal.send(long_text)
                        terminal.snapshot('question-wrapped-inputs')
                        if terminal.screen is not None:
                            visible = '\n'.join(terminal.screen.display)
                            assert 'A choice note wraps' in visible and 'fully editable.' in visible, f'Wrapped note text was truncated: {terminal.screen.display!r}'
                            assert 'A free-text answer' in visible and 'response intact.' in visible, f'Wrapped free-text answer was truncated: {terminal.screen.display!r}'
                            note_row = terminal.locate('A choice note wraps')[1]
                            note_tail_row = terminal.locate('fully editable.')[1]
                            answer_row = terminal.locate('A free-text answer')[1]
                            answer_tail_row = terminal.locate('response intact.')[1]
                            assert note_tail_row > note_row, 'The description-aligned note did not visually wrap'
                            if width < 120:
                                assert answer_tail_row > answer_row, 'The Something else field did not visually wrap'
                            else:
                                assert answer_tail_row == answer_row, 'Wide terminal answer wrapped unexpectedly'
                    else:
                        terminal.send('\t')
                    terminal.send('\t')
                    terminal.send('\r')
                    terminal.wait('LOCAL_BATCH_REASON', start)
                    terminal.send('\t')
                    terminal.send('PTY grouped reason')
                    terminal.snapshot('question-something-else')
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL', start)
                    batch_record = wait_for_goal(terminal, root, 'verify-batch')
                    terminal.read(0.4)
                    batch_answers = [event['payload'] for event in batch_record['_events'] if event['type'] == 'question.answered']
                    assert len(batch_answers) == 2 and batch_answers[0]['batchId'] == batch_answers[1]['batchId'], 'Grouped answers lost their actual batch identity'
                    assert batch_answers[0]['selected'] == ['Batch A'], 'The selected batch choice was not persisted exactly'
                    if width >= 80:
                        assert batch_answers[0]['notes'] == {'Batch A': long_note} and batch_answers[0]['text'] == long_text, 'Choice note or wrapped free-text answer was not persisted exactly'
                    else:
                        assert batch_answers[0]['notes'] == {'Batch A': 'why'} and not batch_answers[0].get('text'), 'Compact terminal note alignment changed the note or added free text'
                    assert batch_answers[1]['text'] == 'PTY grouped reason', 'Choice-backed Something else answer was not persisted exactly'
                    profile['checks'].append(
                        'choice sketch preview follows keyboard focus at the compact terminal size; question answers persist'
                        if width < 80 else
                        'choice sketch preview follows keyboard focus; labeled tabs replace pager controls; composer/status bar are hidden; n opens wrapped choice notes; wrapped Something else text and batch answers persist'
                    )
                    # A plain single question reproduces the reported gap without sketch height affecting the layout.
                    start = len(terminal.data)
                    terminal.send('verify-question-layout\r')
                    terminal.allow_question(start, question_marker='LAYOUT_QUESTION_TITLE')
                    terminal.wait('LAYOUT_QUESTION_TITLE', start)
                    terminal.wait('Skip and Submit', start)
                    terminal.read(0.3)
                    if terminal.screen is None:
                        raise AssertionError('Question layout verification requires pyte')
                    visible = '\n'.join(terminal.screen.display)
                    assert 'Reply…' not in visible and 'Verifier First' not in visible, 'The chat composer or status bar remained visible during a question'
                    transcript_row = terminal.locate('LOCAL_STAGE_0')[1]
                    question_row = terminal.locate('LAYOUT_QUESTION_TITLE')[1]
                    assert transcript_row < question_row, f'The chat transcript was not visible above the question dock: {terminal.screen.display!r}'
                    if width >= 80:
                        for _ in range(3):
                            terminal.send('\x1b[B')
                    else:
                        terminal.send('\x1b[1;5F')  # Ctrl+End reveals the final choice in the compact viewport.
                    terminal.read(0.2)
                    answer_control = 'Something else…' if width >= 80 else 'Skip and Submit'
                    answer_row = terminal.locate(answer_control)[1]
                    description_row = terminal.locate('LAYOUT_DESC_4_END')[1]
                    assert description_row < answer_row, f'The final choice was not above the answer controls: {terminal.screen.display!r}'
                    terminal.assert_blank_rows_before(answer_control, 1, 'one intentional row between the final choice and answer controls')
                    if width < 80:
                        terminal.send('\x1b[1;5H')  # Ctrl+Home restores the initial choice before submitting.
                        terminal.read(0.2)
                    terminal.snapshot('question-compact-chat-transcript')
                    terminal.send('\r')
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL', start)
                    layout_record = wait_for_goal(terminal, root, 'verify-question-layout')
                    layout_answers = [event['payload'] for event in layout_record['_events'] if event['type'] == 'question.answered']
                    expected_layout_answer = ['Other'] if width >= 80 else ['Tool gate']
                    assert len(layout_answers) == 1 and layout_answers[0]['selected'] == expected_layout_answer, 'The compact question layout changed its staged answer'
                    profile['checks'].append('single-question dock fits its content, keeps the transcript above, and leaves only one row before Something else')
                    # Use the production path again with deliberately uneven rows and a large diagram.
                    start = len(terminal.data)
                    terminal.send('verify-wireframe\r')
                    terminal.allow_question(start, question_marker='UI layout')
                    terminal.wait('UI layout', len(terminal.data) - 1)
                    terminal.read(0.3)
                    if terminal.screen is None:
                        raise AssertionError('Question geometry verification requires pyte')
                    ax, ay = terminal.locate('DESC_A')
                    bx, by = terminal.locate('DESC_B')
                    assert ax == bx and by > ay, f'Choice description columns are not aligned: {terminal.screen.display!r}'
                    assert terminal.locate('Short')[0] < ax, 'Choice label was stacked above its description'
                    assert 'Sketch ·' not in '\n'.join(terminal.screen.display), 'Sketch caption returned'
                    terminal.snapshot('question-aligned-columns')
                    if 'A_FOCUS' not in '\n'.join(terminal.screen.display):
                        terminal.send('\x1b[6~')  # PageDown: dock body, not transcript.
                    terminal.read(0.2)
                    visible = '\n'.join(terminal.screen.display)
                    assert 'A_FOCUS' in visible, f'Question scrolling did not reveal the contextual sketch: {terminal.screen.display!r}'
                    if width >= 80:
                        assert re.search(r'┌─+┬', visible), 'Nested table corners and column junctions were not connected'
                        assert any(re.fullmatch(r'\s*├─+┤\s*', line) for line in terminal.screen.display), 'Connected sketch divider was not visible'
                        if width >= 120:
                            _, title_row = terminal.locate('Empty welcome')
                            rendered_title = terminal.screen.display[title_row - 1]
                            title_match = re.search(r'┌─+ Empty welcome ─+┐', rendered_title)
                            assert title_match, f'Title-bearing frame rule was not connected: {rendered_title!r}'
                            left_edge, right_edge = title_match.start(), title_match.end() - 1
                            _, focus_row = terminal.locate('A_FOCUS')
                            rendered_focus = terminal.screen.display[focus_row - 1]
                            assert rendered_focus[left_edge] == '│' and rendered_focus[right_edge] == '│', f'Frame edges did not align around A_FOCUS: {rendered_focus!r}'
                            for _ in range(4):
                                terminal.send('\x1b[1;2B')  # Reveal the repaired lower rows inside the sketch viewport.
                            for label in ('[x orange]', '[AGENT blue display]'):
                                _, row = terminal.locate(label)
                                rendered_row = terminal.screen.display[row - 1]
                                assert rendered_row[left_edge] == '│' and rendered_row[right_edge] == '│', f'Frame edges did not align around {label}: {rendered_row!r}'
                    terminal.snapshot('question-connected-frame')
                    answer_control_visible = any('Something else' in line for line in terminal.screen.display) if width >= 80 else any('Skip' in line or 'Continue' in line for line in terminal.screen.display)
                    assert answer_control_visible, 'Scrolling hid answer controls'
                    if width < 120:
                        for _ in range(16):
                            terminal.send('\x1b[1;2C')  # Shift+Right pans without changing the question.
                        assert 'NEIGHBOR' in '\n'.join(terminal.screen.display), f'Horizontal sketch panning failed: {terminal.screen.display!r}'
                        for _ in range(16):
                            terminal.send('\x1b[1;2D')
                    for _ in range(20):
                        terminal.send('\x1b[1;2B')
                    terminal.send('\x1b[1;5F')  # Ctrl+End reveals the lower preview rows in the compact dock.
                    assert 'A_BOTTOM' in '\n'.join(terminal.screen.display), f'Vertical sketch panning failed: {terminal.screen.display!r}'
                    terminal.snapshot('question-panned-sketch')
                    # Resize with a staged answer, then submit that exact choice.
                    terminal.send('\x1b[1;5H')  # Ctrl+Home returns to the question choices.
                    terminal.send('\r')
                    terminal.resize(60 if width >= 80 else 120, 24 if width >= 80 else 40)
                    terminal.read(0.5)
                    terminal.send('\x1b[1;5H')
                    ax, _ = terminal.locate('DESC_A')
                    bx, _ = terminal.locate('DESC_B')
                    assert ax == bx, 'Resizing changed per-row column alignment'
                    terminal.send('\t')
                    terminal.send('Resize draft')
                    terminal.resize(width, height)
                    terminal.read(0.5)
                    if width >= 80:
                        assert 'Resize draft' in '\n'.join(terminal.screen.display), f'Resize discarded the answer draft: {terminal.screen.display!r}'
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL', start)
                    wire_record = wait_for_goal(terminal, root, 'verify-wireframe')
                    wire_request = [event['payload'] for event in wire_record['_events'] if event['type'] == 'question.requested'][0]
                    stored_sketch = wire_request['options'][0]['sketch']
                    assert stored_sketch == wireframe_fixture('A'), 'Display projection rewrote the persisted ASCII sketch'
                    wire_answer = [event['payload'] for event in wire_record['_events'] if event['type'] == 'question.answered'][0]
                    assert 'sketch' not in wire_answer and 'uiSketch' not in wire_answer, 'Display metadata leaked into the answer'
                    assert wire_answer['selected'] == ['Short'] and wire_answer['text'] == 'Resize draft', 'Resize or panning changed the staged answer'
                    profile['checks'].append('screen-coordinate aligned columns, normalized contextual frame, two-axis panning, pinned controls and resize-preserved answer')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.history_only:
                    def wait_for_history_runs(goal, count, native_session_id):
                        deadline = time.monotonic() + 30
                        while time.monotonic() < deadline:
                            completed = [record for record in records(root)
                                         if record.get('goal') == goal and record.get('status') == 'completed']
                            if len(completed) >= count and all(record.get('nativeSessionId') == native_session_id for record in completed):
                                return completed
                            terminal.read(0.1)
                        raise AssertionError(f'{count} completed history runs for {goal!r} were not recorded in session {native_session_id!r}')

                    def wait_for_bash_command(native_session_id, command):
                        deadline = time.monotonic() + 20
                        while time.monotonic() < deadline:
                            session_path = native_history(root, native_session_id)
                            if session_path is not None:
                                for line in session_path.read_text().splitlines():
                                    try:
                                        message = json.loads(line).get('message', {})
                                    except json.JSONDecodeError:
                                        continue
                                    if message.get('role') == 'bashExecution' and message.get('command') == command:
                                        return message
                            terminal.read(0.1)
                        raise AssertionError(f'Bash command {command!r} was not recorded in session {native_session_id!r}')

                    first_goal = 'verify-history-first-session'
                    terminal.send(first_goal)
                    terminal.send('\r')
                    first_record = wait_for_goal(terminal, root, first_goal)
                    assert first_record.get('status') == 'completed', 'Initial prompt-history turn did not complete'
                    first_session = first_record.get('nativeSessionId')
                    assert native_history(root, first_session), 'Initial prompt history did not retain its native session'

                    terminal.send('/new\r')
                    terminal.read(0.8)
                    terminal.send('\x1b[A')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        composer = '\n'.join(terminal.screen.display[-8:])
                        assert '/new' in composer, 'Up did not recall the slash command used to create the session'
                    terminal.send('\x03')
                    terminal.read(0.2)
                    second_goal = 'verify-history-second-session'
                    terminal.send(second_goal)
                    terminal.send('\r')
                    second_record = wait_for_goal(terminal, root, second_goal)
                    assert second_record.get('status') == 'completed', 'The new session did not accept a fresh prompt after Up'
                    second_session = second_record.get('nativeSessionId')
                    assert second_session and second_session != first_session, 'The new prompt was not recorded in a distinct native session'

                    terminal.send('scratch-draft')
                    terminal.send('\x1b[A')
                    terminal.send('\r')
                    wait_for_history_runs(second_goal, 2, second_session)

                    third_goal = 'verify-history-third-session'
                    terminal.send(third_goal)
                    terminal.send('\r')
                    third_record = wait_for_goal(terminal, root, third_goal)
                    assert third_record.get('nativeSessionId') == second_session, 'The third prompt left the active history session'

                    terminal.send('scratch-draft')
                    terminal.send('\x1b[A')
                    terminal.send('\x1b[D' * len(third_goal))
                    terminal.send('\x1b[A')
                    terminal.send('\r')
                    wait_for_history_runs(second_goal, 3, second_session)

                    terminal.send('scratch-draft')
                    terminal.send('\x1b[A')
                    terminal.send('\x1b[A')
                    terminal.send('\x1b[B')
                    terminal.send('\x1b[D' * len(second_goal))
                    terminal.send('\x1b[B')
                    terminal.send('\r')
                    wait_for_history_runs('scratch-draft', 1, second_session)
                    profile['checks'].append('plain Up/Down browse older/newer history at both draft endpoints; endpoint navigation preserves and restores drafts')

                    terminal.send(f'/resume {first_session}\r')
                    terminal.read(1)
                    terminal.send('\x1b[A')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        composer = '\n'.join(terminal.screen.display[-8:])
                        visible = ''.join(composer.split())
                        assert ''.join(f'/resume {first_session}'.split()) in visible, 'Up did not recall the slash command used to resume the session'
                    profile['checks'].append('Up recalls executed slash commands after /new and /resume; saved prompt history remains session-scoped')
                    terminal.send('\x03')
                    terminal.read(0.2)

                    bash_command = 'printf USER_COMMAND_VERIFIED'
                    terminal.send(f'!{bash_command}\r')
                    wait_for_bash_command(first_session, bash_command)
                    terminal.send('\x1b[A')
                    terminal.read(0.2)
                    if terminal.screen is not None:
                        composer = '\n'.join(terminal.screen.display[-8:])
                        assert 'printf USER_COMMAND_VERIFIED' in composer, 'History did not recall the user-entered Bash command into the composer'
                    profile['checks'].append('user-entered Bash commands are recalled in the composer')
                    terminal.send('\x03')
                    terminal.read(0.2)
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.attachments_only:
                    image = root / 'dropped shot.png'
                    image.write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='))
                    paste = lambda text: terminal.send('\x1b[200~' + text + '\x1b[201~')
                    visible = lambda: '\n'.join(terminal.screen.display) if terminal.screen is not None else terminal.data.decode(errors='ignore')
                    start = len(terminal.data)
                    paste(str(image).replace(' ', '\\ '))
                    terminal.wait('[Image #1]', start, timeout=10)
                    terminal.read(0.3)
                    assert b'38;2;94;161;255' in terminal.data[start:], 'The image label was not drawn in the attachment colour'
                    profile['checks'].append('a dropped image path becomes a blue [Image #1] label')
                    lines = '\r'.join(f'PASTED_LINE_{number}' for number in range(5))
                    terminal.send('describe ')
                    start = len(terminal.data)
                    paste(lines)
                    terminal.wait('[Pasted text #2 +5 lines]', start, timeout=10)
                    terminal.read(0.3)
                    assert 'PASTED_LINE_' not in visible(), 'A large paste was drawn in the composer instead of collapsing'
                    terminal.send('\x1b\x7f')
                    terminal.read(0.4)
                    assert '[Pasted' not in visible() and '+5 lines' not in visible(), 'Alt+Backspace left part of the pasted-text label'
                    assert '[Image #1]' in visible(), 'Word delete removed more than the pasted-text label'
                    start = len(terminal.data)
                    paste(lines)
                    terminal.wait('[Pasted text #3 +5 lines]', start, timeout=10)
                    terminal.send('\x7f')
                    terminal.read(0.4)
                    assert '[Pasted' not in visible() and 'lines]' not in visible(), 'Backspace did not remove the whole pasted-text label'
                    profile['checks'].append('large pastes collapse to labels; Backspace and Alt+Backspace remove a whole label')
                    start = len(terminal.data)
                    paste(lines)
                    terminal.wait('[Pasted text #4 +5 lines]', start, timeout=10)
                    terminal.send(' verify-attachments')
                    terminal.snapshot('attachments-composer')
                    sent = len(LocalProvider.requests)
                    terminal.send('\r')
                    terminal.wait('completed.', start, timeout=30)
                    request = next(item for item in LocalProvider.requests[sent:] if 'verify-attachments' in item['user'])
                    assert request['images'] == 1, f'The model did not receive the image: {request!r}'
                    assert 'PASTED_LINE_4' in request['user'] and '[Pasted text' not in request['user'], 'The pasted text was not expanded for the model'
                    assert '[Image #1]' in request['user'], 'The image label did not reach the model'
                    profile['checks'].append('the model receives the image as content and the pasted text expanded')
                    terminal.snapshot('attachments-sent')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.composer_only:
                    bubble_start = len(terminal.data)
                    terminal.send(f'/resume {slash_session}')
                    terminal.send('\r')
                    terminal.wait('BUBBLE_ARGUMENT', bubble_start, timeout=20)
                    terminal.read(0.2)
                    terminal.snapshot('slash-command-bubble')
                    assert_command_highlighting(terminal, '/plan', 'BUBBLE_ARGUMENT', True, 'user bubble')
                    if terminal.screen is None:
                        assert has_truecolor_foreground(bytes(terminal.data[bubble_start:]), '#b3b9f4'), 'User bubble command accent was not emitted'

                    composer_start = len(terminal.data)
                    terminal.send('/plan COMPOSER_ARGUMENT')
                    terminal.read(0.2)
                    terminal.snapshot('slash-command-composer')
                    assert_command_highlighting(terminal, '/plan', 'COMPOSER_ARGUMENT', True, 'composer')
                    assert has_truecolor_foreground(bytes(terminal.data[composer_start:]), '#b3b9f4'), 'Composer command accent was not emitted'
                    terminal.send('\x15')
                    terminal.read(0.1)

                    skill_start = len(terminal.data)
                    terminal.send('$browser-active SKILL_ARGUMENT')
                    terminal.read(0.2)
                    terminal.snapshot('skill-invocation-composer')
                    assert_command_highlighting(terminal, '$browser-active', 'SKILL_ARGUMENT', True, 'enabled skill composer token')
                    assert has_truecolor_foreground(bytes(terminal.data[skill_start:]), '#b3b9f4'), 'Enabled skill token did not use the composer accent'
                    terminal.send('\x15')
                    terminal.read(0.1)

                    mid_skill_start = len(terminal.data)
                    terminal.send('review $browser-active SKILL_ARGUMENT')
                    terminal.read(0.2)
                    terminal.snapshot('skill-invocation-mid-text')
                    assert_command_highlighting(terminal, '$browser-active', 'SKILL_ARGUMENT', True, 'mid-text enabled skill token')
                    assert has_truecolor_foreground(bytes(terminal.data[mid_skill_start:]), '#b3b9f4'), 'A mid-text skill token did not use the composer accent'
                    terminal.send('\x15')
                    terminal.read(0.1)

                    unknown_skill_start = len(terminal.data)
                    terminal.send('$not-a-skill UNKNOWN_SKILL_ARGUMENT')
                    terminal.read(0.2)
                    assert_command_highlighting(terminal, '$not-a-skill', 'UNKNOWN_SKILL_ARGUMENT', False, 'unknown skill composer token')
                    assert not has_truecolor_foreground(bytes(terminal.data[unknown_skill_start:]), '#b3b9f4'), 'Unknown skill token used the composer accent'
                    terminal.send('\x15')
                    terminal.read(0.1)

                    unknown_start = len(terminal.data)
                    terminal.send('/not-a-command UNKNOWN_ARGUMENT')
                    terminal.read(0.2)
                    assert_command_highlighting(terminal, '/not-a-command', 'UNKNOWN_ARGUMENT', False, 'unknown composer token')
                    assert not has_truecolor_foreground(bytes(terminal.data[unknown_start:]), '#b3b9f4'), 'Unknown composer token used the command accent'
                    terminal.send('\x15')
                    terminal.read(0.1)
                    profile['checks'].append('recognized slash and enabled-skill tokens use the accent; user bubbles keep slash styling; unknown tokens and arguments stay normal')

                    terminal.send('keep-first')
                    terminal.send('\x1b[13;2u')
                    terminal.send('remove-prefix KEEP-SUFFIX')
                    terminal.send('\x1b[D' * len('KEEP-SUFFIX'))
                    terminal.send('\x1b[127;9u')
                    terminal.read(0.2)
                    if terminal.screen is None:
                        raise AssertionError('Cmd+Backspace verification requires pyte')
                    display = '\n'.join(terminal.screen.display)
                    assert 'keep-first' in display and 'KEEP-SUFFIX' in display and 'remove-prefix' not in display, f'Cmd+Backspace did not delete to the current line start: {display!r}'
                    terminal.send('\x03')
                    terminal.read(0.1)
                    profile['checks'].append('Cmd+Backspace deletes to the line start while preserving the other line and suffix')

                    terminal.send('explicit-first')
                    terminal.send('\x1b[13;2u')
                    terminal.send('explicit-second')
                    terminal.send(' ' + 'wrap-token ' * 18)
                    terminal.read(0.2)
                    terminal.snapshot('composer-multiline')
                    assert_prompt_gutter(terminal, '❯', 'explicit-first', 'explicit-second', 'wrap-token', 'normal composer')
                    start = len(terminal.data)
                    terminal.send('\r')
                    terminal.wait('LOCAL_FINAL', start)
                    terminal.read(0.3)
                    terminal.send('!')
                    terminal.send('bash-first')
                    terminal.send('\x1b[13;2u')
                    terminal.send('bash-second')
                    terminal.send(' ' + 'bash-wrap ' * 18)
                    terminal.read(0.2)
                    terminal.snapshot('composer-bash-multiline')
                    assert_prompt_gutter(terminal, '!', 'bash-first', 'bash-second', 'bash-wrap', 'Bash composer')
                    profile['checks'].append('normal and Bash markers appear only on the first row across explicit newlines and soft wraps')
                    terminal.send('\x03')
                    terminal.read(0.2)
                    terminal.send('\x1b[Z')
                    terminal.read(0.2)
                    terminal.snapshot('composer-plan-mode')
                    if terminal.screen is not None:
                        display = '\n'.join(terminal.screen.display)
                        assert 'plan ❯' in display and 'Describe a plan…' in display, f'Plan mode did not replace the normal composer: {terminal.screen.display!r}'
                    terminal.send('plan-draft')
                    terminal.read(0.2)
                    terminal.snapshot('composer-plan-draft')
                    if terminal.screen is not None:
                        display = '\n'.join(terminal.screen.display)
                        assert 'plan ❯ plan-draft' in display, f'Plan mode did not keep its marker with a draft, or it inserted text: {terminal.screen.display!r}'
                    terminal.send('\x15')
                    terminal.read(0.1)
                    terminal.send('!')
                    terminal.read(0.2)
                    terminal.snapshot('composer-bash-from-plan')
                    if terminal.screen is not None:
                        display = '\n'.join(terminal.screen.display)
                        assert 'Run a shell command…' in display and 'plan ❯' not in display, f'Bash mode did not replace plan mode: {terminal.screen.display!r}'
                    terminal.send('cmd')
                    terminal.read(0.1)
                    terminal.send('\x1b[Z')
                    terminal.read(0.2)
                    terminal.snapshot('composer-plan-from-bash')
                    if terminal.screen is not None:
                        display = '\n'.join(terminal.screen.display)
                        assert 'plan ❯ cmd' in display and 'Run a shell command…' not in display, f'Shift+Tab did not switch Bash to plan while preserving the draft: {terminal.screen.display!r}'
                    terminal.send('\x15')
                    terminal.read(0.1)
                    terminal.send('/plan off\r')
                    terminal.read(0.4)
                    terminal.snapshot('composer-plan-off')
                    if terminal.screen is not None:
                        display = '\n'.join(terminal.screen.display)
                        assert 'plan ❯' not in display and 'Run a shell command…' not in display, f'/plan off did not leave plan mode: {terminal.screen.display!r}'
                    profile['checks'].append('plan, Bash and normal composer modes are exclusive; plan mode marks itself in the gutter without inserting text; Shift+Tab preserves the draft and /plan off leaves the mode')
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                if args.click_focus_only:
                    click_x = max(1, width // 2)
                    click_y = max(2, height // 3)
                    start = len(terminal.data)
                    terminal.click(click_x, click_y)
                    terminal.send('verify-click-home')
                    terminal.wait('verify-click-home', start)
                    terminal.send('\r')
                    assert wait_for_goal(terminal, root, 'verify-click-home').get('status') == 'completed', 'Clicking the empty chat did not send through the composer'
                    terminal.read(0.4)
                    start = len(terminal.data)
                    terminal.click(min(6, width - 1), min(5, height - 1))
                    terminal.send('verify-click-transcript')
                    terminal.wait('verify-click-transcript', start)
                    terminal.send('\x15')
                    start = len(terminal.data)
                    terminal.click(click_x, click_y)
                    terminal.send('verify-click-transcript-empty')
                    terminal.wait('verify-click-transcript-empty', start)
                    terminal.send('\x15')
                    profile['checks'].extend([
                        'clicking the empty chat focuses the composer',
                        'clicking transcript text focuses the composer',
                        'clicking empty transcript space focuses the composer'
                    ])
                    terminal.send('/quit')
                    terminal.send('\r')
                    continue
                click_x = max(1, width // 2)
                click_y = max(2, height // 3)
                start = len(terminal.data)
                terminal.click(click_x, click_y)
                terminal.send('verify-click-home')
                terminal.wait('verify-click-home', start)
                terminal.send('\r')
                assert wait_for_goal(terminal, root, 'verify-click-home').get('status') == 'completed', 'Clicking the empty chat did not send through the composer'
                profile['checks'].append('clicking the empty chat focuses the composer')
                start = len(terminal.data)
                terminal.click(min(6, width - 1), min(5, height - 1))
                terminal.send('verify-click-transcript')
                terminal.wait('verify-click-transcript', start)
                terminal.send('\x15')
                profile['checks'].append('clicking the transcript focuses the composer')
                start = len(terminal.data)
                terminal.send('/settings')
                terminal.send('\r')
                terminal.wait('Appearance', start)
                if terminal.screen is not None:
                    assert 'Appearance' in terminal.screen.display[1], f'/settings did not fill the screen: {terminal.screen.display!r}'
                    assert 'Esc close' in terminal.screen.display[-1], f'/settings full-screen footer was not visible: {terminal.screen.display!r}'
                terminal.send('\t\t')
                terminal.snapshot('settings-interaction')
                terminal.send('Keyboard')
                terminal.wait('Keyboard controls', start)
                terminal.snapshot('settings-keyboard')
                clear_start = len(terminal.data)
                terminal.send('\x1b')
                terminal.wait('Skill commands', clear_start)
                verify_compaction_settings(terminal, root, profile, open_settings=False, tabs_to_context=1)
                profile['checks'].append('actual settings tabs, section focus, keyboard search/control and Escape return')
                start = len(terminal.data)
                terminal.send('/acc')
                terminal.send('\t')
                terminal.snapshot('completion')
                terminal.send('\r')
                terminal.type_text('Second')
                terminal.snapshot('accounts')
                terminal.send('\x1b')
                terminal.send('\t')
                terminal.send('\x1b[C')
                terminal.wait('New pool', start)
                terminal.snapshot('accounts-pools')
                terminal.send('\x1b')
                terminal.read(0.2)
                start = len(terminal.data)
                terminal.send('/permissions\r')
                terminal.wait('Full Permission', start)
                terminal.snapshot('permissions')
                terminal.send('\t')
                terminal.wait('Tools', start)
                terminal.snapshot('permissions-tools')
                terminal.send('\x1b')
                terminal.read(0.2)
                start = len(terminal.data)
                terminal.send('/skills\r')
                terminal.wait('Verifier skill', start)
                terminal.snapshot('components-skills')
                terminal.send('testing')
                terminal.read(0.2)
                terminal.snapshot('components-library-search')
                terminal.send('\x1b')
                terminal.send('\x1b')
                terminal.read(0.2)
                profile['checks'].append('command autocomplete, Accounts and Permissions pages, and Skills browser')
                if os.name == 'posix':
                    terminal.send('\x1a')
                    terminal.read(0.4)
                    assert termios.tcgetattr(terminal.slave) == terminal.before, 'Suspend did not restore terminal attributes'
                    os.killpg(terminal.process.pid, signal.SIGCONT)
                    terminal.read(0.5)
                    assert termios.tcgetattr(terminal.slave) != terminal.before, 'Resume did not restore interactive raw mode'
                    start = len(terminal.data)
                    terminal.send('/accounts\r')
                    terminal.wait('Verifier First', start)
                    terminal.send('\x1b')
                    terminal.read(0.2)
                    profile['checks'].append('suspend/resume restores cooked/raw terminal modes and page command input')
                start = len(terminal.data)
                terminal.send('verify-flow Unicode 知識 🧠\r')
                terminal.wait('LOCAL_STAGE_0', start)
                approval_count = 0
                deadline = time.monotonic() + 45
                cursor = start
                while time.monotonic() < deadline:
                    terminal.read(0.1)
                    recent = '\n'.join(terminal.screen.display) if terminal.screen is not None else normalized(terminal.data[cursor:])
                    flow_runs = [item for item in records(root) if item.get('goal') == 'verify-flow Unicode 知識 🧠']
                    if flow_runs and flow_runs[-1].get('status') == 'completed':
                        break
                    if any(label in recent for label in ('Allow ', 'Approve ')) and '?' in recent:
                        terminal.snapshot(f'approval-{approval_count}')
                        terminal.send('\r')
                        approval_count += 1
                        cursor = len(terminal.data)
                flow_record = wait_for_goal(terminal, root, 'verify-flow Unicode 知識 🧠')
                terminal.read(0.5)
                assert approval_count >= 1, 'No one-shot workspace-escape approval dialog was exercised'
                approved_write = root.parent / f'approved-write-{root.name}.txt'
                assert approved_write.read_text() == 'LOCAL_BASH_EXECUTED\n', 'Approved shell escape did not write its marker outside the workspace'
                terminal.snapshot('completed-transcript')
                start = len(terminal.data)
                terminal.click(max(1, width - 2), click_y)
                terminal.send('verify-click-transcript-empty')
                terminal.wait('verify-click-transcript-empty', start)
                terminal.send('\x15')
                profile['checks'].append('clicking empty transcript space focuses the composer')
                terminal.send('\x0f')
                terminal.snapshot('expanded-tools')
                terminal.resize(80 if width != 80 else 120, 30)
                terminal.send('\x1b[5~')
                terminal.snapshot('resized-scrollback')
                terminal.send('\x1b[6~')
                profile['checks'].append('Unicode, real streaming/thinking/read/bash/approval, expansion, resizing and scrolling')
                current = records(root)
                completed = [record for record in current if record.get('status') == 'completed' and 'verify-flow' in str(record.get('goal'))]
                assert completed, f'No completed real run record: {[(record.get("goal"), record.get("status")) for record in current]}'
                record = completed[-1]
                assert 'Unicode 知識 🧠' in str(record.get('goal')), 'Unicode input did not survive the real composer'
                events = record['_events']
                event_types = [event['type'] for event in events]
                for required in ['approval.requested', 'approval.resolved', 'tool.completed', 'usage.updated', 'completed']:
                    assert required in event_types, f'Missing persisted {required}: {event_types}'
                names = {event['payload'].get('name') for event in events if event['type'] == 'tool.completed' and event['payload'].get('ok')}
                assert {'read', 'bash'} <= names, f'Real tools did not all succeed: {names}'
                flow_requests = [item for item in LocalProvider.requests if 'verify-flow' in item.get('user', '')]
                assert flow_requests and 'ask_user' not in flow_requests[-1]['tools'] and 'ask_user_question' not in flow_requests[-1]['tools'], 'Normal mode exposed a question tool'
                native = native_history(root, record.get('nativeSessionId'))
                assert native, 'Run did not retain its real native history'
                native_text = native.read_text()
                assert 'LOCAL_FILE_CONTENT' in native_text and 'LOCAL_BASH_EXECUTED' in native_text, 'Native history lacks real tool outputs'
                start = len(terminal.data)
                terminal.send('/effort high\r')
                terminal.read(0.4)
                terminal.snapshot('effort-high')
                assert_status_effort(terminal, 'high')
                start = len(terminal.data)
                terminal.send('\x1b[Z')
                terminal.read(0.3)
                assert_status_effort(terminal, 'high')
                terminal.send('verify-plan Unicode 知識\r')
                terminal.allow_question(start)
                terminal.wait('Something else…', start)
                terminal.send('\r')
                terminal.send('\r')
                terminal.wait('Plan ready', start)
                terminal.read(0.5)
                terminal.snapshot('plan-choice')
                plan_view = normalized(terminal.data[start:])
                assert 'LOCAL_PLAN' in plan_view and 'Plan ready for review' in plan_view, 'Plan reply did not offer review'

                def open_review(start):
                    terminal.send('\r')
                    terminal.wait('Verified plan', len(terminal.data), timeout=15)
                    terminal.send('\r')
                    terminal.wait('Review plan text', start)
                    terminal.send('\r')
                    terminal.wait('1. Read', start)
                    terminal.send('\x1b')
                    terminal.wait('Implement this revision', start)

                open_review(start)
                terminal.send('\r')
                # Show the edit notice even if earlier resize/scroll checks left the transcript away from latest.
                terminal.send('\x1b[1;5F')
                terminal.wait('Describe what to change', start)
                terminal.read(0.3)
                start = len(terminal.data)
                terminal.send('verify-plan revise\r')
                terminal.wait('Plan ready', start)
                terminal.read(0.5)
                terminal.snapshot('plan-revised')
                start = len(terminal.data)
                open_review(start)
                terminal.send('\x1b[B')
                terminal.send('\r')
                terminal.wait('LOCAL_IMPLEMENTED', start)
                terminal.read(0.5)
                terminal.snapshot('plan-implemented')
                assert 'Implement the reviewed plan.' in normalized(terminal.data[start:]), 'Implement did not send the plan prompt'
                assert_status_effort(terminal, 'high')
                plan_runs = [record for record in records(root) if 'verify-plan' in str(record.get('goal'))]
                assert len(plan_runs) >= 2 and all(record.get('status') == 'completed' for record in plan_runs[-2:]), f'Plan runs were not recorded as completed: {[(record.get("goal"), record.get("status")) for record in plan_runs]}'
                plan_requests = [item for item in LocalProvider.requests if 'verify-plan' in item.get('user', '')]
                implement_requests = [item for item in LocalProvider.requests if 'Implement the reviewed plan' in item.get('user', '')]
                assert plan_requests and implement_requests, 'Provider did not see the plan and implement prompts'
                plan_tools = set(plan_requests[0]['tools'])
                assert {'ask_user', 'bash'} <= plan_tools and not ({'write', 'edit'} & plan_tools), 'Plan mode did not expose questions and read-only Bash while withholding native writes'
                assert 'ask_user' not in implement_requests[-1]['tools'] and 'bash' in implement_requests[-1]['tools'], 'Implement did not restore normal tools'
                plan_question_events = [event for record in plan_runs for event in record['_events'] if event['type'] == 'question.answered']
                assert plan_question_events, 'The plan-only question was not recorded'
                profile['checks'].append('plan mode: question tool, plan card and review, Request revision stays in Plan Mode, Implement restores normal tools and keeps the selected effort')
                start = len(terminal.data)
                terminal.send('/verify-plugin\r')
                if CLIENT_TERMINAL:
                    # A client terminal's plugins run in the harness, with the host's interface: no theme or
                    # custom overlay (INV-TUI-8). The plugin's own refusal reaches the window.
                    terminal.wait('Built-in light theme is unavailable', start)
                    terminal.snapshot('plugin-client')
                    profile['checks'].append('client terminal: a trusted plugin runs in the harness and its refusal of a custom overlay is shown')
                else:
                    terminal.wait('PLUGIN_CUSTOM_UI', start)
                    terminal.snapshot('plugin-light')
                    terminal.send('\r')
                    terminal.wait('PLUGIN_CUSTOM_DONE: accepted', start)
                    profile['checks'].append('trusted plugin custom overlay, widget, status and disposal')
                terminal.send('\x1b[Z')
                terminal.read(0.2)
                start = len(terminal.data)
                terminal.send('verify-batch\r')
                terminal.allow_question(start)
                terminal.wait('Something else…', start)
                next_question_start = len(terminal.data)
                terminal.send('\r')
                terminal.send('\t')
                terminal.send('\t')
                terminal.send('\r')
                terminal.wait('LOCAL_BATCH_REASON', next_question_start)
                terminal.snapshot('question-batch')
                if terminal.screen is not None:
                    terminal.click_text('Something else…')
                    terminal.send('PTY grouped reason')
                    terminal.read(0.2)
                    assert 'PTY grouped reason' in '\n'.join(terminal.screen.display), 'Question answer typing did not reach its editor'
                    terminal.send('\r')
                else:
                    terminal.send('\tPTY grouped reason\r')
                terminal.wait('LOCAL_FINAL', start)
                batch_record = wait_for_goal(terminal, root, 'verify-batch')
                terminal.read(0.4)
                batch_answers = [event['payload'] for event in batch_record['_events'] if event['type'] == 'question.answered']
                assert len(batch_answers) == 2 and batch_answers[0]['batchId'] == batch_answers[1]['batchId'], 'Grouped answers lost their actual batch identity'
                assert batch_answers[0]['selected'] == ['Batch A'] and batch_answers[1]['text'] == 'PTY grouped reason', 'Grouped answers were not persisted exactly'
                profile['checks'].append('grouped question progress and atomic choice/text answers through real registry')
                terminal.send('\x1b[Z')
                terminal.read(0.2)
                for scenario, decision in [('verify-deny', '\x1b[B\r'), ('verify-approval-cancel', '\x1b')]:
                    start = len(terminal.data)
                    terminal.send(scenario + '\r')
                    terminal.wait_any(['Approve workspace-write?', 'Approve WorkspaceWrite?'], start)
                    terminal.send(decision)
                    terminal.wait('LOCAL_FINAL', start)
                    terminal.read(0.4)
                    denied = next(item for item in records(root) if item.get('goal') == scenario)
                    assert any(event['type'] == 'approval.resolved' and event['payload'].get('decision') == 'denied' for event in denied['_events']), 'Denial was not persisted'
                    decision_name = 'denied' if scenario == 'verify-deny' else 'cancelled'
                    denied_marker = root.parent / f'{decision_name}-write-{root.name}.txt'
                    assert not denied_marker.exists(), 'A denied or cancelled tool executed'
                profile['checks'].append('approval deny and Escape cancellation prevent actual tool execution')
                terminal.send('\x1b[Z')
                terminal.read(0.2)
                start = len(terminal.data)
                terminal.send('verify-question-cancel\r')
                terminal.allow_question(start)
                terminal.wait('Cancel check', start)
                terminal.wait('LOCAL_CANCEL_QUESTION', start)
                terminal.send('\x1b')
                terminal.read(1)
                cancelled = [item for item in records(root) if item.get('goal') == 'verify-question-cancel']
                assert cancelled and cancelled[-1]['status'] == 'interrupted', 'Question cancellation did not interrupt the real run'
                profile['checks'].append('question Escape cancellation settles pending tools and interrupts run')
                terminal.send('\x1b[Z')
                terminal.read(0.2)
                terminal.send('/new\r')
                terminal.read(0.8)
                terminal.send(f'/resume {native}\r')
                terminal.read(1)
                terminal.snapshot('resumed')
                terminal.send('/name PTY verified 知識\r')
                terminal.read(0.4)
                profile['checks'].append('new session, explicit scoped resume and session naming')
                start = len(terminal.data)
                terminal.send('verify-cancel\r')
                terminal.wait('CANCEL_STREAM_', start)
                terminal.send('\x1b')
                terminal.read(1)
                terminal.snapshot('cancelled')
                assert any(record.get('status') == 'interrupted' and 'verify-cancel' in str(record.get('goal')) for record in records(root)), 'Cancellation was not persisted as interrupted'
                profile['checks'].append('actual Escape stream cancellation and interrupted run record')
                start = len(terminal.data)
                terminal.send('verify-stop\r')
                terminal.wait('CANCEL_STREAM_', start)
                terminal.send('/stop\r')
                # The record is written behind /stop's return; a loaded machine needs longer than a fixed read.
                stop_deadline = time.monotonic() + 8
                while time.monotonic() < stop_deadline:
                    terminal.read(0.1)
                    stopped = [record for record in records(root) if 'verify-stop' in str(record.get('goal'))]
                    if stopped and stopped[-1].get('status') == 'interrupted':
                        break
                terminal.snapshot('stopped-command')
                assert stopped and stopped[-1]['status'] == 'interrupted', 'The /stop command did not interrupt and persist the active run'
                profile['checks'].append('/stop interrupts the live stream and records an interrupted run')
                start = len(terminal.data)
                terminal.send('/accounts\r')
                terminal.wait('Accounts', start)
                terminal.type_text('Second')
                terminal.send('\r')
                terminal.wait('Use for this session', start)
                terminal.send('\r')
                terminal.wait("terminal's Pi process", start)
                terminal.send('\r')
                marker = 'Switching this session to account Verifier Second.'
                terminal.wait(marker, start, timeout=40)
                restarted = terminal.data.index(marker.encode(), start) + len(marker.encode())
                terminal.wait('Reply…', restarted, timeout=40)
                terminal.read(0.5)
                terminal.snapshot('account-switched')
                start = len(terminal.data)
                terminal.send('verify-after-switch\r')
                terminal.wait('LOCAL_FINAL', start)
                terminal.read(0.6)
                switched = [item for item in records(root) if 'verify-after-switch' in str(item.get('goal'))]
                assert switched and switched[-1].get('status') == 'completed', 'Switched account did not complete a real run'
                assert switched[-1].get('accountId') != record.get('accountId'), 'Account switch did not change the pinned account'
                profile['checks'].append('explicit account switching, process restart and real run on newly pinned account')
                profile['persistedRunCount'] = len(records(root))
            except Exception as error:
                profile['error'] = str(error)
                terminal.snapshot('failure')
                raise
            finally:
                profile.update(terminal.close())
                assert profile['exitCode'] == 0 or 'error' in profile, f'Frontend exited {profile["exitCode"]}'
                assert profile['termiosRestored'] or 'error' in profile, 'Frontend did not restore terminal attributes'
                assert (profile['bracketedPasteDisabled'] and profile['cursorShown']) or 'error' in profile, 'Frontend did not restore paste/cursor modes'
            fatal_output = root / 'fatal'
            fatal_output.mkdir()
            fatal = Terminal(['node', str(cli), '--state', str(root / 'state'), '--data', str(root / 'data')], root, width, height, fatal_output)
            try:
                fatal.wait('Verifier First', timeout=50)
                fatal.send('/verify-plugin-fatal\r')
                fatal.wait('PLUGIN_FATAL_FIXTURE')
            finally:
                cleanup = fatal.close()
            assert cleanup['exitCode'] == 1 and cleanup['termiosRestored'] and cleanup['bracketedPasteDisabled'] and cleanup['cursorShown'], f'Fatal cleanup failed: {cleanup}'
            profile['fatalCleanup'] = {key: value for key, value in cleanup.items() if key != 'snapshots'}
            profile['checks'].append('fatal asynchronous plugin failure exits 1 and restores terminal modes')
            startup_fixture = extensions / 'startup-failure.js'
            startup_fixture.write_text("throw new Error('STARTUP_FAILURE_FIXTURE'); export default function() {}")
            startup_output = root / 'startup-failure'
            startup_output.mkdir()
            startup = Terminal(['node', str(cli), '--state', str(root / 'state'), '--data', str(root / 'data')], root, width, height, startup_output)
            try:
                startup.wait('STARTUP_FAILURE_FIXTURE', timeout=50)
            finally:
                try:
                    startup_cleanup = startup.close()
                finally:
                    startup_fixture.unlink()
            assert startup_cleanup['exitCode'] == 1 and startup_cleanup['termiosRestored'] and startup_cleanup['bracketedPasteDisabled'] and startup_cleanup['cursorShown'], f'Startup cleanup failed: {startup_cleanup}'
            profile['startupCleanup'] = {key: value for key, value in startup_cleanup.items() if key != 'snapshots'}
            profile['checks'].append('plugin startup failure exits 1 and restores terminal modes')
            print(f'PASS {dimensions}: {len(profile["checks"])} interaction groups; tty restored', flush=True)
        report['passed'] = True
    except Exception as error:
        report['passed'] = False
        report['error'] = str(error)
        print(f'FAIL: {error}', flush=True)
    finally:
        server.shutdown()
        report['requests'] = LocalProvider.requests
        (output / 'report.json').write_text(json.dumps(report, indent=2, ensure_ascii=False))
        if args.save_evidence:
            save_evidence(report, output, args.save_evidence.resolve())
    return 0 if report.get('passed') else 1


if __name__ == '__main__':
    raise SystemExit(main())
