"""The same scoped editor protocol as Aexus Bot's local workspace API."""
import hashlib
import json
from pathlib import Path
import uuid
import base64
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time

_SEARCH_SKIP_DIRS = {
    ".git", "node_modules", ".aexus-bot", ".aexus-channel", ".margin-reader", ".mininotion",
    "dist", "build", "out", "release", ".venv", "venv", "__pycache__",
    "target", ".next", ".cache", "Pods", "backups",
}
_SEARCH_TEXT_EXTS = {
    "md", "markdown", "txt", "json", "yaml", "yml", "toml", "csv",
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java",
    "c", "cpp", "h", "css", "html", "htm", "sql", "sh", "log", "tex", "xml",
}

def _build_snippet(text, needle_lower):
    idx = text.lower().find(needle_lower)
    if idx < 0:
        return None
    line = text.count("\n", 0, idx) + 1
    start = max(0, idx - 60)
    end = min(len(text), idx + len(needle_lower) + 100)
    raw = re.sub(r"\s+", " ", text[start:end]).strip()
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(text) else ""
    return dict(snippet=prefix + raw + suffix, line=line)

def _search_workspace(root, args):
    query = str(args.get("query") or "").strip()
    needle = query.lower()
    limit = max(1, min(200, int(args.get("limit") or 60)))
    max_bytes = max(1024, min(2 * 1024 * 1024, int(args.get("maxBytes") or 524288)))
    include_files = bool(args.get("includeFiles", True))
    include_content = bool(args.get("includeContent", True)) and bool(needle)
    deadline = time.monotonic() + 3.5
    file_hits = []
    content_hits = []
    truncated = False
    scanned = 0
    engine = "python"

    rg = shutil.which("rg")
    if rg and include_content:
        engine = "rg"
        cmd = [
            rg, "--json", "--ignore-case", "--fixed-strings",
            "--max-count", "1",
            "--max-filesize", str(max_bytes),
            "--no-follow",
        ]
        for skip in sorted(_SEARCH_SKIP_DIRS):
            cmd.extend(["--glob", f"!**/{skip}/**"])
        cmd.extend(["--", query, "."])
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(root),
                capture_output=True,
                text=True,
                timeout=3.2,
                check=False,
            )
            seen_content = set()
            for raw_line in proc.stdout.splitlines():
                if len(content_hits) >= limit:
                    truncated = True
                    break
                try:
                    ev = json.loads(raw_line)
                except Exception:
                    continue
                if ev.get("type") != "match":
                    continue
                data = ev.get("data") or {}
                rel = (data.get("path") or {}).get("text") or ""
                if rel.startswith("./"):
                    rel = rel[2:]
                if not rel or rel in seen_content:
                    continue
                try:
                    resolved = (root / rel).resolve()
                    resolved.relative_to(root)
                    if (root / rel).is_symlink() or not resolved.is_file():
                        continue
                    st = resolved.lstat()
                except Exception:
                    continue
                seen_content.add(rel)
                line_num = int(data.get("line_number") or 1)
                line_text = re.sub(r"\s+", " ", (data.get("lines") or {}).get("text") or "").strip()[:200]
                content_hits.append(dict(
                    path=rel,
                    name=Path(rel).name,
                    bytes=st.st_size,
                    modifiedAt=st.st_mtime * 1000,
                    line=line_num,
                    snippet=line_text,
                ))
        except Exception:
            engine = "python"

    if include_files or (include_content and engine != "rg"):
        fd = shutil.which("fd") if include_files and not (include_content and engine != "rg") else None
        if fd and needle:
            cmd = [fd, "--type", "f", "--fixed-strings", "--ignore-case", "--color", "never"]
            for skip in sorted(_SEARCH_SKIP_DIRS):
                cmd.extend(["--exclude", skip])
            cmd.extend([query, "."])
            try:
                proc = subprocess.run(
                    cmd,
                    cwd=str(root),
                    capture_output=True,
                    text=True,
                    timeout=3.0,
                    check=False,
                )
                if engine == "python":
                    engine = "fd"
                for line in proc.stdout.splitlines():
                    if len(file_hits) >= limit:
                        truncated = True
                        break
                    rel = line.strip()
                    if rel.startswith("./"):
                        rel = rel[2:]
                    if not rel:
                        continue
                    try:
                        p = root / rel
                        if p.is_symlink():
                            continue
                        resolved = p.resolve()
                        resolved.relative_to(root)
                        st = resolved.lstat()
                        file_hits.append(dict(
                            path=rel,
                            name=resolved.name,
                            bytes=st.st_size,
                            modifiedAt=st.st_mtime * 1000,
                        ))
                        scanned += 1
                    except Exception:
                        continue
                return dict(files=file_hits, content=content_hits, engine=engine, truncated=truncated, scannedFiles=scanned)
            except Exception:
                pass

        stack = [(root, "", False)]
        content_reads = 0
        while stack:
            if time.monotonic() > deadline or scanned >= 50000:
                truncated = True
                break
            folder, rel_dir, hidden_parent = stack.pop()
            try:
                entries = list(os.scandir(folder))
            except OSError:
                continue
            for entry in entries:
                name = entry.name
                if entry.is_symlink() or name == ".DS_Store" or name.startswith(".agents-transfer-"):
                    continue
                if name in _SEARCH_SKIP_DIRS:
                    continue
                hidden = hidden_parent or name.startswith(".")
                if hidden:
                    continue
                rel = f"{rel_dir}/{name}" if rel_dir else name
                if entry.is_dir(follow_symlinks=False):
                    stack.append((Path(entry.path), rel, hidden))
                elif entry.is_file(follow_symlinks=False):
                    scanned += 1
                    try:
                        st = entry.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if include_files and len(file_hits) < limit:
                        if not needle or needle in name.lower() or needle in rel.lower():
                            file_hits.append(dict(
                                path=rel,
                                name=name,
                                bytes=st.st_size,
                                modifiedAt=st.st_mtime * 1000,
                            ))
                    if include_content and engine != "rg" and len(content_hits) < limit and 0 < st.st_size <= max_bytes and content_reads < 2000:
                        ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                        if ext in _SEARCH_TEXT_EXTS:
                            content_reads += 1
                            try:
                                raw_bytes = Path(entry.path).read_bytes()
                                if b"\0" in raw_bytes:
                                    continue
                                text = raw_bytes.decode("utf-8", errors="ignore")
                                hit = _build_snippet(text, needle)
                                if hit:
                                    content_hits.append(dict(
                                        path=rel,
                                        name=name,
                                        bytes=st.st_size,
                                        modifiedAt=st.st_mtime * 1000,
                                        line=hit["line"],
                                        snippet=hit["snippet"],
                                    ))
                            except Exception:
                                pass
    return dict(files=file_hits, content=content_hits, engine=engine, truncated=truncated, scannedFiles=scanned)

_asset_jobs = {}
_asset_caches = {}
_asset_lock = threading.Lock()

def asset_inventory(root, args):
    key = hashlib.sha256(str(root).encode()).hexdigest()
    with _asset_lock:
        if key not in _asset_caches: _asset_caches[key] = Path(tempfile.mkdtemp(prefix="agents-assets-")) / "inventory.sqlite"
        cache = _asset_caches[key]
    def build():
        errors = []
        db = None
        try:
            db = sqlite3.connect(cache)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS entries(path TEXT PRIMARY KEY, data TEXT)")
            db.execute("DELETE FROM entries")
            def walk(folder, private=False):
                total = visible = folders = shown = 0
                try:
                    entries = list(os.scandir(folder))
                except OSError as error:
                    errors.append(str(error)); entries = []
                for entry in entries:
                    if entry.is_symlink() or entry.name in (".aexus-bot", ".aexus-channel") or entry.name.startswith(".agents-transfer-"): continue
                    hidden = private or entry.name.startswith(".")
                    if entry.is_dir(follow_symlinks=False):
                        count, count_visible = walk(Path(entry.path), hidden)
                        total += count; visible += count_visible; folders += bool(count); shown += bool(count_visible)
                    elif entry.is_file(follow_symlinks=False):
                        stat = entry.stat(follow_symlinks=False)
                        value = dict(path=Path(entry.path).relative_to(root).as_posix(), name=entry.name, bytes=stat.st_size, modifiedAt=stat.st_mtime * 1000, directory=False, symlink=False)
                        db.execute("INSERT OR REPLACE INTO entries VALUES(?,?)", (value["path"], json.dumps(value)))
                        total += 1; visible += not hidden
                relative = folder.relative_to(root).as_posix()
                value = dict(path="" if relative == "." else relative, directory=True, files=total, visibleFiles=visible, folders=folders, visibleFolders=shown)
                db.execute("INSERT OR REPLACE INTO entries VALUES(?,?)", (value["path"], json.dumps(value)))
                return total, visible
            walk(root); db.commit(); db.close()
            os.chmod(cache, 0o600)
        except Exception as error:
            errors.append(str(error))
        finally:
            if db is not None: db.close()
            with _asset_lock: _asset_jobs[key] = dict(indexing=False, at=time.time(), errors=errors)
    with _asset_lock:
        job = _asset_jobs.get(key)
        if job is None or not job["indexing"] and ((time.time() - job["at"] > 30 and not args.get("cursor", 0)) or args.get("refresh")):
            _asset_jobs[key] = dict(indexing=True, at=time.time(), errors=[])
            threading.Thread(target=build, daemon=True).start()
        job = _asset_jobs[key]
    if job["indexing"]: return dict(indexing=True, entries=[], directories=[])
    cursor = int(args.get("cursor", 0))
    with sqlite3.connect(cache) as db: rows = db.execute("SELECT data FROM entries ORDER BY path LIMIT 1001 OFFSET ?", (cursor,)).fetchall()
    values = [json.loads(row[0]) for row in rows[:1000]]
    return dict(indexing=False, entries=[v for v in values if not v["directory"]], directories=[v for v in values if v["directory"]], nextCursor=cursor + 1000 if len(rows) > 1000 else None, errors=job["errors"])



def _sha256_file(file_path):
    h = hashlib.sha256()
    with file_path.open('rb') as stream:
        while True:
            chunk = stream.read(262144)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _sniff_image_mime(data):
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if data.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return 'image/gif'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return 'image/webp'
    return None


def _check_no_symlinks(root, rel_value):
    current = root
    for part in Path(rel_value).parts:
        if part in ('', '.'):
            continue
        if part == '..':
            raise ValueError('文件路径或软链接超出工作目录')
        current = current / part
        if current.is_symlink():
            raise ValueError('Shared files cannot follow symbolic links')


def _atomic_write_bytes(target, data, mode=0o600):
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.parent / ('.' + target.name + '.' + str(uuid.uuid4()) + '.part')
    try:
        with partial.open('xb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if os.name != 'nt':
            partial.chmod(mode)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)


def workspace_files(root, operation, args):
    original_root = Path(root)
    if args.get('strictLinks') and original_root.is_symlink(): raise ValueError('Shared storage root was replaced by a link')
    root = original_root.resolve()
    def locate(value='.', write=False, allow_managed_channel=False):
        if args.get('strictLinks') or allow_managed_channel:
            _check_no_symlinks(root, value)
        file = (root / value).resolve()
        try:
            relative = file.relative_to(root)
        except ValueError:
            raise ValueError('文件路径或软链接超出工作目录')
        if write and (file == root or '.aexus-bot' in relative.parts or ('.aexus-channel' in relative.parts and not allow_managed_channel)):
            raise ValueError('不能修改工作目录本身或宿主管理文件')
        return file
    def digest(file):
        return _sha256_file(file)
    def version(file):
        st=file.stat()
        return hashlib.sha256(f'{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}'.encode()).hexdigest()[:24]
    def atomic_metadata(file, value):
        temporary=file.parent/(file.name+'.'+str(uuid.uuid4())+'.tmp')
        try:
            with temporary.open('x',encoding='utf-8') as stream:
                json.dump(value,stream,ensure_ascii=False);stream.flush();os.fsync(stream.fileno())
            temporary.replace(file)
        finally:
            temporary.unlink(missing_ok=True)
    def removed_files():
        result=[];directory=root/'.aexus-bot'/'trash'
        if not directory.exists(): return result
        for manifest in directory.glob('*.json'):
            if manifest.is_symlink() or not manifest.is_file(): continue
            blob=manifest.with_suffix('')
            if not blob.exists(): continue
            item=json.loads(manifest.read_text(encoding='utf-8'));locate(item['path'])
            st=blob.stat();result.append(dict(item,id=manifest.stem,directory=item.get('directory',blob.is_dir()),bytes=item.get('bytes',st.st_size),deletedAt=item.get('deletedAt',manifest.stat().st_mtime*1000)))
        return result

    if operation == 'disk-free':
        target_rel = args.get('path') or '.'
        candidate = (root / target_rel).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            raise ValueError('文件路径或软链接超出工作目录')
        probe = candidate
        while not probe.exists() and probe != probe.parent:
            probe = probe.parent
        usage = shutil.disk_usage(probe)
        return dict(totalBytes=usage.total, usedBytes=usage.used, freeBytes=usage.free, path=str(probe))

    if operation == 'mkdir-parents':
        rel_val = args.get('path')
        if not isinstance(rel_val, str) or not rel_val.strip() or rel_val.strip() == '.':
            raise ValueError('Invalid directory path')
        allow_ch = bool(args.get('allowManagedChannel'))
        target = locate(rel_val, write=True, allow_managed_channel=allow_ch)
        if target.exists():
            if target.is_symlink() or not target.is_dir():
                raise ValueError('Target exists and is not a directory')
        else:
            target.mkdir(parents=True, exist_ok=True)
        return dict(path=rel_val, created=True, fullPath=str(target))

    if operation == 'rename-dir':
        src_val = args.get('path')
        dst_val = args.get('to')
        if not isinstance(src_val, str) or not src_val.strip() or not isinstance(dst_val, str) or not dst_val.strip():
            raise ValueError('Invalid rename-dir arguments')
        allow_ch = bool(args.get('allowManagedChannel'))
        src_dir = locate(src_val, write=True, allow_managed_channel=allow_ch)
        dst_dir = locate(dst_val, write=True, allow_managed_channel=allow_ch)
        if (root / src_val).is_symlink() or not src_dir.is_dir():
            raise ValueError('Source directory does not exist')
        if dst_dir.exists() or (root / dst_val).is_symlink():
            raise ValueError('目标路径已存在')
        if args.get('mkdirParents'):
            dst_dir.parent.mkdir(parents=True, exist_ok=True)
        src_dir.rename(dst_dir)
        return dict(path=dst_val, fromPath=src_val, fullPath=str(dst_dir), renamed=True)

    if operation == 'same-host-copy':
        src_abs_raw = args.get('sourceAbsolutePath')
        dst_rel = args.get('to')
        if not isinstance(src_abs_raw, str) or not src_abs_raw.strip() or not isinstance(dst_rel, str) or not dst_rel.strip():
            raise ValueError('same-host-copy requires sourceAbsolutePath and to')
        src_orig = Path(src_abs_raw)
        if not src_orig.is_absolute():
            raise ValueError('sourceAbsolutePath must be absolute')
        if src_orig.is_symlink() or not src_orig.is_file():
            raise ValueError('Source file does not exist or is not a regular file')
        src_abs = src_orig.resolve()
        allow_ch = bool(args.get('allowManagedChannel'))
        dst_file = locate(dst_rel, write=True, allow_managed_channel=allow_ch)
        if dst_file.exists() and not args.get('overwrite'):
            raise ValueError('目标已有同名文件，未覆盖')
        dst_file.parent.mkdir(parents=True, exist_ok=True)
        mode = int(args.get('mode') or 0o600)
        partial = dst_file.parent / ('.' + dst_file.name + '.' + str(uuid.uuid4()) + '.part')
        copied = 0
        h = hashlib.sha256()
        try:
            with src_abs.open('rb') as inp, partial.open('xb') as out:
                while True:
                    chunk = inp.read(262144)
                    if not chunk:
                        break
                    out.write(chunk)
                    h.update(chunk)
                    copied += len(chunk)
                out.flush()
                os.fsync(out.fileno())
            actual_sha = h.hexdigest()
            expected_bytes = args.get('expectedBytes')
            expected_sha = args.get('expectedSha256')
            if expected_bytes is not None and copied != int(expected_bytes):
                raise ValueError('Same-host copy size mismatch')
            if expected_sha is not None and actual_sha != str(expected_sha).lower():
                raise ValueError('Same-host copy SHA-256 mismatch')
            if os.name != 'nt':
                partial.chmod(mode)
            if args.get('overwrite'):
                partial.replace(dst_file)
            else:
                os.link(partial, dst_file)
                partial.unlink()
        finally:
            partial.unlink(missing_ok=True)
        return dict(path=dst_rel, bytes=copied, sha256=actual_sha)

    if operation == 'channel-asset-put':
        rel_val = args.get('path')
        encoded = args.get('data')
        if not isinstance(rel_val, str) or not rel_val.strip() or not isinstance(encoded, str):
            raise ValueError('Invalid channel-asset-put arguments')
        if len(encoded) > 22 * 1024 * 1024:
            raise ValueError('Channel asset exceeds maximum size')
        data = base64.b64decode(encoded, validate=True)
        if len(data) > 16 * 1024 * 1024:
            raise ValueError('Channel asset exceeds 16 MiB')
        actual_sha = hashlib.sha256(data).hexdigest()
        expected_sha = args.get('sha256')
        if expected_sha and actual_sha != str(expected_sha).lower():
            raise ValueError('Channel asset SHA-256 mismatch')
        target = locate(rel_val, write=True, allow_managed_channel=True)
        _atomic_write_bytes(target, data, int(args.get('mode') or 0o600))
        return dict(path=rel_val, bytes=len(data), sha256=actual_sha)

    if operation == 'channel-batch-put':
        items = args.get('items')
        if not isinstance(items, list) or not items or len(items) > 32:
            raise ValueError('channel-batch-put requires 1 to 32 items')
        written = []
        total_bytes = 0
        for item in items:
            rel_val = item.get('path')
            encoded = item.get('data')
            if not isinstance(rel_val, str) or not rel_val.strip() or not isinstance(encoded, str):
                raise ValueError('Invalid batch item')
            data = base64.b64decode(encoded, validate=True)
            total_bytes += len(data)
            if total_bytes > 8 * 1024 * 1024:
                raise ValueError('Batch exceeds 8 MiB payload limit')
            actual_sha = hashlib.sha256(data).hexdigest()
            expected_sha = item.get('sha256')
            if expected_sha and actual_sha != str(expected_sha).lower():
                raise ValueError('Batch item SHA-256 mismatch: ' + rel_val)
            target = locate(rel_val, write=True, allow_managed_channel=True)
            _atomic_write_bytes(target, data, int(item.get('mode') or 0o600))
            written.append(dict(path=rel_val, bytes=len(data), sha256=actual_sha))
        return dict(written=len(written), items=written)

    if operation == 'channel-asset-read':
        rel_val = args.get('path')
        if not isinstance(rel_val, str) or not rel_val.strip():
            raise ValueError('Invalid channel-asset-read path')
        target = locate(rel_val, write=False, allow_managed_channel=True)
        if not target.is_file():
            raise ValueError('Channel asset is unavailable')
        st = target.lstat()
        if st.st_size > 16 * 1024 * 1024:
            raise ValueError('Channel asset exceeds 16 MiB read limit')
        max_edge = args.get('maxEdge')
        if isinstance(max_edge, int) and not isinstance(max_edge, bool) and 32 <= max_edge <= 2048:
            preview_dir_rel = args.get('previewDir') or '.aexus-channel/previews'
            try:
                preview_dir = locate(preview_dir_rel, write=True, allow_managed_channel=True)
                key_seed = f'{rel_val}:{st.st_size}:{st.st_mtime_ns}:{args.get("sha256") or ""}'
                preview_name = hashlib.sha256(key_seed.encode()).hexdigest()[:32] + '-' + str(max_edge) + '.webp'
                preview_file = preview_dir / preview_name
                if preview_file.is_file() and not preview_file.is_symlink():
                    pdata = preview_file.read_bytes()
                    if pdata:
                        return dict(path=rel_val, mimeType='image/webp', data=base64.b64encode(pdata).decode(), bytes=len(pdata), preview=True)
                from PIL import Image, ImageOps
                preview_dir.mkdir(parents=True, exist_ok=True)
                partial = preview_dir / ('.' + preview_name + '.' + str(uuid.uuid4()) + '.part')
                try:
                    with Image.open(target) as original:
                        img = ImageOps.exif_transpose(original)
                        img.thumbnail((int(max_edge), int(max_edge)))
                        img.convert('RGBA' if 'A' in img.getbands() else 'RGB').save(partial, 'WEBP', quality=80)
                    if os.name != 'nt':
                        partial.chmod(0o600)
                    partial.replace(preview_file)
                    pdata = preview_file.read_bytes()
                    if pdata:
                        return dict(path=rel_val, mimeType='image/webp', data=base64.b64encode(pdata).decode(), bytes=len(pdata), preview=True)
                finally:
                    partial.unlink(missing_ok=True)
            except Exception:
                pass
        data = target.read_bytes()
        mime = _sniff_image_mime(data) or args.get('mimeType') or 'application/octet-stream'
        return dict(path=rel_val, mimeType=mime, data=base64.b64encode(data).decode(), bytes=len(data), preview=False)

    if operation == 'channel-asset-import':
        src_abs_raw = args.get('sourcePath')
        dst_rel = args.get('to')
        expected_sha = str(args.get('sha256') or '').lower()
        expected_bytes = int(args.get('bytes') or 0)
        if not isinstance(src_abs_raw, str) or not src_abs_raw.strip() or not isinstance(dst_rel, str) or not dst_rel.strip():
            raise ValueError('channel-asset-import requires sourcePath and to')
        if not re.fullmatch(r'[a-f0-9]{64}', expected_sha) or expected_bytes < 1:
            raise ValueError('Invalid channel-asset-import digest or size')
        src_orig = Path(src_abs_raw)
        if not src_orig.is_absolute() or src_orig.is_symlink() or not src_orig.is_file():
            return dict(imported=False, reason='missing')
        src_abs = src_orig.resolve()
        if src_abs.stat().st_size != expected_bytes:
            return dict(imported=False, reason='size-mismatch')
        if _sha256_file(src_abs) != expected_sha:
            return dict(imported=False, reason='sha256-mismatch')
        if args.get('verifyImage') and args.get('mimeType'):
            header = src_abs.read_bytes()[:16]
            if _sniff_image_mime(header) != args['mimeType']:
                return dict(imported=False, reason='mime-mismatch')
        target = locate(dst_rel, write=True, allow_managed_channel=True)
        target.parent.mkdir(parents=True, exist_ok=True)
        linked = False
        if not target.exists():
            try:
                os.link(src_abs, target)
                linked = True
            except OSError:
                partial = target.parent / ('.' + target.name + '.' + str(uuid.uuid4()) + '.part')
                try:
                    shutil.copyfile(src_abs, partial)
                    if os.name != 'nt':
                        partial.chmod(0o600)
                    partial.replace(target)
                finally:
                    partial.unlink(missing_ok=True)
        return dict(imported=True, path=dst_rel, bytes=expected_bytes, sha256=expected_sha, linked=linked)

    if operation == 'channel-verify-manifest':
        prefix_rel = args.get('prefix') or '.'
        entries = args.get('entries')
        if not isinstance(entries, list) or len(entries) > 500:
            raise ValueError('channel-verify-manifest requires up to 500 entries')
        base = locate(prefix_rel, write=False, allow_managed_channel=True)
        failed = []
        verified = 0
        for item in entries:
            rel_item = item.get('path')
            exp_bytes = int(item.get('bytes', -1))
            exp_sha = str(item.get('sha256') or '').lower()
            if not isinstance(rel_item, str) or not rel_item:
                failed.append(dict(path=str(rel_item), reason='invalid-path'))
                continue
            full_rel = f'{prefix_rel.rstrip("/")}/{rel_item}' if prefix_rel not in ('', '.') else rel_item
            try:
                target = locate(full_rel, write=False, allow_managed_channel=True)
                if not target.is_file():
                    failed.append(dict(path=rel_item, reason='missing'))
                    continue
                st = target.lstat()
                if st.st_size != exp_bytes:
                    failed.append(dict(path=rel_item, reason=f'size-mismatch:{st.st_size}!={exp_bytes}'))
                    continue
                if exp_sha and _sha256_file(target) != exp_sha:
                    failed.append(dict(path=rel_item, reason='sha256-mismatch'))
                    continue
                verified += 1
            except Exception as err:
                failed.append(dict(path=rel_item, reason=str(err)))
        result = dict(ok=len(failed) == 0, verified=verified, failed=failed)
        if args.get('exactCount') is not None:
            actual_count = 0
            if base.is_dir():
                for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
                    dp = Path(dirpath)
                    rel_dir = dp.relative_to(base).as_posix()
                    dirnames[:] = [
                        d for d in dirnames
                        if not (dp / d).is_symlink()
                        and d != '.aexus-bot'
                        and not d.startswith('.agents-transfer-')
                        and not (rel_dir == '.aexus-channel' and d == 'previews')
                    ]
                    for fname in filenames:
                        fp = dp / fname
                        if fp.is_symlink() or fname == '.DS_Store' or fname.startswith('.agents-transfer-'):
                            continue
                        if rel_dir == '.aexus-channel' and fname == 'manifest.json':
                            continue
                        actual_count += 1
            result['actualCount'] = actual_count
            expected_count = int(args['expectedTotal']) if isinstance(args['exactCount'], bool) and args.get('expectedTotal') is not None else int(args['exactCount'])
            if actual_count != expected_count:
                result['ok'] = False
                result['failed'].append(dict(path='.', reason=f'count-mismatch:{actual_count}!={expected_count}'))
        return result

    if operation == 'channel-tree-inventory':
        rel_val = args.get('path') or '.'
        include_managed = bool(args.get('includeManaged', True))
        skip_previews = bool(args.get('skipPreviews', True))
        compute_sha = bool(args.get('computeSha256', True))
        base = locate(rel_val, write=False, allow_managed_channel=True)
        if not base.exists():
            return dict(root=str(base), exists=False, entries=[], totalBytes=0, totalFiles=0, skippedSymlinks=0)
        if not base.is_dir():
            raise ValueError('Inventory target is not a directory')
        entries = []
        total_bytes = 0
        skipped_symlinks = 0
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
            dp = Path(dirpath)
            rel_dir = dp.relative_to(base).as_posix()
            kept_dirs = []
            for d in sorted(dirnames):
                child = dp / d
                if child.is_symlink():
                    skipped_symlinks += 1
                    continue
                if d == '.aexus-bot' or d.startswith('.agents-transfer-') or d.startswith('.aexus-channel-migrate-'):
                    continue
                if d == '.aexus-channel' and not include_managed:
                    continue
                if skip_previews and rel_dir == '.aexus-channel' and d == 'previews':
                    continue
                kept_dirs.append(d)
            dirnames[:] = kept_dirs
            for fname in sorted(filenames):
                fp = dp / fname
                if fp.is_symlink():
                    skipped_symlinks += 1
                    continue
                if fname == '.DS_Store' or fname.startswith('.agents-transfer-'):
                    continue
                if skip_previews and rel_dir == '.aexus-channel' and fname == 'manifest.json':
                    continue
                try:
                    st = fp.lstat()
                except OSError:
                    continue
                rel_file = fp.relative_to(base).as_posix()
                item = dict(path=rel_file, bytes=st.st_size, modifiedAt=st.st_mtime * 1000, mode=st.st_mode & 0o777)
                if compute_sha:
                    item['sha256'] = _sha256_file(fp)
                entries.append(item)
                total_bytes += st.st_size
        return dict(root=str(base), exists=True, entries=entries, totalBytes=total_bytes, totalFiles=len(entries), skippedSymlinks=skipped_symlinks)

    if operation == 'channel-promote-stage':
        stage_rel = args.get('stagePath')
        target_rel = args.get('targetPath')
        mode = args.get('mode') or 'create'
        if not isinstance(stage_rel, str) or not stage_rel.strip() or not isinstance(target_rel, str) or not target_rel.strip():
            raise ValueError('Invalid channel-promote-stage arguments')
        stage_dir = locate(stage_rel, write=True, allow_managed_channel=True)
        target_dir = locate(target_rel, write=(target_rel not in ('.', '')), allow_managed_channel=True)
        if not stage_dir.is_dir() or (root / stage_rel).is_symlink():
            raise ValueError('Migration staging directory is unavailable')
        if mode == 'create':
            if target_dir.exists() or (root / target_rel).is_symlink():
                raise ValueError('Migration destination already exists')
            target_dir.parent.mkdir(parents=True, exist_ok=True)
            stage_dir.rename(target_dir)
            return dict(path=str(target_dir), promoted=True)
        if mode == 'bind':
            if not target_dir.is_dir():
                raise ValueError('Bound destination directory does not exist')
            staged_managed = stage_dir / '.aexus-channel'
            if staged_managed.is_dir():
                dst_managed = target_dir / '.aexus-channel'
                backup_managed = target_dir / ('.aexus-channel.old-' + str(uuid.uuid4())) if dst_managed.exists() else None
                if backup_managed is not None:
                    dst_managed.rename(backup_managed)
                try:
                    staged_managed.rename(dst_managed)
                except Exception:
                    if backup_managed is not None and backup_managed.exists():
                        backup_managed.rename(dst_managed)
                    raise
                if backup_managed is not None and backup_managed.exists():
                    shutil.rmtree(backup_managed, ignore_errors=True)
            for dirpath, dirnames, filenames in os.walk(stage_dir, followlinks=False):
                dp = Path(dirpath)
                rel_d = dp.relative_to(stage_dir)
                if '.aexus-channel' in rel_d.parts:
                    continue
                dirnames[:] = [d for d in dirnames if d != '.aexus-channel' and not (dp / d).is_symlink()]
                dst_parent = target_dir / rel_d
                dst_parent.mkdir(parents=True, exist_ok=True)
                for fname in filenames:
                    src_f = dp / fname
                    if src_f.is_symlink():
                        continue
                    dst_f = dst_parent / fname
                    if dst_f.exists():
                        if args.get('overwrite'):
                            src_f.replace(dst_f)
                        else:
                            continue
                    else:
                        src_f.rename(dst_f)
            shutil.rmtree(stage_dir, ignore_errors=True)
            return dict(path=str(target_dir), promoted=True)
        raise ValueError('Unknown channel-promote-stage mode')

    if operation == 'channel-delete-files':
        paths_list = args.get('paths')
        if not isinstance(paths_list, list) or len(paths_list) > 1000:
            raise ValueError('channel-delete-files requires up to 1000 relative paths')
        removed = 0
        reclaimed = 0
        for rel_item in paths_list:
            if not isinstance(rel_item, str) or not rel_item.strip():
                continue
            target = locate(rel_item, write=True, allow_managed_channel=True)
            if not target.exists():
                continue
            if target.is_dir():
                for dp, _, fns in os.walk(target, followlinks=False):
                    for fn in fns:
                        fp = Path(dp) / fn
                        if not fp.is_symlink():
                            try:
                                reclaimed += fp.lstat().st_size
                                removed += 1
                            except OSError:
                                pass
                shutil.rmtree(target, ignore_errors=True)
            elif target.is_file():
                try:
                    reclaimed += target.lstat().st_size
                except OSError:
                    pass
                target.unlink(missing_ok=True)
                removed += 1
        root_removed = False
        if args.get('removeEmptyRoot'):
            previews_dir = root / '.aexus-channel' / 'previews'
            if previews_dir.is_dir() and not previews_dir.is_symlink():
                for dp, _, fns in os.walk(previews_dir, followlinks=False):
                    for fn in fns:
                        fp = Path(dp) / fn
                        if not fp.is_symlink():
                            try:
                                reclaimed += fp.lstat().st_size
                                fp.unlink(missing_ok=True)
                                removed += 1
                            except OSError:
                                pass
            for dirpath, _, _ in os.walk(root, topdown=False, followlinks=False):
                dp = Path(dirpath)
                try:
                    dp.rmdir()
                    if dp == root:
                        root_removed = True
                except OSError:
                    pass
        return dict(removed=removed, reclaimedBytes=reclaimed, rootRemoved=root_removed)

    value = args.get('path') or '.'
    file = locate(value, operation in ['write', 'mkdir', 'move', 'trash'], allow_managed_channel=bool(args.get('allowManagedChannel')))
    if operation == 'directory-plan':
        rows = []
        def walk(folder):
            stat = folder.stat()
            rows.append(dict(fromPath=str(folder), name=folder.name, parent=str(folder.parent), siblings=os.listdir(folder.parent), inode=stat.st_ino, device=stat.st_dev))
            for entry in os.scandir(folder):
                if entry.is_dir(follow_symlinks=False) and entry.name not in ('.aexus-bot', '.aexus-channel') and not entry.name.startswith('.agents-transfer-') and not entry.name.startswith('.aexus-channel-migrate-'): walk(Path(entry.path))
        walk(root)
        metadata = root / '.aexus-bot' / 'directory-renames.json'
        return dict(root=str(root), directories=rows, aliasesBefore=metadata.read_text(encoding='utf-8') if metadata.exists() else None)
    if operation == 'directory-rollback':
        plan = args['plan']
        if Path(plan['root']).resolve() != root: raise ValueError('Unexpected directory rollback root')
        for item in reversed(plan['renames']):
            old, new = Path(item['from']), Path(item['to'])
            if not old.is_symlink() or old.resolve() != new.resolve(): raise ValueError('Migration link changed before rollback')
            old.unlink(); new.rename(old)
        metadata = Path(plan['root']) / '.aexus-bot' / 'directory-renames.json'
        if plan.get('aliasesBefore') is None:
            metadata.unlink(missing_ok=True)
        else:
            metadata.write_text(plan['aliasesBefore'], encoding='utf-8')
        return dict(rolledBack=True)
    if operation == 'directory-apply':
        plan = args['plan']
        if plan['root'] != str(root): raise ValueError('Remote workspace changed since preview')
        completed = []
        try:
            for item in plan['renames']:
                old, new = Path(item['from']), Path(item['to'])
                if old != root: old.relative_to(root)
                if old.parent != new.parent or not re.fullmatch(r'[a-z0-9_-]+', new.name): raise ValueError('Invalid directory migration target')
                stat = old.lstat()
                if not old.is_dir() or old.is_symlink() or stat.st_ino != item['inode'] or stat.st_dev != item['device']: raise ValueError('Remote directory changed since preview')
                if new.exists() or new.is_symlink(): raise ValueError('Directory migration target exists')
                old.rename(new)
                try: os.symlink(new.name, old, target_is_directory=True)
                except Exception:
                    new.rename(old); raise
                completed.append(item)
            def rebased(value):
                for item in plan['renames']:
                    old = item['from']
                    if value == old or value.startswith(old + os.sep): value = item['to'] + value[len(old):]
                return value
            next_root = Path(rebased(str(root)))
            aliases = [dict(fromPath=Path(item['from']).relative_to(root).as_posix(), toPath=Path(rebased(item['from'])).relative_to(next_root).as_posix()) for item in plan['renames'] if Path(item['from']) != root]
            if aliases:
                metadata = next_root / '.aexus-bot' / 'directory-renames.json'
                metadata.parent.mkdir(exist_ok=True)
                metadata.write_text(json.dumps(dict(version=1, aliases=[{'from':i['fromPath'], 'to':i['toPath']} for i in aliases])), encoding='utf-8')
            return dict(root=str(next_root), renamed=len(completed), paths=[dict(fromPath=i['from'], toPath=rebased(i['from'])) for i in plan['renames']])
        except Exception:
            for item in reversed(completed):
                old, new = Path(item['from']), Path(item['to'])
                old.unlink(); new.rename(old)
            raise
    if operation == 'inventory':
        return asset_inventory(root, args)
    if operation == 'search':
        return _search_workspace(root, args)
    if operation == 'shared-list':
        entries=[]
        def walk(folder):
            for child in folder.iterdir():
                if child.name.startswith('.') or child.is_symlink(): continue
                if child.is_dir(): walk(child)
                elif child.is_file():
                    st=child.stat();entries.append(dict(path=child.relative_to(root).as_posix(),name=child.name,bytes=st.st_size,modifiedAt=st.st_mtime*1000,version=version(child),regular=True,directory=False))
        walk(root);return dict(entries=entries,trash=removed_files())
    if operation in ['trash-info','restore-rollback']:
        identity=str(uuid.UUID(args['id']));directory=root/'.aexus-bot'/'trash';manifest=directory/(identity+'.json')
        if manifest.is_symlink() or not manifest.is_file(): raise ValueError('Trash receipt unavailable')
        item=json.loads(manifest.read_text(encoding='utf-8'));target=locate(item['path'],True);blob=directory/identity;available=blob.exists()
        if operation=='trash-info': return dict(item,id=identity,available=available,originalExists=target.exists(),already=bool(item.get('restoredAt')) and not available)
        if available or not item.get('restoredAt') or not target.exists() or item.get('restoredVersion')!=version(target): raise ValueError('Restored file changed')
        target.rename(blob);item.pop('restoredAt',None);item.pop('restoredVersion',None);atomic_metadata(manifest,item);return dict(rolledBack=True)
    if operation == 'copy-info':
        original = root / value
        if not original.exists() and not original.is_symlink():
            removed=next((item for item in removed_files() if item['path']==value),None)
            return dict(exists=False,**(dict(trashed=True,trashId=removed['id'],deletedAt=removed['deletedAt']) if removed else {}))
        stat = original.lstat()
        info = dict(exists=True, version=version(original) if not original.is_symlink() else None, directory=original.is_dir(), regular=original.is_file(), symlink=original.is_symlink(), bytes=stat.st_size, modifiedAt=stat.st_mtime*1000, mode=stat.st_mode & 0o777)
        if args.get('sha256') and not original.is_symlink() and original.is_file():
            info['sha256'] = _sha256_file(original)
        return info
    if operation == 'copy-read':
        offset, length = args['offset'], args['length']
        if type(offset) is not int or offset < 0 or type(length) is not int or not 0 < length <= 262144:
            raise ValueError('Invalid transfer range')
        if (root / value).is_symlink() or not file.is_file():
            raise ValueError('只能传输普通文件')
        with file.open('rb') as stream:
            stream.seek(offset)
            data = stream.read(length)
        return dict(data=base64.b64encode(data).decode(), bytes=len(data))
    if operation in ['copy-write', 'copy-commit', 'copy-replace', 'copy-remove']:
        allow_ch = bool(args.get('allowManagedChannel'))
        locate(value, True, allow_managed_channel=allow_ch)
        if not any(re.fullmatch(r'(?:\.agents-transfer-[a-f0-9-]{36}|\.aexus-channel-migrate-(?:cmig_)?[a-f0-9-]{36})', p) for p in file.relative_to(root).parts):
            raise ValueError('Invalid transfer staging path')
        if operation == 'copy-remove':
            if file.is_dir(): shutil.rmtree(file)
            elif file.exists(): file.unlink()
            return dict(removed=True)
        if operation in ['copy-commit','copy-replace']:
            target = locate(args['to'], True, allow_managed_channel=allow_ch)
            if operation=='copy-replace':
                if allow_ch and args.get('force'):
                    target.parent.mkdir(parents=True, exist_ok=True)
                    file.replace(target);return dict(path=args['to'])
                if not target.exists() or version(target)!=args.get('expectedVersion'): raise ValueError('Shared file changed while uploading')
                file.replace(target);return dict(path=args['to'])
            if target.exists(): raise ValueError('目标已有同名文件，未覆盖')
            if file.is_dir(): file.rename(target)
            else:
                os.link(file, target)
                file.unlink()
            return dict(path=args['to'])
        offset, encoded = args['offset'], args['data']
        if type(offset) is not int or offset < 0 or not isinstance(encoded, str) or len(encoded) > 349528:
            raise ValueError('Invalid transfer chunk')
        data = base64.b64decode(encoded, validate=True)
        if offset == 0:
            file.parent.mkdir(parents=True, exist_ok=True)
        with file.open('xb' if offset == 0 else 'r+b') as stream:
            if os.fstat(stream.fileno()).st_size != offset: raise ValueError('Transfer offset mismatch')
            stream.seek(offset)
            stream.write(data)
        if args.get('final') and os.name != 'nt': file.chmod(args.get('mode') or 0o600)
        return dict(bytes=len(data))
    if operation == 'remove-empty-directory':
        if file == root:
            raise ValueError('Cannot remove the workspace root')
        file.rmdir()
        return {'removed': True}
    if operation == 'remove-directory':
        if file == Path(file.anchor) or file == Path.home().resolve():
            raise ValueError('不能删除主机根目录或用户主目录')
        if file != root or args.get('allowRoot') is not True:
            locate(value, True)
        protected = [Path(p).resolve() for p in args.get('protectedPaths', [])]
        if any(p == file or file in p.parents for p in protected):
            raise ValueError('工作文件夹仍被其他员工或 Team 使用，请选择 only employee')
        if (root / value).is_symlink() or (file.exists() and not file.is_dir()):
            raise ValueError('工作目录不是普通文件夹，请选择 only employee')
        if not args.get('preview') and file.exists():
            shutil.rmtree(file)
        return {'removed': not args.get('preview', False), 'path': str(file)}
    if operation == 'directory':
        if args.get('create'):
            locate(value, True)
            if args.get('exclusive') and file.exists():
                raise ValueError('这个文件夹已存在，请选择绑定已有文件夹')
            if not args.get('preview'):
                file.mkdir(parents=True, exist_ok=not args.get('exclusive'))
        if (not args.get('create') or file.exists()) and not file.is_dir():
            raise ValueError('所选云端文件夹不存在或不是文件夹')
        return dict(path=str(file), root=str(root))
    if operation == 'list':
        entries = []
        for child in file.iterdir():
            if not args.get('hidden') and child.name.startswith('.'):
                continue
            stat = child.lstat()
            entries.append(dict(name=child.name, path=child.relative_to(root).as_posix(), directory=child.is_dir() and not child.is_symlink(),
                                symlink=child.is_symlink(), bytes=stat.st_size, modifiedAt=stat.st_mtime*1000))
        return dict(root=str(root), path=file.relative_to(root).as_posix(), entries=sorted(entries, key=lambda e:(not e['directory'], e['name'])))
    if operation == 'read-image':
        if file.stat().st_size > 10 * 1024 * 1024:
            raise ValueError('图片不能超过 10 MB')
        data = file.read_bytes()
        mime = 'image/png' if data.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if data.startswith(b'\xff\xd8\xff') else 'image/gif' if data[:6] in (b'GIF87a', b'GIF89a') else 'image/webp' if data[:4] == b'RIFF' and data[8:12] == b'WEBP' else None
        if not mime:
            raise ValueError('请选择 PNG、JPEG、GIF 或 WebP 图片')
        return dict(path=value, mimeType=mime, data=base64.b64encode(data).decode(), bytes=len(data), binary=True)
    if operation == 'read':
        if not file.is_file():
            raise ValueError('请选择一个文件')
        if file.stat().st_size > 4*1024*1024:
            return dict(path=value, bytes=file.stat().st_size, binary=True)
        data = file.read_bytes()
        try:
            content = data.decode('utf-8') if b'\0' not in data else None
        except UnicodeDecodeError:
            content = None
        return dict(path=value, bytes=len(data), binary=content is None, content=content, hash=hashlib.sha256(data).hexdigest())
    if operation == 'write':
        if args.get('hash') and (not file.exists() or digest(file) != args['hash']):
            raise ValueError('文件已被其他操作修改，请重新读取后保存')
        if args.get('create') and file.exists():
            raise ValueError('同名文件已存在')
        if args.get('contentBase64') is not None:
            encoded = args['contentBase64']
            if not isinstance(encoded, str) or len(encoded) > 14 * 1024 * 1024:
                raise ValueError('图片不能超过 10 MB')
            data = base64.b64decode(encoded, validate=True)
            if len(data) > 10 * 1024 * 1024 or not (data.startswith(b'\x89PNG\r\n\x1a\n') or data.startswith(b'\xff\xd8\xff') or data[:6] in (b'GIF87a', b'GIF89a') or data[:4] == b'RIFF' and data[8:12] == b'WEBP'):
                raise ValueError('请选择 10 MB 以内的 PNG、JPEG、GIF 或 WebP 图片')
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
            return dict(path=value, saved=True)
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(args.get('content', ''), encoding='utf-8')
        return dict(path=value, saved=True)
    if operation == 'mkdir':
        file.mkdir()
        return dict(path=value, created=True)
    if operation == 'move':
        target = locate(args['to'], True)
        if args.get('expectedVersion') is not None and version(file)!=args['expectedVersion']:
            raise ValueError('File changed; refresh before renaming')
        if target.exists():
            case_only = file.samefile(target) and str(file).lower()==str(target).lower() and target.name not in os.listdir(target.parent)
            if not case_only:
                raise ValueError('目标路径已存在')
        file.rename(target)
        return dict(path=args['to'])
    trash = locate('.aexus-bot/trash')
    if operation == 'trash':
        identity = str(uuid.uuid4())
        trash.mkdir(parents=True, exist_ok=True)
        st=file.stat();item=dict(path=value,deletedAt=time.time()*1000,bytes=st.st_size,directory=file.is_dir(),version=version(file))
        if args.get('expectedVersion') is not None and args['expectedVersion']!=item['version']: raise ValueError('File changed; refresh before deleting')
        if args.get('by') is not None: item['by']=args['by']
        manifest=trash/(identity+'.json');atomic_metadata(manifest,item)
        try: file.rename(trash/identity)
        except Exception:
            manifest.unlink(missing_ok=True);raise
        return dict(id=identity, path=value)
    if operation == 'restore':
        identity = str(uuid.UUID(args['id']))
        info = json.loads((trash/(identity+'.json')).read_text(encoding='utf-8'))
        target = locate(info['path'], True)
        if target.exists():
            raise ValueError('原路径已有文件')
        manifest=trash/(identity+'.json');blob=trash/identity
        if args.get('keepReceipt'): atomic_metadata(manifest,dict(info,restoredAt=time.time()*1000))
        blob.rename(target)
        if args.get('keepReceipt'):
            try: atomic_metadata(manifest,dict(info,restoredAt=time.time()*1000,restoredVersion=version(target)))
            except Exception:
                target.rename(blob);raise
        else: manifest.unlink()
        return dict(path=info['path'])
    raise ValueError('Unknown file operation')
