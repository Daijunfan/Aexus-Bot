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
    ".git", "node_modules", ".aexus-bot", ".margin-reader", ".mininotion",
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
                    if entry.is_symlink() or entry.name == ".aexus-bot" or entry.name.startswith(".agents-transfer-"): continue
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



def workspace_files(root, operation, args):
    original_root = Path(root)
    if args.get('strictLinks') and original_root.is_symlink(): raise ValueError('Shared storage root was replaced by a link')
    root = original_root.resolve()
    def locate(value='.', write=False):
        if args.get('strictLinks'):
            current = root
            for part in Path(value).parts:
                current = current / part
                if current.is_symlink(): raise ValueError('Shared files cannot follow symbolic links')
        file = (root / value).resolve()
        try:
            relative = file.relative_to(root)
        except ValueError:
            raise ValueError('文件路径或软链接超出工作目录')
        if write and (file == root or '.aexus-bot' in relative.parts):
            raise ValueError('不能修改工作目录本身或宿主管理文件')
        return file
    def digest(file):
        return hashlib.sha256(file.read_bytes()).hexdigest()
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
    value = args.get('path') or '.'
    file = locate(value, operation in ['write', 'mkdir', 'move', 'trash'])
    if operation == 'directory-plan':
        rows = []
        def walk(folder):
            stat = folder.stat()
            rows.append(dict(fromPath=str(folder), name=folder.name, parent=str(folder.parent), siblings=os.listdir(folder.parent), inode=stat.st_ino, device=stat.st_dev))
            for entry in os.scandir(folder):
                if entry.is_dir(follow_symlinks=False) and entry.name != '.aexus-bot' and not entry.name.startswith('.agents-transfer-'): walk(Path(entry.path))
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
        return dict(exists=True, version=version(original) if not original.is_symlink() else None, directory=original.is_dir(), regular=original.is_file(), symlink=original.is_symlink(), bytes=stat.st_size, modifiedAt=stat.st_mtime*1000, mode=stat.st_mode & 0o777)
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
        locate(value, True)
        if not any(re.fullmatch(r'\.agents-transfer-[a-f0-9-]{36}', p) for p in file.relative_to(root).parts):
            raise ValueError('Invalid transfer staging path')
        if operation == 'copy-remove':
            if file.is_dir(): shutil.rmtree(file)
            elif file.exists(): file.unlink()
            return dict(removed=True)
        if operation in ['copy-commit','copy-replace']:
            target = locate(args['to'], True)
            if operation=='copy-replace':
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
