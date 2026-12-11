"""Build the Linux sandbox command for one compile or execution."""
from pathlib import Path
import shutil


BWRAP = shutil.which("bwrap", path="/usr/bin:/bin")
PRLIMIT = shutil.which("prlimit", path="/usr/bin:/bin")
SANDBOX_HELP = "The sandbox could not start. Run bash start.sh --check-sandbox on the judge host."


def sandbox_command(command, tools, directory, compiling, limit):
    if not BWRAP or not PRLIMIT:
        raise OSError(SANDBOX_HELP)
    workspace_mount = "--bind" if compiling else "--ro-bind"
    memory = 8 * 1024 ** 3 if compiling else 4 * 1024 ** 3
    cpu = 145 if compiling else 4
    nofile = 4096 if compiling else 256
    limits = [
        PRLIMIT, "--core=0:0", f"--fsize={limit}:{limit}", f"--nofile={nofile}:{nofile}",
        "--nproc=256:256", f"--as={memory}:{memory}", f"--cpu={cpu}:{cpu}", "--",
    ]
    mounts = [
        "--ro-bind", "/usr/lib", "/usr/lib",
        "--ro-bind", "/usr/lib64", "/usr/lib64",
        "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib64", "/lib64",
        "--ro-bind", str(tools), "/toolchains",
        workspace_mount, str(directory), "/job",
        "--size", str((512 if compiling else 32) * 1024 ** 2), "--tmpfs", "/tmp",
        "--proc", "/proc", "--dev", "/dev",
    ]
    env = {
        "PATH": "/toolchains/zig",
        "LANG": "C.UTF-8",
        "HOME": "/tmp", "TMPDIR": "/tmp",
        "ZIG_GLOBAL_CACHE_DIR": "/tmp/zig-global",
        "ZIG_LOCAL_CACHE_DIR": "/tmp/zig-local",
    }
    return [
        *limits, BWRAP, "--unshare-all", "--unshare-user", "--disable-userns",
        "--new-session", "--die-with-parent", "--cap-drop", "ALL",
        "--clearenv", "--chdir", "/job", *mounts,
        *(part for key, value in env.items() for part in ("--setenv", key, value)),
        "--",
        *(str(Path("/toolchains") / part.relative_to(tools)) if isinstance(part, Path) else part
          for part in command),
    ]
