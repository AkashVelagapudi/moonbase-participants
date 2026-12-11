"""Host Moonbase Coding Judge on Ubuntu x86-64."""
import argparse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address
import json
from math import comb, isqrt
from isolation import PRLIMIT, SANDBOX_HELP, sandbox_command
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
from threading import BoundedSemaphore, Lock
from time import monotonic
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent
TOOLS = Path(os.environ.get("MOONBASE_TOOLCHAINS", ROOT / "toolchains")).resolve()
PYTHON = TOOLS / "python" / "bin" / "python3"
ZIG = TOOLS / "zig" / "zig"
JAVA = TOOLS / "java" / "bin"
NODE = TOOLS / "node" / "bin" / "node"
CACHE = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "offline-judge" / "zig"
MAX_CASES = 8


def prime_case(first, last):
    primes = [number for number in range(max(2, first), last + 1)
              if all(number % factor for factor in range(2, isqrt(number) + 1))]
    twins = [(left, right) for left, right in zip(primes, primes[1:]) if right - left == 2]
    numbers = " ".join(map(str, primes)) or "None"
    pairs = " ".join(f"({left},{right})" for left, right in twins) or "None"
    largest, smallest = (primes[-1], primes[0]) if primes else ("N/A", "N/A")
    output = (
        f"Prime Numbers:\n{numbers}\n\n"
        f"Total Primes      : {len(primes)}\n"
        f"Sum of Primes     : {sum(primes)}\n"
        f"Largest Prime     : {largest}\n"
        f"Smallest Prime    : {smallest}\n\n"
        f"Twin Prime Pairs:\n{pairs}\n\n"
        f"Total Twin Pairs  : {len(twins)}\n"
    )
    return f"{first} {last}\n", output


def pascal_case(rows):
    lines = []
    for index in range(rows):
        values = [str(comb(index, column)) for column in range(index + 1)]
        gap = " " * max(1, 4 * (rows - index - 1) - 1)
        lines.append(" ".join(values) + gap + " ".join(reversed(values)))
    return f"{rows}\n", "\n".join(lines) + "\n"


PROBLEMS = {
    "A": {
        "name": "Problem A",
        "sample": prime_case(10, 50),
        "inputHelp": "Enter the lower and upper bounds of an inclusive range, such as 10 50.",
        "placeholder": "10 50",
        "hint": "Twin primes are pairs of prime numbers whose difference is exactly 2. Use None for an empty list and N/A for a missing largest or smallest prime.",
        "tests": [prime_case(first, last) for first, last in
                  [(1, 5), (13, 19), (20, 30), (-8, 1), (47, 47), (2, 7),
                   (14, 16), (97, 113), (100000, 100100)]],
    },
    "B": {
        "name": "Problem B",
        "sample": pascal_case(5),
        "inputHelp": "Enter the number of rows as one positive whole number.",
        "placeholder": "5",
        "hint": "Generate Pascal's Triangle first. Then mirror each row horizontally and place both copies side by side, maintaining equal spacing. For r rows below the current row, leave 4 × r − 1 spaces between the copies, with at least one space.",
        "tests": [pascal_case(rows) for rows in (1, 2, 3, 4, 7, 6, 9, 12, 15)],
    },
}
LANGUAGES = {
    "python": ("Python 3", "main.py", (), (PYTHON, "-I", "-B", "main.py")),
    "c": ("C", "main.c", (ZIG, "cc", "-target", "x86_64-linux-musl",
                         "-std=c17", "-O2", "main.c", "-o", "program"), ("./program",)),
    "cpp": ("C++", "main.cpp", (ZIG, "c++", "-target", "x86_64-linux-musl",
                              "-std=c++17", "-O2", "main.cpp", "-o", "program"), ("./program",)),
    "java": ("Java", "Main.java", (JAVA / "java", "-XX:-UsePerfData", "-XX:ActiveProcessorCount=2", "-Xms16m", "-Xmx256m", "-m", "jdk.compiler/com.sun.tools.javac.Main",
              "-encoding", "UTF-8", "Main.java"),
             (JAVA / "java", "-XX:-UsePerfData", "-XX:ActiveProcessorCount=2", "-Xms16m", "-Xmx256m", "-cp", ".", "Main")),
    "javascript": ("JavaScript", "main.js", (), (NODE, "main.js")),
}
ASSETS = {"/": ("index.html", "text/html"), "/style.css": ("style.css", "text/css"),
          "/app.js": ("app.js", "text/javascript"),
          "/moonbase.png": ("moonbase.png", "image/png")}
OUTPUT_LIMIT = 128 * 1024
INTEGER_LIST = re.compile(r"[+-]?[0-9]+(?:(?:\s*[,;]\s*|\s+)[+-]?[0-9]+)*")
PRIME_OUTPUT_TOKEN = re.compile(r"[^\s:(),]+|[:(),]")
BRACKETS = {"[": "]", "(": ")"}
TOOLCHAIN_HELP = "Extract the full OfflineJudge ZIP and run bash start.sh in its OfflineJudge-Moonbase-v10 folder."


def normalize_input(problem, raw):
    value = raw.strip().replace("−", "-")
    if not value:
        raise ValueError("Enter at least one whole number.")
    wrapped = value[0] in BRACKETS
    if wrapped:
        if not value.endswith(BRACKETS[value[0]]):
            raise ValueError("Close the list with " + BRACKETS[value[0]] + ".")
        value = value[1:-1].strip()
    if not INTEGER_LIST.fullmatch(value):
        raise ValueError("Enter whole numbers separated by spaces, commas, semicolons, or new lines.")

    numbers = []
    for token in re.findall(r"[+-]?[0-9]+", value):
        digits = token.lstrip("+-").lstrip("0") or "0"
        numbers.append("-" + digits if token.startswith("-") and digits != "0" else digits)

    if problem == "A":
        if len(numbers) != 2:
            raise ValueError("Enter two whole numbers for the range.")
        if int(numbers[0]) > int(numbers[1]):
            raise ValueError("Enter the lower bound first.")
        return " ".join(numbers) + "\n"

    if len(numbers) != 1 or numbers[0] == "0" or numbers[0].startswith("-"):
        raise ValueError("Enter one positive whole number for the row count.")
    return numbers[0] + "\n"


def reference_output(problem, stdin):
    numbers = list(map(int, stdin.split()))
    if problem == "A":
        first, last = numbers
        if max(abs(first), abs(last)) > 1_000_000_000 or last - first > 10_000:
            raise ValueError("Use bounds between −1,000,000,000 and 1,000,000,000, at most 10,000 apart.")
        output = prime_case(first, last)[1]
    else:
        if numbers[0] > 60:
            raise ValueError("Enter a row count between 1 and 60.")
        output = pascal_case(numbers[0])[1]
    if len(output.encode("utf-8")) >= OUTPUT_LIMIT:
        raise ValueError("This input produces too much output. Try a smaller input.")
    return output


def prepare_cases(problem, inputs):
    cases = []
    for raw in inputs:
        try:
            stdin = normalize_input(problem, raw)
            cases.append({"input": stdin, "expected": reference_output(problem, stdin)})
        except ValueError as error:
            cases.append({"verdict": "Invalid input", "error": str(error)})
    return cases


def missing_tools(language):
    _, _, compile_command, run_command = LANGUAGES[language]
    return [command[0].name for command in (compile_command, run_command)
            if command and isinstance(command[0], Path) and not os.access(command[0], os.X_OK)]


def execute(command, directory, stdin, timeout, sandboxed, compiling=False):
    # Output files cap memory use and preserve diagnostics after a timeout.
    limit = 128 * 1024 * 1024 if compiling else OUTPUT_LIMIT
    if sandboxed:
        command = sandbox_command(command, TOOLS, directory, compiling, limit)
    else:
        command = [PRLIMIT, "--core=0:0", f"--fsize={limit}:{limit}", "--", *command]

    with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        with subprocess.Popen(
            command, cwd=directory, stdin=subprocess.PIPE, stdout=stdout, stderr=stderr,
            start_new_session=True,
            env={"PATH": os.defpath, "LANG": "C.UTF-8", "HOME": directory, "TMPDIR": directory,
                 "ZIG_GLOBAL_CACHE_DIR": str(CACHE), "ZIG_LOCAL_CACHE_DIR": directory + "/zig-cache"},
        ) as process:
            timed_out = False
            try:
                process.communicate(stdin.encode("utf-8"), timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()

        stdout.seek(0)
        stderr.seek(0)
        output, errors = stdout.read(OUTPUT_LIMIT + 1), stderr.read(OUTPUT_LIMIT + 1)
        too_large = not compiling and max(len(output), len(errors)) >= OUTPUT_LIMIT
        verdict = "Completed"
        if timed_out:
            verdict = "Compilation timed out" if compiling else "Time limit exceeded"
        elif sandboxed and errors.startswith((b"bwrap:", b"prlimit:")):
            verdict = "Sandbox unavailable"
        elif too_large:
            verdict = "Output limit exceeded"
        elif process.returncode:
            verdict = "Compilation error" if compiling else "Runtime error"
        return {
            "verdict": verdict,
            "stdout": output[:OUTPUT_LIMIT].decode("utf-8", errors="replace"),
            "stderr": errors[:OUTPUT_LIMIT].decode("utf-8", errors="replace"),
        }


def output_matches(problem, actual, expected):
    prompt = "Enter rows:" if problem == "B" else "Enter range:"
    stripped = actual.lstrip()
    if stripped.startswith(prompt):
        actual = stripped[len(prompt):].lstrip()
    if problem == "B":
        return [row.rstrip() for row in actual.rstrip().splitlines()] == expected.splitlines()
    return PRIME_OUTPUT_TOKEN.findall(actual) == PRIME_OUTPUT_TOKEN.findall(expected)


def judge(payload, sandboxed):
    if not isinstance(payload, dict):
        raise ValueError("Expected a request object.")
    problem = payload.get("problem")
    mode = payload.get("mode")
    if not isinstance(problem, str) or problem not in PROBLEMS:
        raise ValueError("Unknown problem.")
    if mode not in ("reference", "run", "sample", "submit"):
        raise ValueError("Unknown action.")
    custom_cases = []
    if mode in ("reference", "run"):
        inputs = payload.get("inputs")
        if (not isinstance(inputs, list) or not 1 <= len(inputs) <= MAX_CASES
                or any(not isinstance(value, str) or len(value) > 10000 for value in inputs)):
            raise ValueError(f"Provide 1–{MAX_CASES} inputs of at most 10,000 characters each.")
        custom_cases = prepare_cases(problem, inputs)
        if mode == "reference":
            return {"verdict": "Reference complete", "results": [
                case if "error" in case else {"verdict": "Expected output", "stdout": case["expected"]}
                for case in custom_cases
            ]}

    language = payload.get("language")
    code = payload.get("code")
    if not isinstance(language, str) or language not in LANGUAGES:
        raise ValueError("Unknown language.")
    if not isinstance(code, str) or not code.strip():
        raise ValueError("Enter code in the editor first.")
    if len(code) > 60000:
        raise ValueError("Code exceeds the size limit.")
    missing = missing_tools(language)
    if missing:
        raise ValueError("Cannot run the bundled tool: " + ", ".join(missing) + ". " + TOOLCHAIN_HELP)

    sample = PROBLEMS[problem]["sample"]
    tests = [{"input": sample[0], "expected": sample[1]}]
    if mode == "run":
        tests.extend(custom_cases)
    elif mode == "submit":
        tests.extend({"input": stdin, "expected": expected} for stdin, expected in PROBLEMS[problem]["tests"])

    _, filename, compile_command, run_command = LANGUAGES[language]
    with tempfile.TemporaryDirectory(prefix="moonbase-job-") as directory:
        (Path(directory) / filename).write_text(code, encoding="utf-8")
        if compile_command:
            compilation = execute(compile_command, directory, "", 180, sandboxed, compiling=True)
            if compilation["verdict"] != "Completed":
                return {**compilation, "passed": 0, "total": len(tests)}

        results = []
        for case in tests:
            if "error" in case:
                results.append(case)
                continue
            result = execute(run_command, directory, case["input"], 3, sandboxed)
            if result["verdict"] == "Sandbox unavailable":
                return {"verdict": "Sandbox unavailable", "stderr": SANDBOX_HELP}
            if result["verdict"] == "Completed":
                matches = output_matches(problem, result["stdout"], case["expected"])
                result["verdict"] = "Passed" if matches else "Wrong answer"
            results.append(result)

    passed = sum(result["verdict"] == "Passed" for result in results)
    verdict = ("Accepted" if mode == "submit" else "Tests passed") if passed == len(tests) else "Tests not passed"
    if mode == "submit":
        # Return hidden verdicts only. Hidden input, stdout and stderr stay on the host.
        results = [{"verdict": result["verdict"]} for result in results]
    return {"verdict": verdict, "passed": passed, "total": len(tests), "results": results}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    @property
    def host(self):
        return f"{self.server.server_address[0]}:{self.server.server_port}"

    def respond(self, status, media_type, body):
        self.send_response(status)
        content_type = media_type if media_type.startswith("image/") else media_type + "; charset=utf-8"
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def json_response(self, status, body):
        self.respond(status, "application/json", json.dumps(body).encode("utf-8"))

    def do_GET(self):
        if self.headers.get("Host") != self.host:
            self.send_error(403)
            return
        path = urlsplit(self.path).path
        if path == "/api/config":
            self.json_response(200, {
                "maxCases": MAX_CASES,
                "monitorFocus": self.server.monitor_focus,
                "sandboxed": self.server.sandboxed,
                "toolchainHelp": TOOLCHAIN_HELP,
                "problems": [{field: item[field] for field in ("name", "sample", "hint", "inputHelp", "placeholder")}
                             | {"id": key}
                             for key, item in PROBLEMS.items()],
                "languages": [{"id": key, "name": data[0], "missing": missing_tools(key)}
                              for key, data in LANGUAGES.items()],
            })
        elif path in ASSETS:
            filename, media_type = ASSETS[path]
            self.respond(200, media_type, (ROOT / "web" / filename).read_bytes())
        else:
            self.send_error(404)

    def do_POST(self):
        if (
            self.headers.get("Host") != self.host
            or self.headers.get("Origin") != f"http://{self.host}"
            or self.headers.get_content_type() != "application/json"
        ):
            self.json_response(403, {"error": "Use the judge address printed on the host."})
            return
        if self.path not in ("/api/judge", "/api/focus"):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 512 if self.path == "/api/focus" else 900000
            if not 0 < length <= limit:
                raise ValueError("Invalid request size.")
            payload = json.loads(self.rfile.read(length))
            if self.path == "/api/focus":
                self.record_focus(payload)
                return
            if not self.server.jobs.acquire(blocking=False):
                self.json_response(503, {"error": "All runners are busy. Try again in a moment."})
                return
            try:
                result = judge(payload, self.server.sandboxed)
            finally:
                self.server.jobs.release()
        except ValueError as error:
            self.json_response(400, {"error": str(error)})
        except OSError:
            self.json_response(500, {"error": "The runner could not start. Check the judge host."})
        else:
            self.json_response(200, result)

    def record_focus(self, payload):
        if not self.server.monitor_focus:
            self.send_error(404)
            return
        if not isinstance(payload, dict):
            raise ValueError("Invalid focus event.")
        session = payload.get("session")
        event = payload.get("event")
        if (not isinstance(session, str) or not re.fullmatch("[a-f0-9]{12}", session)
                or event not in ("left", "returned")):
            raise ValueError("Invalid focus event.")
        address = self.client_address[0]
        now = monotonic()
        with self.server.focus_lock:
            events = self.server.focus_events
            if len(events) >= 1024:
                events.clear()
            window, count = events.get(address, (now, 0))
            if now - window >= 1:
                window, count = now, 0
            if count < 12:
                events[address] = (window, count + 1)
                timestamp = datetime.now().astimezone().isoformat(timespec="seconds")
                print(f"{timestamp} FOCUS {address} session={session} {event}", flush=True)
        self.json_response(200, {})

    def log_request(self, code="-", size="-"):
        if str(code).startswith("5"):
            super().log_request(code, size)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, sandboxed, monitor_focus, jobs):
        self.sandboxed = sandboxed
        self.monitor_focus = monitor_focus
        self.jobs = BoundedSemaphore(jobs)
        self.connections = BoundedSemaphore(32)
        self.focus_lock = Lock()
        self.focus_events = {}
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()


def check_sandbox(full=False):
    if os.geteuid() == 0:
        raise RuntimeError("Launch Moonbase as a dedicated non-root user.")
    with (tempfile.TemporaryDirectory(prefix="moonbase-check-") as directory,
          tempfile.TemporaryDirectory(prefix="moonbase-private-") as private):
        marker = Path(private) / "marker"
        marker.touch()
        probe = f"""
from pathlib import Path
assert not Path({str(marker)!r}).exists(), "Host temporary files are visible"
assert {{line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines()[2:]}} == {{"lo"}}, "Unexpected network interfaces"
try:
    Path("/job/write-check").touch()
except OSError:
    pass
else:
    raise RuntimeError("The runtime job directory is writable")
Path("/tmp/write-check").touch()
print("ready")
"""
        result = execute((PYTHON, "-I", "-B", "-c", probe), directory, "", 5, True)
    if result["verdict"] != "Completed" or result["stdout"].strip() != "ready":
        raise RuntimeError((result["stderr"].strip() + "\n" + SANDBOX_HELP).strip())
    if full:
        programs = {
            "python": "print(1)",
            "c": '#include <stdio.h>\nint main(void) { puts("1"); }',
            "cpp": '#include <iostream>\nint main() { std::cout << 1; }',
            "java": "class Main { public static void main(String[] args) { System.out.println(1); } }",
            "javascript": "console.log(1)",
        }
        for language, code in programs.items():
            result = judge({"mode": "sample", "problem": "B", "language": language, "code": code}, True)
            run = next(iter(result.get("results", [])), result)
            if run.get("verdict") != "Wrong answer" or run.get("stdout", "").strip() != "1":
                raise RuntimeError(f"{language}: {run.get('verdict')}. {run.get('stderr', '')}")
            print(f"{language}: sandbox compile/run check passed", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8768)
    parser.add_argument("--lan", type=IPv4Address, metavar="HOST_IP")
    parser.add_argument("--monitor-focus", action="store_true")
    parser.add_argument("--trusted-local", action="store_true")
    parser.add_argument("--check-sandbox", action="store_true")
    parser.add_argument("--jobs", type=int, default=2, choices=range(1, 5))
    options = parser.parse_args()
    if not 0 <= options.port <= 65535:
        parser.error("port must be between 0 and 65535")
    if options.lan and not (options.lan.is_private and not options.lan.is_loopback
                            and not options.lan.is_unspecified and not options.lan.is_reserved):
        parser.error("--lan requires the host's private IPv4 address")
    if options.lan and options.trusted_local:
        parser.error("--trusted-local binds to loopback only")
    try:
        if not PRLIMIT:
            raise RuntimeError("Install the Ubuntu util-linux package to provide prlimit.")
        if options.check_sandbox:
            check_sandbox(full=True)
            return
        if not options.trusted_local:
            check_sandbox()
        address = str(options.lan or "127.0.0.1")
        with Server((address, options.port), not options.trusted_local,
                    options.monitor_focus, options.jobs) as server:
            print(f"Moonbase Coding Judge v10 is ready at http://{address}:{server.server_port}/", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nOffline Judge stopped.")
    except (OSError, RuntimeError) as error:
        parser.exit(1, f"Could not start Moonbase: {error}\n")


if __name__ == "__main__":
    main()
