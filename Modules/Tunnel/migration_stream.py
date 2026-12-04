"""Streaming cross-host directory migration helper over existing SSH Tunnel config.

Subcommands:
  local-pack     --config-stdin  -> streams tar to stdout, JSON progress/manifest to stderr
  local-unpack   --config-stdin  <- reads tar from stdin, JSON progress/manifest to stderr
  remote-pack    <b64config>     -> runs packer on SSH host, streams tar to stdout, JSON lines to stderr
  remote-unpack  <b64config>     <- runs unpacker on SSH host, reads tar from stdin, JSON lines to stderr
  remote-scan    --config-stdin  -> JSON inventory + free bytes on stdout
  remote-promote --config-stdin  -> atomic rename stage -> target on SSH host
  remote-cleanup --config-stdin  -> guarded recursive removal on SSH host
  remote-statfs  --config-stdin  -> JSON stat/free-space check on SSH host
"""
import sys

# Runtime imports must not change a signed application bundle.
sys.dont_write_bytecode = True

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import tarfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
import commands
import transport


REMOTE_WORKER_CODE = r"""
import hashlib, io, json, os, shutil, stat, sys, tarfile, time
from pathlib import Path

CFG = json.loads(__CFG_JSON__)
OP = CFG["op"]

def is_excluded(rel_parts, preserve_trash):
    for i, part in enumerate(rel_parts):
        if part.startswith(".agents-transfer-") or part.startswith(".aexus-migrate-"):
            return True
        if part == ".aexus-bot":
            if i + 1 < len(rel_parts):
                nxt = rel_parts[i + 1]
                if nxt == "trash":
                    return not preserve_trash
                if nxt == "employees":
                    return True
            else:
                # Keep .aexus-bot container if preserve_trash is true; skip otherwise
                return not preserve_trash
    return False

def safe_internal_symlink(root_resolved, link_path, link_target):
    if os.path.isabs(link_target):
        return False
    try:
        resolved = (link_path.parent / link_target).resolve()
        resolved.relative_to(root_resolved)
        return True
    except Exception:
        return False

def manifest_digest(lines):
    lines.sort()
    h = hashlib.sha256()
    for line in lines:
        h.update(line.encode("utf-8"))
    return h.hexdigest()

def emit_stderr(obj):
    sys.stderr.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stderr.flush()

def scan_dir(root_path, preserve_trash, strict_links):
    root = Path(root_path)
    if not root.exists():
        return {"exists": False, "isDir": False, "files": 0, "bytes": 0, "symlinks": 0, "dirs": 0}
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Source path is not a physical directory: " + str(root))
    resolved_root = root.resolve()
    files = 0
    total_bytes = 0
    symlinks = 0
    dirs = 0
    stack = [resolved_root]
    while stack:
        cur = stack.pop()
        for entry in os.scandir(cur):
            full = Path(entry.path)
            rel_parts = full.relative_to(resolved_root).parts
            if is_excluded(rel_parts, preserve_trash):
                continue
            if entry.is_symlink():
                target = os.readlink(entry.path)
                if strict_links or not safe_internal_symlink(resolved_root, full, target):
                    if strict_links:
                        raise ValueError("Shared files cannot contain symbolic links: " + "/".join(rel_parts))
                    continue
                symlinks += 1
            elif entry.is_dir(follow_symlinks=False):
                dirs += 1
                stack.append(full)
            elif entry.is_file(follow_symlinks=False):
                st = entry.stat(follow_symlinks=False)
                files += 1
                total_bytes += st.st_size
    return {"exists": True, "isDir": True, "files": files, "bytes": total_bytes, "symlinks": symlinks, "dirs": dirs}

def do_pack():
    root = Path(CFG["directory"])
    preserve_trash = bool(CFG.get("preserveTrash", False))
    strict_links = bool(CFG.get("strictLinks", False))
    if not root.exists() or root.is_symlink() or not root.is_dir():
        raise ValueError("Source directory does not exist: " + str(root))
    resolved_root = root.resolve()

    # Collect entries deterministically
    entries = []
    total_files = 0
    total_bytes = 0
    def walk(folder):
        nonlocal total_files, total_bytes
        items = sorted(os.scandir(folder), key=lambda e: e.name)
        for entry in items:
            full = Path(entry.path)
            rel_parts = full.relative_to(resolved_root).parts
            if is_excluded(rel_parts, preserve_trash):
                continue
            rel = "/".join(rel_parts)
            if entry.is_symlink():
                link_target = os.readlink(entry.path)
                if strict_links:
                    raise ValueError("Shared files cannot follow symbolic links: " + rel)
                if not safe_internal_symlink(resolved_root, full, link_target):
                    continue
                entries.append(("L", rel, full, link_target, 0))
            elif entry.is_dir(follow_symlinks=False):
                entries.append(("D", rel, full, None, 0))
                walk(full)
            elif entry.is_file(follow_symlinks=False):
                st = entry.stat(follow_symlinks=False)
                total_files += 1
                total_bytes += st.st_size
                entries.append(("F", rel, full, None, st.st_size))
    walk(resolved_root)
    emit_stderr({"type": "scan", "files": total_files, "bytes": total_bytes})

    manifest_lines = []
    files_done = 0
    bytes_done = 0
    last_emit = 0.0
    out_buf = sys.stdout.buffer
    with tarfile.open(fileobj=out_buf, mode="w|") as tar:
        for kind, rel, full, link_target, size in entries:
            st = full.lstat()
            ti = tarfile.TarInfo(name=rel)
            ti.mtime = int(st.st_mtime)
            ti.mode = stat.S_IMODE(st.st_mode)
            if kind == "D":
                ti.type = tarfile.DIRTYPE
                tar.addfile(ti)
                manifest_lines.append(f"D\t{rel}\n")
            elif kind == "L":
                ti.type = tarfile.SYMTYPE
                ti.linkname = link_target
                tar.addfile(ti)
                manifest_lines.append(f"L\t{rel}\t{link_target}\n")
            else:
                ti.type = tarfile.REGTYPE
                ti.size = size
                h = hashlib.sha256()
                class HashingReader(io.RawIOBase):
                    def __init__(self, f):
                        self._f = f
                    def readable(self):
                        return True
                    def read(self, n=-1):
                        nonlocal bytes_done, last_emit
                        chunk = self._f.read(n)
                        if chunk:
                            h.update(chunk)
                            bytes_done += len(chunk)
                            now = time.monotonic()
                            if now - last_emit >= 0.2:
                                last_emit = now
                                emit_stderr({"type": "progress", "filesDone": files_done, "filesTotal": total_files, "bytesDone": bytes_done, "bytesTotal": total_bytes, "currentFile": rel})
                        return chunk
                with full.open("rb") as fh:
                    tar.addfile(ti, HashingReader(fh))
                files_done += 1
                manifest_lines.append(f"F\t{rel}\t{size}\t{h.hexdigest()}\n")
                now = time.monotonic()
                if now - last_emit >= 0.2 or files_done == total_files:
                    last_emit = now
                    emit_stderr({"type": "progress", "filesDone": files_done, "filesTotal": total_files, "bytesDone": bytes_done, "bytesTotal": total_bytes, "currentFile": rel})
    out_buf.flush()
    emit_stderr({"type": "manifest", "files": files_done, "bytes": bytes_done, "digest": manifest_digest(manifest_lines)})

def do_unpack():
    stage = Path(CFG["stageDir"])
    strict_links = bool(CFG.get("strictLinks", False))
    if stage.exists():
        raise ValueError("Staging directory already exists: " + str(stage))
    stage.mkdir(parents=True, exist_ok=False)
    resolved_stage = stage.resolve()
    manifest_lines = []
    files_done = 0
    bytes_done = 0
    last_emit = 0.0
    in_buf = sys.stdin.buffer
    with tarfile.open(fileobj=in_buf, mode="r|") as tar:
        for member in tar:
            raw_name = member.name
            while raw_name.startswith("./"):
                raw_name = raw_name[2:]
            if not raw_name or raw_name == ".":
                continue
            parts = Path(raw_name).parts
            if any(p in ("", ".", "..") for p in parts) or os.path.isabs(raw_name):
                raise ValueError("Tar entry escapes stage directory: " + raw_name)
            rel = "/".join(parts)
            dest = (resolved_stage / rel)
            # Ensure no parent symlink escape
            cur = resolved_stage
            for p in parts[:-1]:
                cur = cur / p
                if cur.is_symlink():
                    raise ValueError("Refusing to traverse symlink during unpack: " + rel)
            if member.isdir():
                dest.mkdir(parents=True, exist_ok=True)
                manifest_lines.append(f"D\t{rel}\n")
            elif member.issym():
                if strict_links:
                    raise ValueError("Shared files cannot contain symbolic links: " + rel)
                link_target = member.linkname
                if not safe_internal_symlink(resolved_stage, dest, link_target):
                    raise ValueError("Symlink escapes staging directory: " + rel)
                dest.parent.mkdir(parents=True, exist_ok=True)
                os.symlink(link_target, dest)
                manifest_lines.append(f"L\t{rel}\t{link_target}\n")
            elif member.isreg():
                dest.parent.mkdir(parents=True, exist_ok=True)
                h = hashlib.sha256()
                src = tar.extractfile(member)
                written = 0
                with dest.open("wb") as out:
                    if src is not None:
                        while True:
                            chunk = src.read(262144)
                            if not chunk:
                                break
                            out.write(chunk)
                            h.update(chunk)
                            written += len(chunk)
                            bytes_done += len(chunk)
                            now = time.monotonic()
                            if now - last_emit >= 0.2:
                                last_emit = now
                                emit_stderr({"type": "progress", "filesDone": files_done, "bytesDone": bytes_done, "currentFile": rel})
                if os.name != "nt":
                    mode = (member.mode & 0o777) or 0o644
                    os.chmod(dest, mode | 0o600)
                try:
                    os.utime(dest, (member.mtime, member.mtime))
                except OSError:
                    pass
                files_done += 1
                manifest_lines.append(f"F\t{rel}\t{written}\t{h.hexdigest()}\n")
            else:
                continue
    emit_stderr({"type": "manifest", "files": files_done, "bytes": bytes_done, "digest": manifest_digest(manifest_lines)})

def do_promote():
    stage = Path(CFG["stageDir"])
    target = Path(CFG["targetDir"])
    mode = CFG.get("mode", "create")
    if not stage.exists() or not stage.is_dir() or stage.is_symlink():
        raise ValueError("Staging directory missing: " + str(stage))
    if mode == "create":
        if target.exists() or target.is_symlink():
            raise ValueError("Target directory already exists: " + str(target))
        target.parent.mkdir(parents=True, exist_ok=True)
        stage.rename(target)
    elif mode == "bind":
        if target.is_symlink():
            raise ValueError("Target directory cannot be a symlink")
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            stage.rename(target)
        else:
            if not target.is_dir():
                raise ValueError("Target is not a directory")
            existing = list(os.scandir(target))
            if not existing:
                target.rmdir()
                stage.rename(target)
            else:
                # Merge non-conflicting entries atomically from stage into existing target
                for entry in os.scandir(stage):
                    dst = target / entry.name
                    if dst.exists() or dst.is_symlink():
                        raise ValueError("Target folder already contains conflicting entry: " + entry.name)
                moved = []
                try:
                    for entry in os.scandir(stage):
                        src = Path(entry.path)
                        dst = target / entry.name
                        src.rename(dst)
                        moved.append((src, dst))
                    stage.rmdir()
                except Exception:
                    for src, dst in reversed(moved):
                        try:
                            dst.rename(src)
                        except Exception:
                            pass
                    raise
    else:
        raise ValueError("Invalid promote mode: " + str(mode))
    print(json.dumps({"promoted": True, "path": str(target.resolve())}))

def do_cleanup():
    target = Path(CFG["directory"])
    protected = [Path(p).resolve() for p in CFG.get("protectedPaths", [])]
    if not target.exists() and not target.is_symlink():
        print(json.dumps({"removed": False, "path": str(target)}))
        return
    if target.is_symlink():
        raise ValueError("Refusing to remove symlink directory")
    resolved = target.resolve()
    if resolved == Path(resolved.anchor) or resolved == Path.home().resolve():
        raise ValueError("Cannot remove root or home directory")
    if any(p == resolved or resolved in p.parents for p in protected):
        raise ValueError("Directory is protected by another active workspace")
    shutil.rmtree(resolved)
    print(json.dumps({"removed": True, "path": str(resolved)}))

def do_statfs():
    target = Path(CFG["directory"])
    exists = target.exists()
    is_dir = target.is_dir() and not target.is_symlink() if exists else False
    empty = False
    if is_dir:
        try:
            empty = next(os.scandir(target), None) is None
        except OSError:
            empty = False
    probe = target
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    free_bytes = None
    try:
        free_bytes = shutil.disk_usage(probe).free
    except OSError:
        pass
    print(json.dumps({
        "exists": exists,
        "isDir": is_dir,
        "symlink": target.is_symlink(),
        "empty": empty,
        "freeBytes": free_bytes,
        "resolved": str(target.resolve()) if exists else str(target),
    }))

try:
    if OP == "scan":
        res = scan_dir(CFG["directory"], bool(CFG.get("preserveTrash", False)), bool(CFG.get("strictLinks", False)))
        print(json.dumps(res))
    elif OP == "pack":
        do_pack()
    elif OP == "unpack":
        do_unpack()
    elif OP == "promote":
        do_promote()
    elif OP == "cleanup":
        do_cleanup()
    elif OP == "statfs":
        do_statfs()
    else:
        raise ValueError("Unknown migration operation: " + str(OP))
except Exception as exc:
    sys.stderr.write(json.dumps({"type": "error", "error": str(exc)}, ensure_ascii=False) + "\n")
    sys.stderr.flush()
    sys.exit(1)
"""


def _build_remote_cmd(config, worker_cfg):
    payload = REMOTE_WORKER_CODE.replace("__CFG_JSON__", repr(json.dumps(worker_cfg)))
    compressed = base64.b64encode(zlib.compress(payload.encode("utf-8"))).decode("ascii")
    bootstrap = (
        "import base64,zlib;"
        f"exec(zlib.decompress(base64.b64decode({compressed!r})).decode('utf-8'))"
    )
    python_bin = config.get("python", "python" if config["os"] == "windows" else "python3")
    if config["os"] == "windows":
        if not config.get("python"):
            return transport.ssh_args(config) + [f'python -c "{bootstrap}"']
        quote = lambda s: "'" + s.replace("'", "''") + "'"
        script = f"& {quote(python_bin)} -c {quote(bootstrap)}; exit $LASTEXITCODE"
        encoded = base64.b64encode(script.encode("utf-16le")).decode()
        return transport.ssh_args(config) + ["powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded]
    return transport.ssh_args(config) + [shlex.join([python_bin, "-c", bootstrap])]


def _run_local_worker(worker_cfg):
    code = REMOTE_WORKER_CODE.replace("__CFG_JSON__", repr(json.dumps(worker_cfg)))
    exec(compile(code, "<migration_worker>", "exec"), {})


def _load_b64_arg(arg):
    padding = "=" * (-len(arg) % 4)
    return json.loads(base64.urlsafe_b64decode(arg + padding).decode("utf-8"))


def main():
    if len(sys.argv) < 2:
        raise ValueError("Missing migration_stream subcommand")
    cmd = sys.argv[1]
    if cmd in ("local-pack", "local-unpack"):
        cfg = _load_b64_arg(sys.argv[2])
        cfg["op"] = "pack" if cmd == "local-pack" else "unpack"
        _run_local_worker(cfg)
        return 0
    if cmd in ("remote-pack", "remote-unpack"):
        req = _load_b64_arg(sys.argv[2])
        ssh_cfg = commands.target(req["target"])
        worker_cfg = dict(req["worker"])
        worker_cfg["op"] = "pack" if cmd == "remote-pack" else "unpack"
        ssh_cmd = _build_remote_cmd(ssh_cfg, worker_cfg)
        proc = subprocess.Popen(ssh_cmd, env=transport.ssh_env(ssh_cfg))
        try:
            return proc.wait()
        except KeyboardInterrupt:
            proc.terminate()
            return proc.wait()
    if cmd in ("remote-scan", "remote-promote", "remote-cleanup", "remote-statfs"):
        req = json.load(sys.stdin)
        ssh_cfg = commands.target(req["target"])
        worker_cfg = dict(req["worker"])
        worker_cfg["op"] = cmd.split("-", 1)[1]
        ssh_cmd = _build_remote_cmd(ssh_cfg, worker_cfg)
        result = subprocess.run(ssh_cmd, capture_output=True, text=True, timeout=int(req.get("timeout", 120)), env=transport.ssh_env(ssh_cfg))
        if result.returncode != 0:
            err = result.stderr.strip() or f"Remote migration {cmd} failed"
            sys.stderr.write(err + "\n")
            return result.returncode
        sys.stdout.write(result.stdout)
        return 0
    raise ValueError("Unknown migration_stream subcommand: " + cmd)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        sys.stderr.write(json.dumps({"type": "error", "error": str(error)}, ensure_ascii=False) + "\n")
        sys.exit(1)
