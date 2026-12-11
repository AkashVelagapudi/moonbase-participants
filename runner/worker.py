"""Serve sandboxed Moonbase judging behind an authenticated HTTPS reverse proxy."""

import argparse
import hmac
import json
import os
from pathlib import Path


def display_preview(result):
    for field in ("stdout", "stderr"):
        value = result.get(field)
        if isinstance(value, str) and len(value) > 16_384:
            result[field] = value[:16_384] + "\n[Output preview shortened]"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--toolchains", type=Path, required=True)
    parser.add_argument("--token-file", type=Path)
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=2)
    parser.add_argument("--check-sandbox", action="store_true")
    options = parser.parse_args()
    os.environ["MOONBASE_TOOLCHAINS"] = str(options.toolchains.resolve())
    import judge

    judge.SANDBOX_HELP = "The sandbox could not start. Run worker.py with --check-sandbox on the judge host."

    class WorkerHandler(judge.Handler):
        def authorized(self):
            supplied = self.headers.get("Authorization", "").encode("utf-8")
            if hmac.compare_digest(supplied, b"Bearer " + self.server.runner_token):
                return True
            self.json_response(401, {"error": "Runner authorization required."})
            return False

        def do_GET(self):
            if not self.authorized():
                return
            if self.path != "/config":
                self.json_response(404, {"error": "Unknown runner path."})
                return
            self.json_response(200, {
                "maxCases": judge.MAX_CASES,
                "toolchainHelp": "Contact the organizer. A language toolchain is unavailable on the judge host.",
                "sandboxed": True,
                "problems": [{field: data[field] for field in ("name", "sample", "hint", "inputHelp", "placeholder")}
                             | {"id": key} for key, data in judge.PROBLEMS.items()],
                "languages": [{"id": key, "name": data[0], "missing": judge.missing_tools(key)}
                              for key, data in judge.LANGUAGES.items()],
            })

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/judge":
                self.json_response(404, {"error": "Unknown runner path."})
                return
            if self.headers.get_content_type() != "application/json":
                self.json_response(400, {"error": "Expected JSON."})
                return
            if not self.server.jobs.acquire(blocking=False):
                self.json_response(503, {"error": "All runners are busy."})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 900_000:
                    raise ValueError("Invalid request size.")
                result = judge.judge(json.loads(self.rfile.read(length)), sandboxed=True)
            except ValueError as error:
                self.json_response(400, {"error": str(error)})
            except OSError:
                self.json_response(500, {"error": "Sandbox execution failed."})
            else:
                if result["verdict"] != "Reference complete":
                    display_preview(result)
                    for entry in result.get("results", []):
                        display_preview(entry)
                self.json_response(200, result)
            finally:
                self.server.jobs.release()

    try:
        missing = {name: absent for name in judge.LANGUAGES if (absent := judge.missing_tools(name))}
        if missing:
            raise RuntimeError(f"Missing bundled language tools under {options.toolchains}: {missing}")
        if options.check_sandbox:
            judge.check_sandbox(full=True)
            return
        if options.token_file is None:
            parser.error("--token-file is required to start the worker.")
        token = options.token_file.read_bytes().strip()
        if len(token) < 32 or not token.isascii() or any(byte <= 32 for byte in token):
            raise RuntimeError("Use an ASCII runner token of at least 32 characters without spaces.")
        judge.check_sandbox()
        with judge.Server(("127.0.0.1", options.port), True, False, options.jobs) as server:
            server.RequestHandlerClass = WorkerHandler
            server.runner_token = token
            print(f"Moonbase sandbox worker listening at http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nMoonbase worker stopped.")
    except (OSError, RuntimeError) as error:
        parser.exit(1, f"Could not start the Moonbase worker: {error}\n")


if __name__ == "__main__":
    main()
